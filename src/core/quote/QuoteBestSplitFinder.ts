import {QuoteBasic} from '../../models/quote/QuoteBasic';
import {RouteBasic} from '../../models/route/RouteBasic';
import {Pool} from '../../models/pool/Pool';
import {Context as UniContext} from '@uniswap/lib-uni/context';
import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {WRAPPED_NATIVE_CURRENCY} from '../../lib/tokenUtils';
import {ChainId} from '../../lib/config';
import {buildMetricKey} from '../../lib/config';
import {IQuoteBestSplitFinder} from './IQuoteBestSplitFinder';
import {TradeType} from '../../models/quote/TradeType';
import {
  isAggHookPool,
  routeUsesAggHook,
  hashForLogging,
} from '../../lib/observability';
import {getProtocolForAggHookAddress} from '../../lib/poolCaching/util/hooksAddressesAllowlist';
import {V4Pool} from '../../models/pool/V4Pool';
import {isV4EthWethFakePool} from '../../lib/poolUtils';
import {
  assertValidSliceMs,
  DEFAULT_EVENT_LOOP_SLICE_MS,
  EventLoopSlicer,
} from '../../lib/eventLoopSlicer';

export class QuoteBestSplitFinder<
  TPool extends Pool,
> implements IQuoteBestSplitFinder<TPool> {
  /**
   * Maximum number of quotes to return per percentage, after filtering for
   * validity, while constructing splits. The total returned across both route
   * classes never exceeds this — branching factor at every recursion level
   * stays the same regardless of whether agg-hook protocols are enabled.
   *
   * When both no-hook and agg-hook valid quotes are available at a percentage,
   * the budget is split so each class always gets at least one slot (no-hook
   * gets the extra when K is odd). When only one class has valid quotes, all
   * K slots go to that class. This guarantees that high-yielding agg-hook
   * routes can no longer evict every native Uniswap route from the candidate
   * set without inflating the search space.
   */
  private readonly MAX_VALID_QUOTES_PER_PERCENTAGE = 2;
  // Improvement threshold percentage to continue searching to next level (0.01%)
  private readonly MIN_IMPROVEMENT_PCT_PER_LEVEL = 0.01;
  // Minimum number of split levels to try before exiting early
  private readonly MIN_SPLIT_LEVELS_BEFORE_EARLY_EXIT = 3;
  // Bounded-growth compaction fires when `result` exceeds this multiple of
  // maxSplitRoutes. 4x keeps compactions amortized-cheap (each one frees 3x
  // maxSplitRoutes slots) while bounding every unclocked sort/copy chunk to
  // ~4k entries at prod maxSplitRoutes=1000 — vs the 10^4-10^6 combination
  // arrays whale trades balloon to between timeout checks (the FindBestSplits
  // overrun: 20-30s p99 on Base whale buckets against a 3s budget).
  private readonly RESULT_COMPACTION_CAP_MULTIPLIER = 4;

  /**
   * Maximum bps that the agg-hook winner is allowed to be *worse* than the
   * no-hook runner-up the partition would displace, before we drop the
   * partition reservation entirely and give all K slots to no-hook.
   *
   * Background: PR #8105 instrumentation on dev confirmed the K-budget
   * partition was firing the bad-case eviction on every WETH→USDC EXACT_OUT
   * $1k repro at every DFS percentage step (5, 10, 90, 95) — keeping an
   * agg-hook quote that was 0.0009–5.66 bps worse than the displaced
   * no-hook runner-up. With tolerance=0n the partition only fires when the
   * agg-hook winner is at least tied with the displaced no-hook quote;
   * tiebreaker-class agg-hook routes still qualify.
   *
   * If empirical prod data shows we're over-correcting and dropping useful
   * agg-hook exploration, bump this up (1n–5n bps) to allow a small
   * "investment" margin. Constructor-settable for tests; default is 0n.
   */
  private readonly AGG_HOOK_PARTITION_TOLERANCE_BPS: bigint;

  /**
   * Maximum gas units the agg-hook winner is allowed to exceed the no-hook
   * runner-up by, before the partition is gated off. Direction-agnostic:
   * lower gas is always better.
   *
   * Background: PR #8142 instrumentation in prod (`commit-477b87a`)
   * showed 7,665 `partition kept higher-gas agg-hook` log emissions in 10
   * minutes — every observed bad case had an exact gas delta of either
   * 80,000 (EXACT_OUT) or 97,000 (EXACT_IN) units, spread evenly across
   * every percentage step (25 → 90). The raw-only gate from PR #8114
   * correctly admits these quotes as raw-competitive (within 1–2 bps), but
   * the +80–97k gas overhead per step compounds into the +472k gas
   * regression observed in the prod loss sample (treatment 1.156M vs
   * control 684k). At tolerance=0n the gate rejects any agg-hook winner
   * with strictly more gas use than the displaced no-hook runner-up.
   *
   * Bump this if prod shows over-correction (e.g. legitimate agg-hook
   * routes with a small fixed gas overhead being dropped). Constructor-
   * settable for tests; default is 0n.
   *
   * When `gasDetails.gasUse` is missing on either quote (e.g. unit-test
   * mocks without gas info), the gas check is skipped and only the BPS
   * gate applies — preserves the pre-fix behavior for code paths that
   * don't populate gas. In prod, DeepQuoteStrategy.findBestQuoteCandidates
   * always populates gasUse before findBestSplits runs.
   */
  private readonly AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS: bigint;

  /**
   * Maximum gas units a SOLE-CANDIDATE agg-hook winner is allowed to
   * exceed the cheapest no-hook quote anywhere in
   * `percentageToSortedQuotes` by, before the agg-hook is dropped
   * from the candidate set at that percentage step.
   *
   * Background: PR #8195 closed the K-budget gate's early-return leak.
   * Residual UniRoute-wins bursts on prod (~30-48 per 10 min, peaks at
   * ~60/min during agg-hook-rich traffic) come from the sole-candidate
   * path — when `noHookQuotes.length === 0 && aggHookQuotes.length > 0`
   * at a percentage bucket, the gate has no anchor and the existing
   * code admits agg-hook by default. PR #8248 instrumentation
   * (`AggHookSoleCandidateGasComparison{gasVerdict:agghook_more_gas}`)
   * sampled 200+ emissions in 3 min on prod with gas deltas clustering
   * at 65k-97k units vs the cheapest no-hook anywhere — the same gas-
   * overhead signature seen pre-PR-#8195 in the leak data, matching
   * the Curve+Fluid v4 chain shape.
   *
   * Anchor: cheapest no-hook quote across all percentages in
   * `percentageToSortedQuotes`. That's the alternative DFS would pick
   * if agg-hook were excluded entirely from the trade. Comparing the
   * agg-hook leg's gas to this whole-trade fallback is direction- and
   * percentage-agnostic: per-route gas is dominated by routing/hop
   * cost, not by the trade's notional size, so a single-hop direct
   * route at percentage=100 (~97k gas) is a meaningful baseline
   * against a 70%-allocation agg-hook leg (~162k gas).
   *
   * Defaults to 0n (strict — reject any extra gas). Constructor-
   * settable for tests. Bump this if prod data shows legitimate
   * agg-hook sole candidates being dropped (e.g. small fixed
   * overhead routes that are still net-better than the no-hook
   * fallback after raw-amount comparison downstream).
   *
   * When the agg-hook winner has no `gasDetails.gasUse`, OR there is
   * no no-hook quote anywhere in `percentageToSortedQuotes` to anchor
   * against, the gate admits — preserves test-mock compatibility and
   * avoids leaving a trade with no route when agg-hook is the only
   * option.
   */
  private readonly AGG_HOOK_SOLE_CANDIDATE_GAS_TOLERANCE_UNITS: bigint;

  /**
   * Kill-switch for the lowest-gas anchor in `isAggHookCompetitive`'s
   * gas-use gate. When false (default), the gate anchors on
   * `noHookQuotes[0]` (best by raw amount). When true, the gate scans
   * all of `noHookQuotes` for the entry with the minimum `gasUse` and
   * anchors on that instead.
   *
   * Background: `maybeLogPartitionAnchorAnalysis` instrumentation in
   * prod (`commit-fa30fa0`) showed 47.0% of partition firings (6.6M /
   * 14.0M total in 60 min) hit the
   * `anchorVerdict:lowest_gas_differs_anchor_admits` branch — the
   * raw-anchor admits agg-hook but the lowest-gas anchor would
   * reject. Trace `5715715370883124467` (a $100k LINK→USDT EXACT_IN
   * losing 29.92 bps gas-adjusted) fired
   * `firedAnchorSubOptimal=true` across 5 distinct percentage
   * buckets, then `partition kept higher-gas agg-hook` 5×, then
   * `chosen split has agg-hook with worse gas than no-hook
   * alternative`, and ended as a within-uniroute Cat-A loss +
   * trading-side Cat-B comparison loss.
   *
   * The lowest-gas anchor reflects the alternative DFS would pick
   * if agg-hook were excluded from the candidate set, which is the
   * correct comparison point for the partition's gas tradeoff —
   * `noHookQuotes[0]` (raw winner) only happens to be the right
   * anchor when it also has the lowest gas in the bucket, which the
   * instrumentation showed is true ~50.6% of the time.
   *
   * Default off to ship behind a kill-switch and validate in a
   * canary deploy before flipping. Constructor-settable for tests;
   * production reads via env var `AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR`
   * in `DeepQuoteStrategy`.
   */
  private readonly AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR: boolean;

  /**
   * Reserved env-flag handle for the gas-cost-in-quote-token
   * projection gate. CURRENTLY A NO-OP FOR ENFORCEMENT — the field
   * is wired through `DeepQuoteStrategy` so the env-var name is
   * already plumbed when a future PR enables enforcement, but the
   * actual K-budget admission decision in `isAggHookCompetitive`
   * ignores this flag today.
   *
   * Background: Cat-A loss attribution on `commit-fb14030`
   * (PR #8528 bundle, 1h prod data) showed ~63% of Cat-A losses are
   * FluidDexT1 leg_delta=0 on stable-stable second hops, where the
   * agg-hook produces +0.04 bps raw but +58% gas overhead. The
   * partition still admits the agg-hook because the existing
   * gas-use gate compares gas UNITS (not quote-token cost), which
   * is too coarse for that stable-stable shape.
   *
   * The projected gas-adjusted check (`projectedGateWouldAdmit` +
   * `KBudgetAdmitProjectedLoss` metric) projects what the final
   * scorer would do and ATTRIBUTES the loss population pre-flip.
   * But Codex adversarial-review round-5 finding #1 showed that
   * using the same projection for ENFORCEMENT (hard-pruning
   * agg-hook) is unsafe because the DFS hasn't seen future-
   * percentage pool conflicts — a locally projected-loss agg-hook
   * can be globally best when admitting it avoids a downstream
   * conflict the no-hook anchor would have caused.
   *
   * Future work: re-introduce enforcement once the conflict-
   * propagation question is resolved (e.g. via bounded overflow
   * slots or a conflict-aware variant). Until then, this flag is
   * observation-only and the verdict telemetry lives entirely
   * under `instrumentation.testAggHooks`.
   *
   * Default off; production reads via env var
   * `AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE` in
   * `DeepQuoteStrategy`. Constructor-settable for tests.
   */
  private readonly AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE: boolean;

  /**
   * Slack on the projected-loss gate, in quote-token wei. A non-zero
   * value lets the gate admit borderline cases where the projected
   * gas overhead exceeds projected raw improvement by less than this
   * amount — useful to absorb gas-estimation noise without
   * regressing the upside cases.
   *
   * Default `0n` matches the strict defaults on the existing
   * `AGG_HOOK_PARTITION_TOLERANCE_BPS` and
   * `AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS` gates.
   */
  private readonly AGG_HOOK_PROJECTED_LOSS_TOLERANCE_QT: bigint;

  /**
   * Kill switch for bounded result growth in `findBestSplits`. When on,
   * `result` is compacted (all 100% routes + top-maxSplitRoutes splits by
   * gas-adjusted score) whenever it exceeds
   * RESULT_COMPACTION_CAP_MULTIPLIER x maxSplitRoutes, so no synchronous
   * score/sort/copy chunk between DFS timeout checks can grow with the
   * combination-space explosion. The compaction fold is selection-equivalent
   * to the level-end `filterAndSortResults` truncation (monotone top-K), so
   * final output is unchanged up to equal-score tie order. Kill switch: set
   * SPLIT_FINDER_BOUNDED_GROWTH_ENABLED to 'false' and redeploy.
   */
  private readonly SPLIT_FINDER_BOUNDED_GROWTH_ENABLED: boolean;

  // Shadow-budget checkpoint (dark unless > 0, via
  // SPLIT_FINDER_SHADOW_CHECKPOINT_MS): findBestSplits snapshots its
  // would-be winner at the first level boundary past this elapsed time and
  // emits the gas-adjusted quality delta against the final winner — the
  // data for deciding whether the sync split budget can be lowered.
  // Instrumentation only; selection output is unchanged.
  private readonly SHADOW_CHECKPOINT_MS: number;

  // The split DFS (generateCombinationsForLevel) awaits only itself
  // (microtasks), so without a yield it would hold the event loop until it
  // finishes or reaches its RouteSplitTimeoutMs budget (up to 30 s on the
  // async config) while every other request on the process waits. It hands the loop back
  // (setImmediate, via EventLoopSlicer) after each slice of this many ms.
  // Sliced on performance.now so the timeout's `now` reads are untouched.
  private readonly splitSearchYieldSliceMs: number;

  // Wall clock (epoch ms) for the split-search timeout budget and its latency
  // metrics. The default calls through `Date.now` on every read rather than
  // capturing the function, so a `Date.now` spy installed after construction
  // still takes effect.
  private readonly now: () => number;

  constructor(
    aggHookPartitionToleranceBps = 0n,
    aggHookPartitionGasToleranceUnits = 0n,
    aggHookSoleCandidateGasToleranceUnits = 0n,
    aggHookPartitionUseLowestGasAnchor = false,
    aggHookPartitionUseProjectedGasAdjGate = false,
    aggHookProjectedLossToleranceQT = 0n,
    splitFinderBoundedGrowthEnabled = false,
    shadowCheckpointMs = 0,
    splitSearchYieldSliceMs = DEFAULT_EVENT_LOOP_SLICE_MS,
    now: () => number = () => Date.now()
  ) {
    this.AGG_HOOK_PARTITION_TOLERANCE_BPS = aggHookPartitionToleranceBps;
    this.AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS =
      aggHookPartitionGasToleranceUnits;
    this.AGG_HOOK_SOLE_CANDIDATE_GAS_TOLERANCE_UNITS =
      aggHookSoleCandidateGasToleranceUnits;
    this.AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR =
      aggHookPartitionUseLowestGasAnchor;
    this.AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE =
      aggHookPartitionUseProjectedGasAdjGate;
    this.AGG_HOOK_PROJECTED_LOSS_TOLERANCE_QT = aggHookProjectedLossToleranceQT;
    this.SPLIT_FINDER_BOUNDED_GROWTH_ENABLED = splitFinderBoundedGrowthEnabled;
    this.SHADOW_CHECKPOINT_MS = shadowCheckpointMs;
    assertValidSliceMs(splitSearchYieldSliceMs);
    this.splitSearchYieldSliceMs = splitSearchYieldSliceMs;
    this.now = now;
  }

  /**
   * The route's pools without a fake ETH/WETH connector at either end. The
   * connector only appears in mixed routes (the V4Quoter cannot quote it), and
   * router-sdk's `MixedRouteSDK` drops it before encoding, so a mixed route
   * ending `… → X/ETH (v4) → fake` settles in ETH although its path ends in
   * WETH, and one starting `fake → WETH/X` takes WETH although its path starts
   * in ETH. universal-router-sdk picks the trade's input and output wrap/unwrap
   * from the first route of a split only, so the ETH/WETH conflict check has to
   * compare the currencies the routes actually settle in.
   *
   * This also bars a split that would execute because its ETH-settling leg
   * happens to be first (the SDK wraps the router's whole balance). Swap order
   * is v2, v3, v4, mixed, so that holds only for an all-mixed split, and the
   * finder cannot see the order; correctness wins over those few splits.
   */
  private settlementPath(route: RouteBasic<TPool>): TPool[] {
    const {path} = route;
    let start = 0;
    let end = path.length;
    while (start < end && isV4EthWethFakePool(path[start])) start++;
    while (end > start && isV4EthWethFakePool(path[end - 1])) end--;
    const strippedNothing = start === 0 && end === path.length;
    return strippedNothing || start === end ? path : path.slice(start, end);
  }

  private routeHasGivenAddressAsInputOrOutput(
    route: RouteBasic<TPool>,
    address: string
  ): boolean {
    const path = this.settlementPath(route);
    if (path.length === 0) return false;
    if (path.length === 1) {
      return (
        path[0].token0.address.toLowerCase() === address.toLowerCase() ||
        path[0].token1.address.toLowerCase() === address.toLowerCase()
      );
    }
    // We have more than one pool in the route. Determine the tokenInAddress
    let tokenInAddress = path[0].token0.address.toLowerCase();
    let otherTokenAddress = path[0].token1.address.toLowerCase();
    // Check if the next pool has the tokenInAddress as token0 or token1, if it does, then the tokenInAddress is the other token
    if (
      path[1].token0.address.toLowerCase() === tokenInAddress.toLowerCase() ||
      path[1].token1.address.toLowerCase() === tokenInAddress.toLowerCase()
    ) {
      tokenInAddress = path[0].token1.address.toLowerCase();
      otherTokenAddress = path[0].token0.address.toLowerCase();
    }
    // Now that we have the tokenInAddress, keep going through the route to find the tokenOutAddress.
    // The tokenOutAddress is the other token in the last pool.
    for (let i = 1; i < path.length; i++) {
      if (
        path[i].token0.address.toLowerCase() === otherTokenAddress.toLowerCase()
      ) {
        otherTokenAddress = path[i].token1.address.toLowerCase();
      } else {
        otherTokenAddress = path[i].token0.address.toLowerCase();
      }
    }
    const tokenOutAddress = otherTokenAddress;

    return (
      tokenOutAddress.toLowerCase() === address.toLowerCase() ||
      tokenInAddress.toLowerCase() === address.toLowerCase()
    );
  }

  private routeHasNativeTokenInputOrOutput(route: RouteBasic<TPool>): boolean {
    return this.routeHasGivenAddressAsInputOrOutput(
      route,
      ADDRESS_ZERO.toLowerCase()
    );
  }
  private routeHasWrappedNativeTokenInputOrOutput(
    route: RouteBasic<TPool>,
    chainId: ChainId
  ): boolean {
    return this.routeHasGivenAddressAsInputOrOutput(
      route,
      WRAPPED_NATIVE_CURRENCY[chainId].address.toLowerCase()
    );
  }

  // Helper to check if a route shares any pools with routes in the current combination
  private sharesPoolsWith(
    route: RouteBasic<TPool>,
    currentRoutes: RouteBasic<TPool>[]
  ): boolean {
    const routePoolAddresses = new Set(
      route.path.map(p => p.address.toString())
    );

    for (const existingRoute of currentRoutes) {
      for (const pool of existingRoute.path) {
        if (routePoolAddresses.has(pool.address.toString())) {
          return true;
        }
      }
    }
    return false;
  }

  // Helper to check for native/wrapped token conflicts
  private hasEthWethTokenConflict(
    route: RouteBasic<TPool>,
    currentRoutes: RouteBasic<TPool>[],
    chainId: ChainId
  ): boolean {
    const hasNativeInUsedRoutes = currentRoutes.some(r =>
      this.routeHasNativeTokenInputOrOutput(r)
    );
    const hasWrappedNativeInUsedRoutes = currentRoutes.some(r =>
      this.routeHasWrappedNativeTokenInputOrOutput(r, chainId)
    );

    return (
      (hasNativeInUsedRoutes &&
        this.routeHasWrappedNativeTokenInputOrOutput(route, chainId)) ||
      (hasWrappedNativeInUsedRoutes &&
        this.routeHasNativeTokenInputOrOutput(route))
    );
  }

  /**
   * Returns the top valid quotes for a given percentage that don't conflict
   * with routes already in the current combination.
   *
   * Quotes are partitioned into two classes (no-hook vs agg-hook V4 pools).
   * `MAX_VALID_QUOTES_PER_PERCENTAGE` slots are split between them only when
   * the agg-hook winner is competitive with the no-hook runner-up the
   * partition would otherwise displace — gated by `AGG_HOOK_PARTITION_TOLERANCE_BPS`
   * via `isAggHookCompetitive`. If the agg-hook class fails the gate, all
   * K slots go to no-hook. When only one class has valid quotes, all K slots
   * go to that class.
   */
  private getBestUnusedQuotesStats(
    percentage: number,
    percentageToSortedQuotes: Map<number, QuoteBasic[]>,
    usedRoutes: RouteBasic<TPool>[],
    chainId: ChainId,
    tradeType: TradeType,
    instrumentation?: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): {
    quotes: QuoteBasic[];
    totalCount: number;
    validCount: number;
    returnedCount: number;
    // Whether the K-budget partition gate actually fired at this
    // percentage (both classes populated AND `isAggHookCompetitive`
    // returned true). Bubbled up so `findBestSplits` can correlate
    // partition admits with the final winner's agg-hook content.
    partitionAdmittedAggHook: boolean;
    // No-hook quotes that the partition admit pushed past the
    // truncation point (i.e., `noHookQuotes.slice(noHookBudget)` when
    // partitioned). These quotes will not appear in the K-slot pool
    // for this percentage; the eviction may still be harmless if DFS
    // can build the optimal combination from other percentages, or
    // harmful if the displaced route's pools are uniquely available
    // here. `findBestSplits` uses this to size the "permanent
    // exclusion" subset (displaced routes that never appear anywhere
    // else in the final result).
    displacedNoHookQuotes: QuoteBasic[];
    // The strict counterfactual replacement set for the admitted
    // agg-hook: only the no-hook ranks in `[noHookBudget, k)` that
    // WOULD have entered the K-slot pool if the partition gate had
    // rejected. With K=2 and noHookBudget=1 this is exactly
    // `noHookQuotes[1]` (the rank-2 no-hook). Ranks ≥ k are outside
    // the K-slot pool regardless of the gate decision, so the
    // partition did NOT evict them — including them in the
    // counterfactual would mis-attribute background routing harm to
    // K-budget admission. The `KBudgetEvictionImpact` what-if metric
    // scores only this subset against the (admitted-agg-hook, slot-0
    // no-hook) anchor pair to size the eviction-bug population
    // accurately (Codex review finding #3).
    partitionEvictedNoHookQuotes: QuoteBasic[];
    // The agg-hook quote that the K-budget gate admitted at this
    // percentage (slot 1 of the partitioned K-pool). Bubbled up so
    // `findBestSplits` can build a per-bucket counterfactual: would
    // the best displaced no-hook have scored strictly better on
    // gas-adjusted terms than this admitted agg-hook AND the no-hook
    // that got slot 0? This is the eviction-impact what-if metric's
    // primary input. Undefined when the partition gate did not admit.
    admittedAggHookQuote?: QuoteBasic;
    // The no-hook quote that occupied slot 0 of the partitioned
    // K-pool (the raw-amount winner among the no-hook class).
    // Pairs with `admittedAggHookQuote` to define the anchor against
    // which displaced no-hooks are scored — admission is harmful only
    // if the displaced beats BOTH slot-0 no-hook AND the slot-1
    // agg-hook. Undefined when the partition gate did not admit.
    slotZeroNoHookQuote?: QuoteBasic;
    // Bucket-shape category for this percentage. Sizes the
    // distribution of bucket types per request — used by the
    // `KBudgetBucketProfile` metric to detect pool-discovery /
    // cross-percentage interaction asymmetries.
    bucketShape:
      | 'both_populated_partition_admitted'
      | 'both_populated_partition_rejected'
      | 'no_hook_only'
      | 'agg_hook_only_admitted'
      | 'agg_hook_only_rejected'
      | 'empty';
    // What-if verdict for the projected gas-adjusted gate (see
    // `AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE`). Computed
    // regardless of the kill-switch state so `KBudgetAdmitProjectedLoss`
    // can size the population the new gate would reject BEFORE we flip
    // it on in prod. Only meaningful when `bothPresent` — undefined
    // otherwise.
    //
    //   'admit_both'          — existing gate admitted AND projection-
    //                           only gate would also admit (post-flip
    //                           behavior unchanged).
    //   'admit_raw_only'      — existing gate admitted BUT projection-
    //                           only gate would reject (the population
    //                           the flip removes).
    //   'reject_raw_amount'   — existing raw-amount gate already
    //                           rejected (projection irrelevant). Split
    //                           from `reject_gas_use` per Codex
    //                           adversarial-review finding #2 so the
    //                           metric can distinguish which mechanism
    //                           already covers a bucket.
    //   'reject_gas_use'      — existing gas-use gate already rejected
    //                           (projection irrelevant).
    //   'no_data'             — gasCostInQuoteToken missing on a side;
    //                           gate defensively admits.
    projectedGateVerdict?:
      | 'admit_both'
      | 'admit_raw_only'
      | 'reject_raw_amount'
      | 'reject_gas_use'
      | 'no_data';
    // Agg-hook protocol tag (e.g. 'FluidDexT1') for the verdict above,
    // derived from the agg-hook winner's hook address via the registry.
    // Undefined when `projectedGateVerdict` is undefined or when the
    // hook address isn't in the registry.
    projectedGateProtocol?: string;
  } {
    const quotes = percentageToSortedQuotes.get(percentage) || [];
    // First filter valid quotes
    const validQuotes = quotes.filter(quote => {
      const route = quote.route as RouteBasic<TPool>;
      return (
        !this.sharesPoolsWith(route, usedRoutes) &&
        !this.hasEthWethTokenConflict(route, usedRoutes, chainId)
      );
    });

    // Partition by class. `validQuotes` preserves the input order (which is
    // sorted by amount upstream), so each class is already amount-sorted.
    const noHookQuotes: QuoteBasic[] = [];
    const aggHookQuotes: QuoteBasic[] = [];
    for (const quote of validQuotes) {
      const route = quote.route as RouteBasic<TPool>;
      if (routeUsesAggHook(route, chainId)) {
        aggHookQuotes.push(quote);
      } else {
        noHookQuotes.push(quote);
      }
    }

    const k = this.MAX_VALID_QUOTES_PER_PERCENTAGE;
    const bothPresent = noHookQuotes.length > 0 && aggHookQuotes.length > 0;
    const noHookBudgetIfPartitioned = Math.ceil(k / 2);
    const useBothPopulatedPartition =
      bothPresent &&
      this.isAggHookCompetitive(
        aggHookQuotes,
        noHookQuotes,
        noHookBudgetIfPartitioned,
        tradeType
      );
    // Sole-candidate gate: when only agg-hook quotes are present at
    // this percentage, the K-budget partition gate has no no-hook
    // anchor and would otherwise admit agg-hook by default. Compare
    // against the cheapest no-hook quote anywhere in
    // `percentageToSortedQuotes` (the alternative DFS would pick if
    // agg-hook were excluded from the trade) and reject when the
    // delta exceeds tolerance. See PR #8248 instrumentation for the
    // prod evidence.
    const useAggHookSoleCandidate =
      !bothPresent &&
      noHookQuotes.length === 0 &&
      aggHookQuotes.length > 0 &&
      this.isAggHookSoleCandidateCompetitive(
        aggHookQuotes,
        percentageToSortedQuotes,
        chainId
      );

    let noHookBudget = 0;
    let aggHookBudget = 0;
    if (useBothPopulatedPartition) {
      noHookBudget = noHookBudgetIfPartitioned;
      aggHookBudget = k - noHookBudgetIfPartitioned;
    } else if (noHookQuotes.length > 0) {
      // Either bothPresent + gate rejected (agg-hook is gas-bad vs
      // displaced runner-up), or no-hook-only bucket. Either way, all
      // K slots go to no-hook.
      noHookBudget = k;
    } else if (useAggHookSoleCandidate) {
      aggHookBudget = k;
    }
    // else: noHookQuotes.length === 0 && sole-candidate gate rejected.
    // Both budgets stay 0; bucket has no usable candidates.

    const returnedQuotes = [
      ...noHookQuotes.slice(0, noHookBudget),
      ...aggHookQuotes.slice(0, aggHookBudget),
    ];

    // Instrumentation is gated on the partition having actually fired
    // (`useBothPopulatedPartition`), so the "evicts better no-hook" log
    // accurately describes what happened. The sole-candidate path still
    // applies when only the agg-hook class is populated.
    if (instrumentation && instrumentation.testAggHooks) {
      if (useBothPopulatedPartition) {
        this.maybeLogPartitionDecision(
          percentage,
          chainId,
          noHookQuotes,
          aggHookQuotes,
          noHookBudget,
          aggHookBudget,
          instrumentation
        );
        this.maybeLogPartitionGasAdjustedDecision(
          percentage,
          chainId,
          noHookQuotes,
          aggHookQuotes,
          noHookBudget,
          instrumentation
        );
        // Anchor-analysis instrumentation: PR #8327's prod data showed
        // gas-cost-per-gas-unit is consistent between control and
        // treatment runs (~0.298 in WETH→USDC trades), so the residual
        // UniRoute-wins-by-gas-adj losses aren't from gas-pricing
        // inconsistency. A specific failing trace
        // (`7343506789041406327`) showed treatment picked a Fluid-hook
        // v4 terminal instead of control's lower-gas no-hook v4
        // terminal at the same 55% bucket, even though the no-hook
        // v4 was in treatment's universe. Hypothesis: the K-budget
        // gate anchors on `noHookQuotes[0]` (best by raw amount) but
        // the LOWEST-GAS no-hook in the bucket is what would have
        // produced control's preferred combination. When those differ
        // and the gate's anchor is gas-heavier than the agg-hook
        // winner, the gate admits agg-hook → DFS evicts the lower-gas
        // no-hook from K=2 at that percentage.
        //
        // This emission compares (a) the agg-hook winner's gas to (b)
        // the lowest-gas no-hook in the bucket (not the gate's actual
        // anchor) so prod telemetry can size the population where
        // anchor choice matters.
        this.maybeLogPartitionAnchorAnalysis(
          percentage,
          chainId,
          noHookQuotes,
          aggHookQuotes,
          instrumentation
        );
        // Investigation: the `isAggHookCompetitive` early-return at "no
        // displacement happens" skips the gas check entirely, so an agg-hook
        // quote with materially higher gas use still gets a slot when
        // `noHookQuotes.length <= noHookBudgetIfPartitioned`. The existing
        // PartitionDecision / PartitionGasAdjustedDecision instrumentation
        // both short-circuit on the same condition, so this case is
        // currently invisible in prod telemetry. Fire a dedicated signal.
        if (noHookQuotes.length <= noHookBudgetIfPartitioned) {
          this.maybeLogGateEarlyReturnLeak(
            percentage,
            chainId,
            noHookQuotes,
            aggHookQuotes,
            instrumentation
          );
        }
      } else if (aggHookQuotes.length > 0 && noHookQuotes.length === 0) {
        this.maybeLogAggHookSoleCandidate(
          percentage,
          chainId,
          aggHookQuotes,
          instrumentation
        );
        // Cross-bucket gas comparison: now that PR #8195 has closed the
        // K-budget gate's early-return leak in prod, the residual loss
        // bursts (peak ~48/10min vs pre-fix peak ~193/10min) come from
        // this sole-candidate path — where no no-hook quote exists at
        // the current percentage to anchor the gate. Compare the agg-
        // hook winner against the cheapest no-hook quote present at any
        // OTHER percentage (the alternative DFS would pick if we
        // excluded agg-hook entirely from this trade) so we can prove
        // the residual mechanism in prod telemetry before drafting a
        // fix.
        this.maybeLogAggHookSoleCandidateGasComparison(
          percentage,
          chainId,
          aggHookQuotes,
          percentageToSortedQuotes,
          instrumentation
        );
        // Sole-candidate gate decision (companion to PartitionDecision):
        // tells us in prod telemetry how often the gate admitted vs
        // rejected. The `verdict` tag should track the harmful-case
        // suppression rate post-fix — admitted should drop relative to
        // the volume of AggHookSoleCandidateGasComparison emissions
        // with verdict `agghook_more_gas`.
        void instrumentation.ctx.metrics.count(
          buildMetricKey('QuoteBestSplitFinder.SoleCandidateDecision'),
          1,
          {
            tags: [
              ...instrumentation.metricTags,
              `testAggHooks:${instrumentation.testAggHooks}`,
              `tradeType:${instrumentation.tradeType}`,
              `soleCandidateVerdict:${
                useAggHookSoleCandidate ? 'admitted' : 'rejected'
              }`,
            ],
          }
        );
      }
    }

    // The K-slot truncation discards no-hook quotes whose index >= noHookBudget.
    // Track them so `findBestSplits` can size "permanent exclusion" — routes
    // that never appear anywhere else in the final result, so eviction was
    // load-bearing for this percentage.
    const displacedNoHookQuotes =
      useBothPopulatedPartition && noHookQuotes.length > noHookBudget
        ? noHookQuotes.slice(noHookBudget)
        : [];
    // Strict counterfactual subset: only the no-hook ranks in
    // `[noHookBudget, k)` that would have entered the K-slot pool if
    // the partition gate had rejected (and thus assigned all k slots
    // to no-hook). Ranks ≥ k are outside the K-slot pool regardless
    // of the gate decision, so the partition did NOT evict them.
    // Used exclusively by `emitKBudgetEvictionImpact` (Codex review
    // finding #3) — the broader `displacedNoHookQuotes` above
    // remains the input for `KBudgetEvictionPermanentExclusion`.
    const partitionEvictedNoHookQuotes =
      useBothPopulatedPartition && noHookQuotes.length > noHookBudget
        ? noHookQuotes.slice(noHookBudget, k)
        : [];

    let bucketShape:
      | 'both_populated_partition_admitted'
      | 'both_populated_partition_rejected'
      | 'no_hook_only'
      | 'agg_hook_only_admitted'
      | 'agg_hook_only_rejected'
      | 'empty';
    if (bothPresent) {
      bucketShape = useBothPopulatedPartition
        ? 'both_populated_partition_admitted'
        : 'both_populated_partition_rejected';
    } else if (noHookQuotes.length > 0) {
      bucketShape = 'no_hook_only';
    } else if (aggHookQuotes.length > 0) {
      bucketShape = useAggHookSoleCandidate
        ? 'agg_hook_only_admitted'
        : 'agg_hook_only_rejected';
    } else {
      bucketShape = 'empty';
    }

    // What-if verdict for the projected gas-adjusted gate. Computed
    // here (not inside `isAggHookCompetitive`) so the existing gate's
    // signature stays unchanged and unit-test mocks don't have to
    // populate `gasCostInQuoteToken`. Only computed when both classes
    // are populated, otherwise the gate doesn't run.
    let projectedGateVerdict:
      | 'admit_both'
      | 'admit_raw_only'
      | 'reject_raw_amount'
      | 'reject_gas_use'
      | 'no_data'
      | undefined;
    let projectedGateProtocol: string | undefined;
    // Skip the verdict computation entirely on non-canary paths. The
    // only production consumer of this telemetry is
    // `emitKBudgetAdmitProjectedLoss`, which is gated on
    // `testAggHooks`. Without this guard the recursive DFS pays for
    // bigint arithmetic, hook-protocol lookup, and an extra
    // gas-cost scan every both-populated bucket — which under
    // wall-clock timeout pressure can convert successful searches
    // into partial searches and worse user-visible quotes
    // (Codex round-4 finding). The actual kill-switch enforcement
    // lives in `isAggHookCompetitive`, which keeps running
    // unconditionally.
    if (bothPresent && instrumentation?.testAggHooks) {
      // Disambiguate raw vs gas-use rejection FIRST and short-
      // circuit before paying for `projectedGateWouldAdmit` —
      // projection is irrelevant when the existing gates already
      // rejected (Codex round-4 finding). Codex round-2 finding #2:
      // a missing `gasCostInQuoteToken` (projection no_data) must
      // NOT suppress a real raw/gas rejection. Round-1 finding #2:
      // treating `!useBothPopulatedPartition` as "raw or gas
      // rejected" mis-tags projection-only rejects.
      const rejectReason = this.existingGateRejectReason(
        aggHookQuotes,
        noHookQuotes,
        noHookBudgetIfPartitioned,
        tradeType
      );
      if (rejectReason === 'raw_amount') {
        projectedGateVerdict = 'reject_raw_amount';
      } else if (rejectReason === 'gas_use') {
        projectedGateVerdict = 'reject_gas_use';
      } else {
        const projectionAdmits = this.projectedGateWouldAdmit(
          aggHookQuotes,
          noHookQuotes,
          noHookBudgetIfPartitioned,
          tradeType
        );
        if (projectionAdmits === undefined) {
          projectedGateVerdict = 'no_data';
        } else if (projectionAdmits) {
          projectedGateVerdict = 'admit_both';
        } else {
          // Existing raw/gas gates would have admitted, but the
          // projection-only check would reject. This is the
          // `admit_raw_only` population the metric must size —
          // whether the kill-switch is on (projection actually
          // rejected) or off (projection would reject if flipped).
          projectedGateVerdict = 'admit_raw_only';
        }
      }
      // Tag with the agg-hook winner's protocol when resolvable.
      const aggHookWinnerRoute = aggHookQuotes[0].route as RouteBasic<TPool>;
      for (const pool of aggHookWinnerRoute.path) {
        if (!(pool instanceof V4Pool)) continue;
        const hooks = pool.hooks;
        if (typeof hooks !== 'string') continue;
        const protocol = getProtocolForAggHookAddress(
          hooks.toLowerCase(),
          chainId
        );
        if (protocol !== undefined) {
          projectedGateProtocol = protocol;
          break;
        }
      }
    }

    return {
      quotes: returnedQuotes,
      totalCount: quotes.length,
      validCount: validQuotes.length,
      returnedCount: returnedQuotes.length,
      partitionAdmittedAggHook: useBothPopulatedPartition,
      displacedNoHookQuotes,
      partitionEvictedNoHookQuotes,
      // Only populated when the partition gate fired. `aggHookQuotes[0]`
      // and `noHookQuotes[0]` are non-empty whenever
      // `useBothPopulatedPartition` is true (the gate requires
      // `bothPresent`), so the indexing is safe under the same gate.
      admittedAggHookQuote: useBothPopulatedPartition
        ? aggHookQuotes[0]
        : undefined,
      slotZeroNoHookQuote: useBothPopulatedPartition
        ? noHookQuotes[0]
        : undefined,
      bucketShape,
      projectedGateVerdict,
      projectedGateProtocol,
    };
  }

  /**
   * Returns true if it's worth reserving a partition slot for the agg-hook
   * class — i.e., the agg-hook winner is at most
   * `AGG_HOOK_PARTITION_TOLERANCE_BPS` worse than the displaced no-hook
   * runner-up on raw amount, AND uses at most
   * `AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS` more gas than the runner-up.
   *
   * Both gates must pass. The raw gate (added in PR #8114) prevents the
   * partition from evicting a strictly-better no-hook quote on amount. The
   * gas gate (added here) prevents it from keeping a quote that ties on
   * raw but burns materially more gas — the residual loss pattern that
   * PR #8132/#8142 instrumentation captured in prod at ~7,665 occurrences
   * per 10 minutes (80–97k extra gas units per partition firing).
   *
   * Inputs are pre-sorted by amount in the trade-direction-appropriate
   * order (best first). `noHookBudgetIfPartitioned` is the count of
   * no-hook quotes that would be kept under the partition (typically
   * Math.ceil(k/2)); the displaced quote (when one exists) is therefore
   * at `noHookQuotes[noHookBudgetIfPartitioned]`.
   *
   * Anchoring:
   *   raw-bps gate runs ONLY when displacement happens (a runner-up
   *     exists at `noHookQuotes[noHookBudgetIfPartitioned]`). If no
   *     runner-up exists, nothing is being evicted, so the raw badness
   *     comparison has no meaningful anchor — skip the raw check.
   *   gas-use gate runs ALWAYS. By default it anchors against
   *     `noHookQuotes[0]` (best no-hook by raw amount). When the
   *     kill-switch `AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR` is
   *     enabled, it anchors against the lowest-`gasUse` quote across
   *     all of `noHookQuotes`. The lowest-gas anchor reflects the
   *     alternative DFS would pick if agg-hook were excluded from the
   *     candidate set — the raw winner only coincides with that
   *     anchor when it also happens to be the cheapest on gas, which
   *     prod telemetry (`PartitionAnchorAnalysis` metric, 60 min on
   *     `commit-fa30fa0`) showed is true 50.6% of the time. In the
   *     other 47.0% the raw-anchor would admit agg-hook while the
   *     lowest-gas anchor would reject — the prod-observed proximate
   *     cause of the Cat-B losses traced to specific requests (e.g.
   *     `5715715370883124467` fires `firedAnchorSubOptimal=true` 5×
   *     in a single LINK→USDT $100k EXACT_IN trace).
   *
   * Pre-fix (PR #8161) anchored gas against `noHookRunnerUp` and
   * short-circuited via `noHookQuotes.length <= noHookBudgetIfPartitioned`,
   * which skipped the gas check entirely when no displacement happened.
   * Prod telemetry from PR #8182's `GateEarlyReturnLeak` metric
   * recorded 100+ leak emissions in the first 3 min of the fixed
   * deploy, with sample gas deltas matching the 80k/97k pattern seen
   * pre-PR-#8161 — proving the leak was the proximate cause of the
   * residual ~50/min losses.
   *
   * If `gasDetails.gasUse` is absent on either side, the gas gate is
   * skipped (preserves test-mock compatibility).
   */
  private isAggHookCompetitive(
    aggHookQuotes: QuoteBasic[],
    noHookQuotes: QuoteBasic[],
    noHookBudgetIfPartitioned: number,
    tradeType: TradeType
  ): boolean {
    if (aggHookQuotes.length === 0) return false;
    // Defensive: caller's `bothPresent` check guarantees noHookQuotes
    // is non-empty before invoking. Guard the array-access below
    // regardless so this stays safe in isolation.
    if (noHookQuotes.length === 0) return true;

    const aggHookWinner = aggHookQuotes[0];
    const noHookWinner = noHookQuotes[0];
    const noHookRunnerUp =
      noHookQuotes.length > noHookBudgetIfPartitioned
        ? noHookQuotes[noHookBudgetIfPartitioned]
        : undefined;

    // --- Raw-amount gate (PR #8114) ---
    // Scoped to the displacement case: only meaningful when a no-hook
    // quote is actually being kicked out. With k=2 and
    // noHookBudgetIfPartitioned=1, this fires iff noHookQuotes.length>=2.
    if (noHookRunnerUp !== undefined) {
      // Direction-aware "badness" = how much the agg-hook winner is worse
      // than the no-hook quote the partition would displace.
      //   EXACT_IN: higher amount is better → badness = runnerUp.amount - winner.amount
      //   EXACT_OUT: lower amount is better → badness = winner.amount - runnerUp.amount
      const badness =
        tradeType === TradeType.ExactIn
          ? noHookRunnerUp.amount - aggHookWinner.amount
          : aggHookWinner.amount - noHookRunnerUp.amount;

      if (badness > 0n) {
        // bps comparison without floats:
        //   (badness / runnerUp.amount) * 10000 <= tolerance
        //   ↔ badness * 10000 <= tolerance * runnerUp.amount
        if (
          badness * 10000n >
          this.AGG_HOOK_PARTITION_TOLERANCE_BPS * noHookRunnerUp.amount
        ) {
          return false;
        }
      }
    }

    // --- Gas-use gate (PR #8161, extended to anchor on `noHookWinner`) ---
    // Direction-agnostic: lower gas is always better. The anchor is
    // either the raw winner (`noHookQuotes[0]`) or the lowest-gas
    // no-hook in the bucket, gated by
    // `AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR`. The lowest-gas
    // anchor is what `maybeLogPartitionAnchorAnalysis` measures, and
    // prod data showed the raw-anchor admits agg-hook in 47% of
    // partition firings where the lowest-gas anchor would reject —
    // the proximate cause of the Cat-B losses traced to specific
    // requests (e.g. `5715715370883124467`). Skip if gas info is
    // missing on either side (preserves backward compat with code
    // paths that don't populate gasDetails, notably unit-test mocks).
    const noHookAnchorQuote = this.AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR
      ? this.lowestNoHookGasQuote(noHookQuotes)
      : noHookWinner;
    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    const noHookAnchorGasUse = noHookAnchorQuote?.gasDetails?.gasUse;
    if (aggHookGasUse !== undefined && noHookAnchorGasUse !== undefined) {
      if (aggHookGasUse > noHookAnchorGasUse) {
        const gasUseDelta = aggHookGasUse - noHookAnchorGasUse;
        if (gasUseDelta > this.AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS) {
          return false;
        }
      }
    }

    // NOTE: the projected gas-adjusted comparison
    // (`projectedGateWouldAdmit`) is intentionally NOT used here for
    // enforcement. Codex adversarial-review round-5 finding #1:
    // hard-pruning agg-hook on a local projected delta is unsafe
    // because the DFS hasn't yet seen future-percentage pool
    // conflicts. A locally gas-adj-worse agg-hook can be globally
    // better when admitting it avoids a future conflict the no-hook
    // anchor would have caused. The K-budget admit/reject decision
    // therefore stays driven by the existing raw-amount and gas-USE
    // gates, which use simpler, more conservative criteria that don't
    // depend on quote-token projection.
    //
    // The projection itself remains as TELEMETRY ONLY (computed in
    // `getBestUnusedQuotesStats` under the `testAggHooks` gate). The
    // `AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE` env flag is
    // currently a no-op for enforcement and is reserved for a future
    // conflict-aware enforcement implementation. Documented in the
    // field's JSDoc.
    return true;
  }

  /**
   * Returns the minimum `gasDetails.gasUse` across `noHookQuotes`, or
   * undefined when no quote in the input has gas info. Used by the
   * gas-use gate when `AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR` is on
   * so the anchor reflects the cheapest alternative DFS would pick
   * (rather than the raw winner, which may coincidentally have higher
   * gas than another viable no-hook in the same bucket).
   */
  private lowestNoHookGasUse(noHookQuotes: QuoteBasic[]): bigint | undefined {
    let lowest: bigint | undefined;
    for (const quote of noHookQuotes) {
      const gasUse = quote.gasDetails?.gasUse;
      if (gasUse === undefined) continue;
      if (lowest === undefined || gasUse < lowest) {
        lowest = gasUse;
      }
    }
    return lowest;
  }

  /**
   * Returns the no-hook quote with the minimum `gasDetails.gasUse`, or
   * undefined when no quote in the input has gas info. Companion to
   * `lowestNoHookGasUse` used by the projected gas-adjusted gate
   * (`AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE`) which needs the
   * full anchor quote — not just its gasUse — to read `.amount` and
   * `.gasDetails.gasCostInQuoteToken` for the projection.
   */
  private lowestNoHookGasQuote(
    noHookQuotes: QuoteBasic[]
  ): QuoteBasic | undefined {
    return this.lowestNoHookGasQuoteInDisplacedSlice(
      noHookQuotes,
      0,
      noHookQuotes.length
    );
  }

  /**
   * Returns the no-hook quote with the minimum `gasDetails.gasUse`
   * within the half-open slice `[startIdx, endIdx)` of raw-sorted
   * `noHookQuotes`, or undefined when no quote in that slice has gas
   * info.
   *
   * Used by the projected gas-adjusted gate. The slice must be the
   * DISPLACED set — quotes the partition would return if it
   * REJECTED agg-hook but would NOT return if it ADMITTED. Anchoring
   * on the kept set (e.g. `noHookQuotes[0]`) lets the projection
   * reject agg-hook against a quote it doesn't actually displace
   * (Codex adversarial-review round-3 finding). For the canonical
   * K=2, noHookBudgetIfPartitioned=1 case, the displaced slice is
   * `[1, 2)` i.e. just `noHookQuotes[1]` (the runner-up).
   */
  private lowestNoHookGasQuoteInDisplacedSlice(
    noHookQuotes: QuoteBasic[],
    startIdx: number,
    endIdx: number
  ): QuoteBasic | undefined {
    let best: QuoteBasic | undefined;
    let lowest: bigint | undefined;
    const upper = Math.min(endIdx, noHookQuotes.length);
    for (let i = Math.max(0, startIdx); i < upper; i++) {
      const quote = noHookQuotes[i];
      const gasUse = quote.gasDetails?.gasUse;
      if (gasUse === undefined) continue;
      if (lowest === undefined || gasUse < lowest) {
        lowest = gasUse;
        best = quote;
      }
    }
    return best;
  }

  /**
   * Returns true if the projected gas-adjusted gate WOULD admit the
   * agg-hook winner, false if it would reject, undefined when the
   * required `gasCostInQuoteToken` is missing on either side.
   *
   * Implements the same comparison as the in-gate logic in
   * `isAggHookCompetitive` but as a side-effect-free predicate so the
   * verdict can be reported regardless of the kill-switch state (the
   * actual gate only runs when `AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE`
   * is true, but we want what-if telemetry pre-flip too).
   *
   * Anchor: lowest-gas no-hook quote AMONG THE TOP-K returnable
   * no-hooks (`MAX_VALID_QUOTES_PER_PERCENTAGE`), independent of
   * `AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR`. When the projection
   * rejects, the partition fills all K slots with the top-K no-hook
   * by raw — so the alternative DFS would actually pick is one of
   * those, not a phantom lowest-gas quote outside the candidate
   * pool. Codex adversarial-review finding #3 (round 1) split the
   * anchor from the legacy flag; round 2 finding #1 bounded it to
   * the K-returnable slice.
   */
  /**
   * Returns the reason the existing `isAggHookCompetitive` gates
   * (raw-amount + gas-use) would reject the agg-hook winner, or
   * undefined if neither rejects. Side-effect-free predicate used by
   * the projected-loss metric to distinguish `reject_raw_amount` from
   * `reject_gas_use` — without this split the metric conflates both
   * mechanisms and dashboards can't tell which Cat-A/Cat-B
   * populations are already covered (Codex adversarial-review
   * finding #2).
   *
   * Mirrors the in-gate logic at lines ~773-824. Note: this does NOT
   * include the projected gas-adj gate — that's handled separately
   * via `projectedGateWouldAdmit` because its verdict is the
   * what-if signal we're measuring.
   */
  private existingGateRejectReason(
    aggHookQuotes: QuoteBasic[],
    noHookQuotes: QuoteBasic[],
    noHookBudgetIfPartitioned: number,
    tradeType: TradeType
  ): 'raw_amount' | 'gas_use' | undefined {
    if (aggHookQuotes.length === 0) return undefined;
    if (noHookQuotes.length === 0) return undefined;
    const aggHookWinner = aggHookQuotes[0];
    const noHookWinner = noHookQuotes[0];
    const noHookRunnerUp =
      noHookQuotes.length > noHookBudgetIfPartitioned
        ? noHookQuotes[noHookBudgetIfPartitioned]
        : undefined;

    // Raw-amount gate (mirrors lines 773-798).
    if (noHookRunnerUp !== undefined) {
      const badness =
        tradeType === TradeType.ExactIn
          ? noHookRunnerUp.amount - aggHookWinner.amount
          : aggHookWinner.amount - noHookRunnerUp.amount;
      if (badness > 0n) {
        if (
          badness * 10000n >
          this.AGG_HOOK_PARTITION_TOLERANCE_BPS * noHookRunnerUp.amount
        ) {
          return 'raw_amount';
        }
      }
    }

    // Gas-use gate (mirrors lines 812-824).
    const anchor = this.AGG_HOOK_PARTITION_USE_LOWEST_GAS_ANCHOR
      ? this.lowestNoHookGasQuote(noHookQuotes)
      : noHookWinner;
    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    const anchorGasUse = anchor?.gasDetails?.gasUse;
    if (aggHookGasUse !== undefined && anchorGasUse !== undefined) {
      if (aggHookGasUse > anchorGasUse) {
        const gasUseDelta = aggHookGasUse - anchorGasUse;
        if (gasUseDelta > this.AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS) {
          return 'gas_use';
        }
      }
    }

    return undefined;
  }

  private projectedGateWouldAdmit(
    aggHookQuotes: QuoteBasic[],
    noHookQuotes: QuoteBasic[],
    noHookBudgetIfPartitioned: number,
    tradeType: TradeType
  ): boolean | undefined {
    if (aggHookQuotes.length === 0 || noHookQuotes.length === 0) {
      return undefined;
    }
    const aggHookWinner = aggHookQuotes[0];
    // Anchor among the DISPLACED no-hooks (slice
    // [noHookBudgetIfPartitioned, MAX_VALID_QUOTES_PER_PERCENTAGE)).
    // The kept set is `noHookQuotes[0..noHookBudgetIfPartitioned)` —
    // both admit and reject outcomes keep those, so they're not
    // displaced by the agg-hook admission. Anchoring on the kept
    // set could reject agg-hook against a quote it doesn't replace
    // (Codex round-3 finding).
    const anchor = this.lowestNoHookGasQuoteInDisplacedSlice(
      noHookQuotes,
      noHookBudgetIfPartitioned,
      this.MAX_VALID_QUOTES_PER_PERCENTAGE
    );
    if (anchor === undefined) return undefined;
    const aggGasQT = aggHookWinner.gasDetails?.gasCostInQuoteToken;
    const anchorGasQT = anchor.gasDetails?.gasCostInQuoteToken;
    if (aggGasQT === undefined || anchorGasQT === undefined) {
      return undefined;
    }
    const gasOverheadQT = aggGasQT - anchorGasQT;
    const rawImprovementQT =
      tradeType === TradeType.ExactIn
        ? aggHookWinner.amount - anchor.amount
        : anchor.amount - aggHookWinner.amount;
    return (
      gasOverheadQT - rawImprovementQT <=
      this.AGG_HOOK_PROJECTED_LOSS_TOLERANCE_QT
    );
  }

  /**
   * Returns true if a sole-candidate agg-hook winner (i.e. no no-hook
   * quote present at this percentage bucket) is competitive enough on
   * gas to keep in the candidate set. Anchored against the cheapest
   * no-hook quote anywhere in `percentageToSortedQuotes` — see
   * `AGG_HOOK_SOLE_CANDIDATE_GAS_TOLERANCE_UNITS` for the design
   * rationale and prod evidence.
   *
   * Defensive admissions (returns true):
   *   - `aggHookQuotes.length === 0` (caller guarantees > 0, but
   *     guard the array access anyway)
   *   - agg-hook winner has no `gasDetails.gasUse` — preserves test-
   *     mock compatibility
   *   - no no-hook quote with gas info exists anywhere — agg-hook is
   *     the only option for this trade; rejecting it would leave the
   *     bucket with no candidates and produce a worse user outcome
   *     than admitting a gas-bad route
   *
   * Rejects (returns false) when:
   *   `aggHookGasUse - cheapestNoHookGasUse > AGG_HOOK_SOLE_CANDIDATE_GAS_TOLERANCE_UNITS`
   */
  private isAggHookSoleCandidateCompetitive(
    aggHookQuotes: QuoteBasic[],
    percentageToSortedQuotes: Map<number, QuoteBasic[]>,
    chainId: ChainId
  ): boolean {
    if (aggHookQuotes.length === 0) return false;
    const aggHookWinner = aggHookQuotes[0];
    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    if (aggHookGasUse === undefined) return true;

    // Find the cheapest no-hook quote anywhere by gasUse. O(total
    // quotes) — typical buckets are ~5-10 quotes across ~20
    // percentages, so this is a small constant per sole-candidate
    // firing.
    let cheapestNoHookGasUse: bigint | undefined;
    for (const bucket of percentageToSortedQuotes.values()) {
      for (const quote of bucket) {
        const route = quote.route as RouteBasic<TPool>;
        if (routeUsesAggHook(route, chainId)) continue;
        const gasUse = quote.gasDetails?.gasUse;
        if (gasUse === undefined) continue;
        if (
          cheapestNoHookGasUse === undefined ||
          gasUse < cheapestNoHookGasUse
        ) {
          cheapestNoHookGasUse = gasUse;
        }
      }
    }

    // No fallback exists; admit agg-hook so the trade has at least
    // one route.
    if (cheapestNoHookGasUse === undefined) return true;

    if (aggHookGasUse > cheapestNoHookGasUse) {
      const gasUseDelta = aggHookGasUse - cheapestNoHookGasUse;
      if (gasUseDelta > this.AGG_HOOK_SOLE_CANDIDATE_GAS_TOLERANCE_UNITS) {
        return false;
      }
    }
    return true;
  }

  /**
   * Investigation-only: confirms whether the K-budget partition is responsible
   * for evicting a better no-hook quote in favor of an agg-hook quote at a
   * given percentage step. Emits a metric on every partition decision (with
   * verdict tag), and a structured log only on the "agg-hook winner is worse
   * than displaced no-hook runner-up" case, capped per-request.
   */
  private maybeLogPartitionDecision(
    percentage: number,
    chainId: ChainId,
    noHookQuotes: QuoteBasic[],
    aggHookQuotes: QuoteBasic[],
    noHookBudget: number,
    aggHookBudget: number,
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    // Without a no-hook runner-up there's nobody to evict — partition was a
    // no-op on the no-hook side. Skip.
    if (noHookQuotes.length <= noHookBudget) return;
    if (aggHookQuotes.length === 0) return;

    const aggHookWinner = aggHookQuotes[0];
    const noHookRunnerUp = noHookQuotes[noHookBudget];
    const noHookWinner = noHookQuotes[0];

    // For EXACT_IN, higher amount is better. For EXACT_OUT, lower amount is
    // better. Compare the agg-hook winner against the no-hook runner-up
    // (the candidate the partition is implicitly evicting).
    const isExactIn = instrumentation.tradeType === TradeType.ExactIn;
    const aggHookWorseThanRunnerUp = isExactIn
      ? aggHookWinner.amount < noHookRunnerUp.amount
      : aggHookWinner.amount > noHookRunnerUp.amount;

    const verdictTag = `partitionVerdict:${
      aggHookWorseThanRunnerUp
        ? 'agghook_worse_than_runnerup'
        : 'agghook_better_or_tie'
    }`;
    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.PartitionDecision'),
      1,
      {
        tags: [
          ...instrumentation.metricTags,
          verdictTag,
          `testAggHooks:${instrumentation.testAggHooks}`,
          `tradeType:${instrumentation.tradeType}`,
        ],
      }
    );

    if (!aggHookWorseThanRunnerUp) return;
    if (instrumentation.partitionEvictLogBudget.remaining <= 0) return;
    instrumentation.partitionEvictLogBudget.remaining -= 1;

    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder partition evicts better no-hook',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        noHookCount: noHookQuotes.length,
        aggHookCount: aggHookQuotes.length,
        noHookBudget,
        aggHookBudget,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
        },
        noHookRunnerUp: {
          routeHash: hashForLogging(noHookRunnerUp.route.toString()),
          amount: noHookRunnerUp.amount.toString(),
        },
        noHookWinner: {
          routeHash: hashForLogging(noHookWinner.route.toString()),
          amount: noHookWinner.amount.toString(),
        },
      }
    );
  }

  /**
   * Investigation-only: catches the case where the agg-hook code path is
   * selecting an agg-hook quote at a percentage because NO no-hook candidate
   * is present in `percentageToSortedQuotes` at that percentage — i.e. the
   * agg-hook quote wins by default, not by partition eviction. This is the
   * upstream-filter signal: it implicates cached routes / route cap / the
   * pre-`findBestSplits` percentage-bucket assembly rather than K-budget.
   */
  private maybeLogAggHookSoleCandidate(
    percentage: number,
    chainId: ChainId,
    aggHookQuotes: QuoteBasic[],
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    if (aggHookQuotes.length === 0) return;
    const aggHookWinner = aggHookQuotes[0];

    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.AggHookSoleCandidate'),
      1,
      {
        tags: [
          ...instrumentation.metricTags,
          `testAggHooks:${instrumentation.testAggHooks}`,
          `tradeType:${instrumentation.tradeType}`,
        ],
      }
    );

    instrumentation.aggHookAttribution.firedSoleCandidateAdmit = true;
    if (instrumentation.soleCandidateLogBudget.remaining <= 0) return;
    instrumentation.soleCandidateLogBudget.remaining -= 1;

    // Include gasUse so DD analytics can correlate sole-candidate firings
    // with the high-gas Curve+Fluid path observed in prod losses (no
    // no-hook competitor exists to anchor a relative comparison, so we log
    // the absolute gas-use to let queries filter by magnitude).
    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder agg-hook quote selected with no no-hook competitor',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        aggHookCount: aggHookQuotes.length,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
          gasUse: aggHookWinner.gasDetails?.gasUse?.toString(),
        },
      }
    );
  }

  /**
   * Investigation-only: companion to maybeLogAggHookSoleCandidate that
   * cross-references the agg-hook winner's gas use against the cheapest
   * no-hook quote present at ANY other percentage in
   * `percentageToSortedQuotes`. The cheapest-anywhere no-hook is the
   * "fallback alternative" — what DFS would have available if agg-hook
   * were excluded entirely from the trade — so a sole-candidate firing
   * where the agg-hook is materially more gas than the cheapest no-hook
   * elsewhere is strong evidence that the bucket-level absence of a
   * no-hook competitor is letting a gas-bad route in.
   *
   * This is the post-PR-#8195 residual signal: with the K-budget gate
   * early-return leak closed, prod still sees ~30-48 UniRoute-wins per
   * 10-min burst (vs ~150-190 pre-#8195) on the same Curve+Fluid v4
   * chain shape. Those bursts come from this code path — the gate has
   * no anchor when `noHookQuotes.length === 0`. This emission lets us
   * size the harmful sole-candidate population in prod before we draft
   * the next fix (likely an absolute-gas threshold or per-percentage
   * route-cap balancing upstream).
   *
   * Emits:
   *   metric `QuoteBestSplitFinder.AggHookSoleCandidateGasComparison`
   *     tagged `gasVerdict:{agghook_more_gas, agghook_equal_or_less_gas,
   *     no_nohook_anywhere, gas_info_missing}` + standard tags. Fires on
   *     every sole-candidate firing where this method is invoked.
   *   log `'QuoteBestSplitFinder agg-hook sole-candidate is gas-worse
   *     than best no-hook elsewhere'` only when verdict is
   *     `agghook_more_gas`, capped per request via
   *     `soleCandidateGasComparisonLogBudget`. Carries route hashes,
   *     percentages, and gas-use values for downstream correlation
   *     with the residual UniRoute-wins shape.
   */
  private maybeLogAggHookSoleCandidateGasComparison(
    percentage: number,
    chainId: ChainId,
    aggHookQuotes: QuoteBasic[],
    percentageToSortedQuotes: Map<number, QuoteBasic[]>,
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    if (aggHookQuotes.length === 0) return;
    const aggHookWinner = aggHookQuotes[0];

    const baseTags = [
      ...instrumentation.metricTags,
      `testAggHooks:${instrumentation.testAggHooks}`,
      `tradeType:${instrumentation.tradeType}`,
    ];

    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;

    // Scan every bucket in percentageToSortedQuotes for the cheapest
    // no-hook quote (smallest gasUse). This is direction-agnostic
    // (lower gas always better) and trade-agnostic (we don't try to
    // reason about raw amount across percentages — that's DFS's job).
    let cheapestNoHookQuote: QuoteBasic | undefined;
    let cheapestNoHookGasUse: bigint | undefined;
    for (const bucket of percentageToSortedQuotes.values()) {
      for (const quote of bucket) {
        const route = quote.route as RouteBasic<TPool>;
        if (routeUsesAggHook(route, chainId)) continue;
        const gasUse = quote.gasDetails?.gasUse;
        if (gasUse === undefined) continue;
        if (
          cheapestNoHookGasUse === undefined ||
          gasUse < cheapestNoHookGasUse
        ) {
          cheapestNoHookGasUse = gasUse;
          cheapestNoHookQuote = quote;
        }
      }
    }

    if (cheapestNoHookGasUse === undefined) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey(
          'QuoteBestSplitFinder.AggHookSoleCandidateGasComparison'
        ),
        1,
        {tags: [...baseTags, 'gasVerdict:no_nohook_anywhere']}
      );
      return;
    }
    if (aggHookGasUse === undefined) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey(
          'QuoteBestSplitFinder.AggHookSoleCandidateGasComparison'
        ),
        1,
        {tags: [...baseTags, 'gasVerdict:gas_info_missing']}
      );
      return;
    }

    const aggHookUsesMoreGas = aggHookGasUse > cheapestNoHookGasUse;

    const verdictTag = aggHookUsesMoreGas
      ? 'gasVerdict:agghook_more_gas'
      : 'gasVerdict:agghook_equal_or_less_gas';
    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.AggHookSoleCandidateGasComparison'),
      1,
      {tags: [...baseTags, verdictTag]}
    );

    if (!aggHookUsesMoreGas) return;
    instrumentation.aggHookAttribution.firedSoleCandidateGasWorse = true;
    if (instrumentation.soleCandidateGasComparisonLogBudget.remaining <= 0) {
      return;
    }
    instrumentation.soleCandidateGasComparisonLogBudget.remaining -= 1;

    // cheapestNoHookQuote is guaranteed defined here (we early-returned
    // above when cheapestNoHookGasUse was undefined and they're set
    // together inside the scan loop).
    const cheapestNoHookRoute = cheapestNoHookQuote!.route as RouteBasic<TPool>;
    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder agg-hook sole-candidate is gas-worse than best no-hook elsewhere',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        aggHookCount: aggHookQuotes.length,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
          gasUse: aggHookGasUse.toString(),
        },
        cheapestNoHookElsewhere: {
          routeHash: hashForLogging(cheapestNoHookRoute.toString()),
          percentage: cheapestNoHookRoute.percentage,
          amount: cheapestNoHookQuote!.amount.toString(),
          gasUse: cheapestNoHookGasUse.toString(),
        },
        gasUseDelta: (aggHookGasUse - cheapestNoHookGasUse).toString(),
      }
    );
  }

  /**
   * Investigation-only: companion to maybeLogPartitionDecision that catches
   * the case the raw-only gate can't see — when the partition fires because
   * the agg-hook winner ties or beats the displaced no-hook runner-up on
   * RAW amount, but uses materially MORE GAS (and therefore loses on
   * gas-adjusted ranking downstream of `findBestSplits`).
   *
   * Why compare gas use rather than gas-adjusted amount: `gasCostInQuoteToken`
   * is populated by `GasConverter.updateQuotesGasDetails` AFTER findBestSplits
   * returns, so it's undefined at the partition step. `gasDetails.gasUse`
   * (gas units) is populated by the per-protocol gas estimators when
   * `DeepQuoteStrategy.findBestQuoteCandidates` builds `quotesWithGas`, so
   * it's always available here. Both quotes pay the same gas price on the
   * same chain, so a direct gas-use comparison is a strong proxy for
   * gas-adjusted cost without needing the quote-token conversion.
   *
   * Pre-condition: caller has determined the partition actually fired
   * (`useBothPopulatedPartition === true`). If gas info is missing on
   * either side, emits the metric with a `gas_info_missing` tag and
   * skips the log.
   *
   * Emits:
   *   metric `QuoteBestSplitFinder.PartitionGasAdjustedDecision` tagged
   *     `gasAdjustedVerdict:{agghook_more_gas_used,agghook_equal_or_less_gas_used,gas_info_missing}`
   *     + the standard `testAggHooks`/`tradeType`/baseline tags. Fires on
   *     every partition firing where a no-hook runner-up exists. Metric
   *     name kept stable so prod dashboards / saved queries keep working;
   *     the verdict tag values are the meaningful change.
   *   log `'QuoteBestSplitFinder partition kept higher-gas agg-hook'` only
   *     when verdict is `agghook_more_gas_used`, capped per request via
   *     `partitionGasAdjustedLogBudget`.
   */
  private maybeLogPartitionGasAdjustedDecision(
    percentage: number,
    chainId: ChainId,
    noHookQuotes: QuoteBasic[],
    aggHookQuotes: QuoteBasic[],
    noHookBudget: number,
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    // No-hook runner-up at position noHookBudget is the candidate the
    // partition implicitly evicts. If it doesn't exist, partition wasn't
    // displacing anyone — nothing to compare gas use against.
    if (noHookQuotes.length <= noHookBudget) return;
    if (aggHookQuotes.length === 0) return;

    const aggHookWinner = aggHookQuotes[0];
    const noHookRunnerUp = noHookQuotes[noHookBudget];

    const baseTags = [
      ...instrumentation.metricTags,
      `testAggHooks:${instrumentation.testAggHooks}`,
      `tradeType:${instrumentation.tradeType}`,
    ];

    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    const noHookGasUse = noHookRunnerUp.gasDetails?.gasUse;
    if (aggHookGasUse === undefined || noHookGasUse === undefined) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.PartitionGasAdjustedDecision'),
        1,
        {tags: [...baseTags, 'gasAdjustedVerdict:gas_info_missing']}
      );
      return;
    }

    // Lower gas use is better for both trade directions — gas converts to
    // a quote-token cost via a shared chain gas price, so direct
    // comparison is direction-agnostic.
    const aggHookUsesMoreGas = aggHookGasUse > noHookGasUse;

    const verdictTag = aggHookUsesMoreGas
      ? 'gasAdjustedVerdict:agghook_more_gas_used'
      : 'gasAdjustedVerdict:agghook_equal_or_less_gas_used';
    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.PartitionGasAdjustedDecision'),
      1,
      {tags: [...baseTags, verdictTag]}
    );

    if (!aggHookUsesMoreGas) return;
    instrumentation.aggHookAttribution.firedPartitionKeptHigherGas = true;
    if (instrumentation.partitionGasAdjustedLogBudget.remaining <= 0) return;
    instrumentation.partitionGasAdjustedLogBudget.remaining -= 1;

    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder partition kept higher-gas agg-hook',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
          gasUse: aggHookGasUse.toString(),
        },
        noHookRunnerUp: {
          routeHash: hashForLogging(noHookRunnerUp.route.toString()),
          amount: noHookRunnerUp.amount.toString(),
          gasUse: noHookGasUse.toString(),
        },
        gasUseDelta: (aggHookGasUse - noHookGasUse).toString(),
      }
    );
  }

  /**
   * Anchor-analysis instrumentation. The K-budget gate compares the
   * agg-hook winner's gas to `noHookQuotes[0]` (the best no-hook by
   * raw amount). If a DIFFERENT no-hook in the bucket has materially
   * lower gas, the gate's anchor choice is sub-optimal — the gate may
   * admit an agg-hook whose gas is below the raw winner's but above
   * the bucket's actual minimum. When that happens, DFS's K=2 budget
   * at this percentage holds the agg-hook in place of the lowest-gas
   * no-hook, and the final split is gas-heavier than necessary.
   *
   * This method does NOT change any gate decision. It only emits
   * telemetry to size the population where anchor choice would
   * differ. Tag verdicts:
   *
   *   `anchorVerdict:winner_is_lowest_gas`
   *     The current anchor (`noHookQuotes[0]`) is also the lowest-gas
   *     no-hook in the bucket. Anchor choice doesn't matter here.
   *
   *   `anchorVerdict:lowest_gas_differs_anchor_admits`
   *     A different no-hook has lower gas than the raw winner.
   *     Comparing the agg-hook winner to the lowest-gas no-hook would
   *     hit the gas check (delta > tolerance) and reject — but the
   *     current anchor admitted because it compared against the
   *     gas-heavier raw winner.
   *
   *   `anchorVerdict:lowest_gas_differs_anchor_neutral`
   *     A different no-hook has lower gas than the raw winner, but
   *     the agg-hook winner's gas is still ≤ the lowest-gas no-hook's
   *     gas. Anchor swap wouldn't change the gate's verdict.
   *
   *   `anchorVerdict:gas_info_missing`
   *     gasDetails.gasUse absent on aggHookWinner or any no-hook.
   *
   * Emits a log on `lowest_gas_differs_anchor_admits` with full leg
   * details, capped per request via `partitionAnchorAnalysisLogBudget`.
   *
   * Caller pre-condition: `useBothPopulatedPartition === true` (the
   * partition is firing — only meaningful in that branch). Caller
   * guarantees `aggHookQuotes.length > 0` and `noHookQuotes.length > 0`.
   */
  private maybeLogPartitionAnchorAnalysis(
    percentage: number,
    chainId: ChainId,
    noHookQuotes: QuoteBasic[],
    aggHookQuotes: QuoteBasic[],
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    if (noHookQuotes.length === 0 || aggHookQuotes.length === 0) return;

    const aggHookWinner = aggHookQuotes[0];
    const noHookWinner = noHookQuotes[0];

    const baseTags = [
      ...instrumentation.metricTags,
      `testAggHooks:${instrumentation.testAggHooks}`,
      `tradeType:${instrumentation.tradeType}`,
    ];

    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    const noHookWinnerGasUse = noHookWinner.gasDetails?.gasUse;
    if (aggHookGasUse === undefined || noHookWinnerGasUse === undefined) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.PartitionAnchorAnalysis'),
        1,
        {tags: [...baseTags, 'anchorVerdict:gas_info_missing']}
      );
      return;
    }

    // Find the no-hook with minimum gasUse in the bucket.
    let lowestGasNoHook: QuoteBasic = noHookWinner;
    let lowestGasNoHookGasUse: bigint = noHookWinnerGasUse;
    for (let i = 1; i < noHookQuotes.length; i++) {
      const q = noHookQuotes[i];
      const g = q.gasDetails?.gasUse;
      if (g === undefined) continue;
      if (g < lowestGasNoHookGasUse) {
        lowestGasNoHook = q;
        lowestGasNoHookGasUse = g;
      }
    }

    // Anchor is optimal — no other no-hook has lower gas.
    if (lowestGasNoHook === noHookWinner) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.PartitionAnchorAnalysis'),
        1,
        {tags: [...baseTags, 'anchorVerdict:winner_is_lowest_gas']}
      );
      return;
    }

    // A different no-hook has lower gas. Would the gate's verdict
    // change if we anchored on it instead of the raw winner?
    //
    // The actual gate (`isAggHookCompetitive`) checks
    //   aggHookGasUse > noHookGasUse  AND
    //   (aggHookGasUse - noHookGasUse) > AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS
    // with `noHookGasUse` = `noHookQuotes[0].gas` (raw winner).
    //
    // Re-anchored against `lowestGasNoHook`, the gate would reject
    // when aggHookGasUse > lowestGasNoHookGasUse + tolerance. Use the
    // same tolerance as the live gate so the verdict reflects the
    // current configured strictness.
    const wouldRejectWithLowestAnchor =
      aggHookGasUse > lowestGasNoHookGasUse &&
      aggHookGasUse - lowestGasNoHookGasUse >
        this.AGG_HOOK_PARTITION_GAS_TOLERANCE_UNITS;

    const verdictTag = wouldRejectWithLowestAnchor
      ? 'anchorVerdict:lowest_gas_differs_anchor_admits'
      : 'anchorVerdict:lowest_gas_differs_anchor_neutral';
    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.PartitionAnchorAnalysis'),
      1,
      {tags: [...baseTags, verdictTag]}
    );

    if (!wouldRejectWithLowestAnchor) return;
    instrumentation.aggHookAttribution.firedAnchorSubOptimal = true;
    if (instrumentation.partitionAnchorAnalysisLogBudget.remaining <= 0) {
      return;
    }
    instrumentation.partitionAnchorAnalysisLogBudget.remaining -= 1;

    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder partition anchor sub-optimal — lowest-gas no-hook differs from raw winner',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        noHookCount: noHookQuotes.length,
        aggHookCount: aggHookQuotes.length,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
          gasUse: aggHookGasUse.toString(),
        },
        noHookWinnerByRaw: {
          routeHash: hashForLogging(noHookWinner.route.toString()),
          amount: noHookWinner.amount.toString(),
          gasUse: noHookWinnerGasUse.toString(),
        },
        noHookLowestGas: {
          routeHash: hashForLogging(lowestGasNoHook.route.toString()),
          amount: lowestGasNoHook.amount.toString(),
          gasUse: lowestGasNoHookGasUse.toString(),
        },
        gasUseDeltaVsRawWinner: (aggHookGasUse - noHookWinnerGasUse).toString(),
        gasUseDeltaVsLowestGas: (
          aggHookGasUse - lowestGasNoHookGasUse
        ).toString(),
      }
    );
  }

  /**
   * Investigation-only: catches the case where `isAggHookCompetitive` returns
   * true via its "no displacement" early-return — i.e.
   * `noHookQuotes.length <= noHookBudgetIfPartitioned` (typically exactly 1
   * no-hook quote at the percentage with k=2). The gate's gas check is
   * skipped in that branch, so an agg-hook winner with materially higher
   * gas use still gets a partition slot alongside the lone no-hook quote.
   * Once both classes sit in the per-percentage candidate set, the upstream
   * DFS scores combinations by RAW amount only, so the gas-heavy agg-hook
   * can win a 1–2 bps raw advantage and surface in the final split.
   *
   * Pre-existing `maybeLogPartitionDecision` and
   * `maybeLogPartitionGasAdjustedDecision` both short-circuit on the same
   * `noHookQuotes.length <= noHookBudget` condition (see their guards) so
   * this case is invisible in `PartitionDecision` /
   * `PartitionGasAdjustedDecision` telemetry. This method fires a dedicated
   * metric and log to make the leak visible without changing any decision
   * behavior.
   *
   * Pre-condition: caller has determined `useBothPopulatedPartition === true`
   * AND `noHookQuotes.length <= noHookBudgetIfPartitioned` (the gate's
   * early-return path). The comparison anchor is `noHookQuotes[0]` — the
   * best no-hook in the bucket — since the partition is admitting agg-hook
   * alongside it without any gas check.
   *
   * Emits:
   *   metric `QuoteBestSplitFinder.GateEarlyReturnLeak` tagged with
   *     `gasVerdict:{agghook_more_gas_used,agghook_equal_or_less_gas_used,gas_info_missing}`
   *     + standard tags. Fires on every early-return-path partition firing.
   *   log `'QuoteBestSplitFinder gate early-return admitted higher-gas agg-hook'`
   *     only when verdict is `agghook_more_gas_used`, capped per request via
   *     `gateEarlyReturnLeakLogBudget`.
   */
  private maybeLogGateEarlyReturnLeak(
    percentage: number,
    chainId: ChainId,
    noHookQuotes: QuoteBasic[],
    aggHookQuotes: QuoteBasic[],
    instrumentation: {
      ctx: UniContext;
      tradeType: TradeType;
      testAggHooks: boolean | undefined;
      partitionEvictLogBudget: {remaining: number};
      soleCandidateLogBudget: {remaining: number};
      partitionGasAdjustedLogBudget: {remaining: number};
      gateEarlyReturnLeakLogBudget: {remaining: number};
      soleCandidateGasComparisonLogBudget: {remaining: number};
      partitionAnchorAnalysisLogBudget: {remaining: number};
      aggHookAttribution: {
        firedPartitionKeptHigherGas: boolean;
        firedSoleCandidateAdmit: boolean;
        firedSoleCandidateGasWorse: boolean;
        firedChosenSplitGasWorse: boolean;
        firedAnchorSubOptimal: boolean;
      };
      metricTags: string[];
    }
  ): void {
    if (aggHookQuotes.length === 0 || noHookQuotes.length === 0) return;

    const aggHookWinner = aggHookQuotes[0];
    const noHookWinner = noHookQuotes[0];

    const baseTags = [
      ...instrumentation.metricTags,
      `testAggHooks:${instrumentation.testAggHooks}`,
      `tradeType:${instrumentation.tradeType}`,
    ];

    const aggHookGasUse = aggHookWinner.gasDetails?.gasUse;
    const noHookGasUse = noHookWinner.gasDetails?.gasUse;
    if (aggHookGasUse === undefined || noHookGasUse === undefined) {
      void instrumentation.ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.GateEarlyReturnLeak'),
        1,
        {tags: [...baseTags, 'gasVerdict:gas_info_missing']}
      );
      return;
    }

    const aggHookUsesMoreGas = aggHookGasUse > noHookGasUse;

    const verdictTag = aggHookUsesMoreGas
      ? 'gasVerdict:agghook_more_gas_used'
      : 'gasVerdict:agghook_equal_or_less_gas_used';
    void instrumentation.ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.GateEarlyReturnLeak'),
      1,
      {tags: [...baseTags, verdictTag]}
    );

    if (!aggHookUsesMoreGas) return;
    if (instrumentation.gateEarlyReturnLeakLogBudget.remaining <= 0) return;
    instrumentation.gateEarlyReturnLeakLogBudget.remaining -= 1;

    instrumentation.ctx.logger.info(
      'QuoteBestSplitFinder gate early-return admitted higher-gas agg-hook',
      {
        chainId,
        percentage,
        tradeType: instrumentation.tradeType,
        noHookCount: noHookQuotes.length,
        aggHookCount: aggHookQuotes.length,
        aggHookWinner: {
          routeHash: hashForLogging(aggHookWinner.route.toString()),
          amount: aggHookWinner.amount.toString(),
          gasUse: aggHookGasUse.toString(),
        },
        noHookWinner: {
          routeHash: hashForLogging(noHookWinner.route.toString()),
          amount: noHookWinner.amount.toString(),
          gasUse: noHookGasUse.toString(),
        },
        gasUseDelta: (aggHookGasUse - noHookGasUse).toString(),
      }
    );
  }

  // Gas-adjusted combination score — the selection ranking's single source
  // of truth, shared with the shadow-checkpoint instrumentation so the
  // shadow's quality-delta read can never disagree with what selection
  // would actually rank. ExactIn: amount - gas (higher better); ExactOut:
  // amount + gas (lower better); raw amount when any leg lacks gas details.
  private gasAdjustedCombinationScore(
    combination: RouteBasic<TPool>[],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    tradeType: TradeType
  ): bigint {
    let totalAmount = 0n;
    let totalGasCostInQuoteToken = 0n;
    let allGasPopulated = true;
    for (const route of combination) {
      const quote = quoteMap.get(route);
      if (!quote) continue;
      totalAmount += quote.amount;
      const gasCostInQuoteToken = quote.gasDetails?.gasCostInQuoteToken;
      if (gasCostInQuoteToken === undefined) {
        allGasPopulated = false;
      } else {
        totalGasCostInQuoteToken += gasCostInQuoteToken;
      }
    }
    return allGasPopulated
      ? tradeType === TradeType.ExactIn
        ? totalAmount - totalGasCostInQuoteToken
        : totalAmount + totalGasCostInQuoteToken
      : totalAmount;
  }

  // Direction-aware best combination of `result` under the selection
  // scoring. Deliberately NOT result[0]: filterAndSortResults' truncation
  // branch returns [fullRoutes (unscored, insertion order), ...splits], so
  // on exactly the large searches the shadow checkpoint targets, result[0]
  // is a pinned first-inserted full route, not the winner (see the
  // FilterAndSortFullRouteBias note below). O(result.length), bounded by
  // maxSplitRoutes.
  private bestScoredCombination(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    tradeType: TradeType,
    getKey: (combination: RouteBasic<TPool>[]) => string
  ): {key: string; score: bigint} | undefined {
    let best: {key: string; score: bigint} | undefined;
    for (const combination of result) {
      const score = this.gasAdjustedCombinationScore(
        combination,
        quoteMap,
        tradeType
      );
      const better =
        best === undefined ||
        (tradeType === TradeType.ExactOut
          ? score < best.score
          : score > best.score);
      if (better) {
        best = {key: getKey(combination), score};
      }
    }
    return best;
  }

  /**
   * Scores and sorts route combinations by gas-adjusted total quote
   * amount when `gasCostInQuoteToken` is populated on each leg's
   * gasDetails, otherwise falls back to raw total amount.
   *
   * Direction-aware:
   *   EXACT_IN  → score = sum(amount) - sum(gasCostInQuoteToken)
   *               (user receives output, so gas reduces the effective
   *               output amount)
   *   EXACT_OUT → score = sum(amount) + sum(gasCostInQuoteToken)
   *               (user pays input, so gas increases the effective
   *               input amount)
   *
   * Fallback behavior preserves backward compat for unit tests that
   * construct `QuoteBasic` without `gasDetails` populated: if ANY
   * route in the combination lacks `gasCostInQuoteToken`, that
   * combination is scored on raw amount alone. Mixing populated and
   * unpopulated quotes within a single combination would produce a
   * skewed comparison.
   *
   * Why gas-adjusted at this layer (rather than only post-split in
   * the selector): `filterAndSortResults` truncates to
   * `maxSplitRoutes` (default 5) using this score function, so a
   * gas-good combination with marginally worse raw amount can be
   * dropped before reaching the selector. PR #8285 prod telemetry
   * confirmed this is the dominant residual loss mechanism after
   * PR #8272.
   *
   * @param combinations Array of route combinations to score and sort
   * @param quoteMap Pre-computed map of routes to quotes for O(1) lookup
   * @param tradeType The trade type to determine sorting direction
   * @returns Sorted array of route combinations
   *   (descending for ExactIn, ascending for ExactOut)
   */
  private scoreAndSortCombinations(
    combinations: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    tradeType: TradeType
  ): RouteBasic<TPool>[][] {
    const scoredCombinations = combinations.map(combination => ({
      combination,
      score: this.gasAdjustedCombinationScore(combination, quoteMap, tradeType),
    }));

    // Sort by score - descending for EXACT_IN, ascending for EXACT_OUT
    scoredCombinations.sort((a, b) => {
      const comparison = b.score > a.score ? 1 : b.score < a.score ? -1 : 0;
      return tradeType === TradeType.ExactOut ? -comparison : comparison;
    });

    return scoredCombinations.map(item => item.combination);
  }

  /**
   * Filters and sorts results to keep only the best ones based on maxSplitRoutes limit
   * Prioritizes 100% routes over split routes and applies trade-type-specific sorting
   * @param results Array of route combinations to filter and sort
   * @param maxSplitRoutes Maximum number of split routes to return
   * @param quoteMap Pre-computed map of routes to quotes for O(1) lookup
   * @param tradeType The trade type to determine sorting direction
   * @returns Filtered and sorted array of route combinations
   */
  private filterAndSortResults(
    results: RouteBasic<TPool>[][],
    maxSplitRoutes: number,
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    tradeType: TradeType
  ): RouteBasic<TPool>[][] {
    // If maxSplitRoutes is 0, return empty array
    if (maxSplitRoutes <= 0) {
      return [];
    }

    if (results.length <= maxSplitRoutes) {
      // Still need to sort even when we don't need to filter
      return this.scoreAndSortCombinations(results, quoteMap, tradeType);
    }

    // Keep all 100% routes
    const fullRoutes = results.filter(
      combination =>
        combination.length === 1 && combination[0].percentage === 100
    );

    // For split routes, score them based on the quote amounts
    const splitRoutes = results.filter(
      combination =>
        !(combination.length === 1 && combination[0].percentage === 100)
    );

    const sortedSplitRoutes = this.scoreAndSortCombinations(
      splitRoutes,
      quoteMap,
      tradeType
    );

    // If we have more 100% routes than maxSplitRoutes, only keep the first maxSplitRoutes
    if (fullRoutes.length >= maxSplitRoutes) {
      return fullRoutes.slice(0, maxSplitRoutes);
    }

    // Combine full routes with top scoring split routes
    const remainingSlots = maxSplitRoutes - fullRoutes.length;
    const topSplitRoutes = sortedSplitRoutes.slice(
      0,
      Math.max(0, remainingSlots)
    );

    return [...fullRoutes, ...topSplitRoutes];
  }

  /**
   * Mid-level compaction for bounded result growth: keeps ALL 100% routes
   * (in insertion order) plus the top maxSplitRoutes splits by gas-adjusted
   * score. Deliberately a SUPERSET of what `filterAndSortResults` would keep:
   * full routes are never dropped here (their count is bounded by the level-1
   * quote set) and splits keep a full maxSplitRoutes quota regardless of how
   * many full routes exist, so every combination that could appear in the
   * level-end truncation survives the fold. Dropped splits stay in the
   * `combinations` dedupe set and are never re-added — same as combinations
   * dropped by the level-end truncation today.
   */
  private compactResult(
    results: RouteBasic<TPool>[][],
    maxSplitRoutes: number,
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    tradeType: TradeType
  ): RouteBasic<TPool>[][] {
    const fullRoutes: RouteBasic<TPool>[][] = [];
    const splitRoutes: RouteBasic<TPool>[][] = [];
    for (const combination of results) {
      if (combination.length === 1 && combination[0].percentage === 100) {
        fullRoutes.push(combination);
      } else {
        splitRoutes.push(combination);
      }
    }
    const topSplitRoutes = this.scoreAndSortCombinations(
      splitRoutes,
      quoteMap,
      tradeType
    ).slice(0, maxSplitRoutes);
    return [...fullRoutes, ...topSplitRoutes];
  }

  public async findBestSplits(
    chainId: ChainId,
    percentageToSortedQuotes: Map<number, QuoteBasic[]>,
    percentageStep: number,
    maxSplits: number,
    maxSplitRoutes: number,
    timeoutMs: number,
    tradeType: TradeType,
    metricTags: string[],
    ctx: UniContext,
    testAggHooks?: boolean
  ): Promise<RouteBasic<TPool>[][]> {
    if (percentageStep < 5 || percentageStep > 100) {
      throw new Error('Percentage step must be between 5 and 100');
    }
    if (100 % percentageStep !== 0) {
      throw new Error('Percentage step must divide 100 exactly');
    }

    const combinations = new Set<string>();
    let result: RouteBasic<TPool>[][] = [];
    // Tracks `result` as it stood at the most-recent
    // `filterAndSortResults` invocation, before truncation. Used by
    // `emitFilterAndSortFullRouteBias` so the metric can see splits
    // that the 100%-first bias dropped — otherwise the metric would
    // emit `verdict:no_split` in exactly the case it's meant to size.
    let lastUnfilteredResult: RouteBasic<TPool>[][] = [];
    let currentLevelBestAmount = 0n;
    let previousLevelBestAmount = 0n;
    // (A) cumulative best-combination tracking — which combination owns
    // currentLevelBestAmount, and at which level it was first added. Lets us
    // distinguish "search converged" from "ran out of time at L4" by comparing
    // bestFoundAtLevel against the final level reached.
    let bestCombinationKey: string | null = null;
    let bestFoundAtLevel = 0;
    let currentSearchLevel = 1;
    // Shadow-budget checkpoint winner (see SHADOW_CHECKPOINT_MS): the
    // gas-adjusted winner as of the first level boundary at/after the
    // checkpoint — what a smaller split budget would have returned.
    let shadowCheckpointBest: {key: string; score: bigint} | undefined;
    // Levels that COMPLETED after the snapshot. 0 means the snapshot
    // boundary was also the search's last boundary — the comparison window
    // is empty and same_winner is true by construction; tagged so the
    // budget analysis can separate those from genuine "extra budget bought
    // nothing" observations.
    let shadowLevelsAfterCheckpoint = 0;
    // (B) discovery-level map — first level at which each unique combination
    // key was added. Used to log the discovery level of the top results when
    // findBestSplits returns.
    const combinationFirstSeenLevel = new Map<string, number>();
    const startTime = this.now();
    const chainLatencyTags = [`chain:${ChainId[chainId]}`];
    const levelLatenciesMs = new Map<number, number>();
    const filterSortLatenciesMs = new Map<number, number>();
    const safeEmitLatencyDist = (
      title: string,
      value: number,
      tags: string[]
    ) => {
      try {
        void Promise.resolve(
          ctx.metrics.dist(buildMetricKey(`${title}.Latency.dist`), value, {
            tags,
          })
        ).catch(() => {});
      } catch {
        // Instrumentation must not affect split search.
      }
    };
    const recordLevelLatency = (level: number, levelStartTime: number) => {
      if (!levelLatenciesMs.has(level)) {
        levelLatenciesMs.set(level, this.now() - levelStartTime);
      }
    };
    const emitFindBestSplitsLatencyMetrics = (elapsedMs: number) => {
      safeEmitLatencyDist(
        'FindBestSplits.Overrun',
        Math.max(0, elapsedMs - timeoutMs),
        chainLatencyTags
      );
      for (const [level, latencyMs] of levelLatenciesMs) {
        const tags = [...chainLatencyTags, `level:${level}`];
        safeEmitLatencyDist('FindBestSplits.Level', latencyMs, tags);
      }
      for (const [level, latencyMs] of filterSortLatenciesMs) {
        const tags = [...chainLatencyTags, `level:${level}`];
        safeEmitLatencyDist('FindBestSplits.FilterSort', latencyMs, tags);
      }
    };
    let timedOut = false;
    // Whether any per-level filterAndSortResults ran (levels can all be
    // skipped as infeasible, leaving `result` unsorted).
    let resultSorted = false;
    let earlyExitReason:
      | 'timeout'
      | 'no_new_routes'
      | 'low_improvement'
      | null = null;
    const bestUnusedQuoteStats = {
      calls: 0,
      totalQuotes: 0,
      validQuotes: 0,
      returnedQuotes: 0,
      droppedByConflict: 0,
      droppedByLimit: 0,
      // PR-residual instrumentation: how many percentage buckets in
      // this request had the K-budget partition gate actually admit
      // agg-hook into the K-slot pool. Counted at most ONCE per
      // (percentage, partition-admit) pair via the `seenAdmitKeys`
      // dedupe Set, because `getBestUnusedQuotes` is called from
      // every recursive DFS branch and would otherwise inflate this
      // counter by the number of partial-route visits.
      partitionAdmittedAggHookCount: 0,
      // Dedupe set keyed by `percentage` for partition-admit
      // counting. The K-budget gate's decision at a given percentage
      // is a function of the percentage's quote distribution AND
      // `usedRoutes` (conflict filtering). For per-request shape
      // attribution we count the FIRST observed admit per percentage
      // — invocation-weighted counts would over-state by DFS depth.
      seenAdmitKeys: new Set<number>(),
      // Accumulated displaced no-hook quotes across the request,
      // deduplicated by `${percentage}:${route key}`. The wrapper
      // appends a route only the first time `getBestUnusedQuotesStats`
      // reports it as displaced; subsequent recursive visits of the
      // same percentage that re-displace the same route are skipped.
      // Per-route uniqueness matches the "permanent exclusion"
      // semantics of `KBudgetEvictionPermanentExclusion`.
      displacedNoHookQuotes: [] as QuoteBasic[],
      // Dedupe set keyed by `${percentage}:${route key}` for
      // displaced-quote accumulation.
      seenDisplacedKeys: new Set<string>(),
      // Histogram of bucket shapes for this request, counted at most
      // ONCE per percentage. Bucket shape at a given percentage can
      // vary with `usedRoutes` (because of conflict filtering), so
      // the first observed shape is used as the canonical per-
      // percentage shape — invocation-weighted counts would over-
      // state by DFS depth.
      bucketShapeCounts: {
        both_populated_partition_admitted: 0,
        both_populated_partition_rejected: 0,
        no_hook_only: 0,
        agg_hook_only_admitted: 0,
        agg_hook_only_rejected: 0,
        empty: 0,
      },
      // Dedupe set keyed by `percentage` for bucket-shape counting.
      seenBucketKeys: new Set<number>(),
      // Per-(percentage, protocol) WORST-CASE verdict for the projected
      // gas-adj gate's what-if check. DFS can revisit a percentage with
      // different `usedRoutes` and produce a different verdict for the
      // same bucket (e.g. `admit_both` early, then `admit_raw_only`
      // after a conflict shifts the agg-hook winner). First-visit
      // dedupe would let a benign early verdict suppress a later loss
      // signal — exactly the population the metric must size. Per
      // Codex adversarial-review finding #1, retain the worst-case
      // verdict per key and emit it as the canonical bucket value.
      //
      // Severity (most-projection-impact first): `admit_raw_only` →
      // `admit_both` → `reject_raw_amount` → `reject_gas_use` →
      // `no_data`. `admit_raw_only` always wins because it represents
      // the population the flip would change; among the others we
      // prefer "more information about the projection" over "less".
      projectedGateWorstVerdict: new Map<
        string,
        | 'admit_both'
        | 'admit_raw_only'
        | 'reject_raw_amount'
        | 'reject_gas_use'
        | 'no_data'
      >(),
      // Per-(percentage, admittedAggHookRouteKey) event tuple capturing
      // the partition-admit + displacement context, used by
      // `emitKBudgetEvictionImpact` to compute a per-bucket
      // counterfactual: would the best displaced no-hook have beat
      // both the admitted agg-hook AND the slot-0 no-hook on gas-
      // adjusted terms? Multi-visit DFS at the same percentage with
      // different `usedRoutes` may admit a different agg-hook winner
      // each time — keying on both percentage and the admitted
      // agg-hook's route key captures each distinct admission.
      // First-write-wins per composite key because subsequent visits
      // with the same admitted-agg-hook at the same percentage
      // produce the same truncation slate by construction.
      displacementEvents: new Map<
        string,
        {
          percentage: number;
          admittedAggHookQuote: QuoteBasic;
          slotZeroNoHookQuote: QuoteBasic;
          displacedNoHookQuotes: QuoteBasic[];
        }
      >(),
    };
    // Per-request caps on instrumentation logs (cf. maybeLogPartitionDecision,
    // maybeLogAggHookSoleCandidate, maybeLogPartitionGasAdjustedDecision,
    // maybeLogGateEarlyReturnLeak, maybeLogAggHookSoleCandidateGasComparison).
    // Metrics fire unconditionally.
    const partitionEvictLogBudget = {remaining: 5};
    const soleCandidateLogBudget = {remaining: 5};
    const partitionGasAdjustedLogBudget = {remaining: 5};
    const gateEarlyReturnLeakLogBudget = {remaining: 5};
    const soleCandidateGasComparisonLogBudget = {remaining: 5};
    const partitionAnchorAnalysisLogBudget = {remaining: 5};
    // Catch-all attribution flags. Each existing harmful-log emission
    // site flips its corresponding flag when it fires. The end-of-call
    // `emitAggHookWinnerAttribution` reads them so the residual
    // (winner=agg-hook AND every flag=false) becomes a single DD query.
    const aggHookAttribution = {
      firedPartitionKeptHigherGas: false,
      firedSoleCandidateAdmit: false,
      firedSoleCandidateGasWorse: false,
      firedChosenSplitGasWorse: false,
      firedAnchorSubOptimal: false,
    };

    // Pre-compute quote lookup map for O(1) access throughout the function
    const quoteMap = new Map<RouteBasic<TPool>, QuoteBasic>();
    for (const quotes of percentageToSortedQuotes.values()) {
      for (const quote of quotes) {
        quoteMap.set(quote.route as RouteBasic<TPool>, quote);
      }
    }

    // Helper to convert a combination to a unique string key
    const getCombinationKey = (combination: RouteBasic<TPool>[]) => {
      return combination
        .map(
          route =>
            `${route.path.map(p => p.address.toString()).join(',')}-${route.percentage}`
        )
        .sort()
        .join('|');
    };

    // Bounded-growth compaction bookkeeping. The cap bounds the size of every
    // synchronous chunk downstream of `result` (per-level sort, snapshot
    // copy); the counter is emitted once at end-of-call (awaiting a metric
    // inside the DFS hot path would be both slow and unsafe). Full routes are
    // only ever added by the level-1 loop and are never dropped by compaction,
    // so the split count (`result.length - fullRouteCount`) is what compaction
    // can actually shrink — gating on it makes the bound self-enforcing
    // (effective cap = fulls-in-result + resultCap) instead of relying on the
    // external invariant that 100% quotes stay far below the cap, and keeps
    // compaction from thrashing when there is nothing to drop. The count is
    // recomputed after each level-end truncation (whose `fullRoutes.length
    // >= maxSplitRoutes` branch can drop fulls from `result`) so it always
    // reflects fulls actually IN `result`, keeping the gate exact.
    const resultCap = maxSplitRoutes * this.RESULT_COMPACTION_CAP_MULTIPLIER;
    const isFullRouteCombination = (combination: RouteBasic<TPool>[]) =>
      combination.length === 1 && combination[0].percentage === 100;
    let fullRouteCount = 0;
    let compactionCount = 0;

    // Helper to add a combination if it's unique and track best amount
    const addCombination = (routes: RouteBasic<TPool>[]) => {
      const key = getCombinationKey(routes);
      if (!combinations.has(key)) {
        combinations.add(key);
        combinationFirstSeenLevel.set(key, currentSearchLevel);
        result.push([...routes]);
        if (isFullRouteCombination(routes)) {
          fullRouteCount++;
        }
        if (
          this.SPLIT_FINDER_BOUNDED_GROWTH_ENABLED &&
          resultCap > 0 &&
          result.length - fullRouteCount > resultCap
        ) {
          result = this.compactResult(
            result,
            maxSplitRoutes,
            quoteMap,
            tradeType
          );
          compactionCount++;
        }

        // Calculate total amount for this combination using pre-computed map
        const quotes = routes.map(route => quoteMap.get(route));
        const totalAmount = quotes.reduce(
          (sum, q) => (q ? sum + q.amount : sum),
          0n
        );

        // Update best amount if this combination is better — direction-aware:
        // EXACT_OUT amounts are required inputs, so lower is better.
        const isBetter =
          bestCombinationKey === null
            ? totalAmount > 0n
            : tradeType === TradeType.ExactOut
              ? totalAmount < currentLevelBestAmount
              : totalAmount > currentLevelBestAmount;
        if (isBetter) {
          currentLevelBestAmount = totalAmount;
          bestCombinationKey = key;
          bestFoundAtLevel = currentSearchLevel;
        }
      }
    };
    const getBestUnusedQuotes = (
      percentage: number,
      currentRoutes: RouteBasic<TPool>[]
    ): QuoteBasic[] => {
      const stats = this.getBestUnusedQuotesStats(
        percentage,
        percentageToSortedQuotes,
        currentRoutes,
        chainId,
        tradeType,
        {
          ctx,
          tradeType,
          testAggHooks,
          partitionEvictLogBudget,
          soleCandidateLogBudget,
          partitionGasAdjustedLogBudget,
          gateEarlyReturnLeakLogBudget,
          soleCandidateGasComparisonLogBudget,
          partitionAnchorAnalysisLogBudget,
          aggHookAttribution,
          metricTags,
        }
      );
      bestUnusedQuoteStats.calls++;
      bestUnusedQuoteStats.totalQuotes += stats.totalCount;
      bestUnusedQuoteStats.validQuotes += stats.validCount;
      bestUnusedQuoteStats.returnedQuotes += stats.returnedCount;
      bestUnusedQuoteStats.droppedByConflict +=
        stats.totalCount - stats.validCount;
      bestUnusedQuoteStats.droppedByLimit +=
        stats.validCount - stats.returnedCount;
      // Dedupe per-request attribution signals by percentage / route
      // identity so we don't over-count for DFS revisits. The
      // semantics we want are "for this REQUEST, was percentage X
      // admitted at least once?", "for this REQUEST, was route Y
      // ever displaced?", and "what shape was percentage X observed
      // as?" — all at most-once-per-percentage / once-per-route.
      if (
        stats.partitionAdmittedAggHook &&
        !bestUnusedQuoteStats.seenAdmitKeys.has(percentage)
      ) {
        bestUnusedQuoteStats.seenAdmitKeys.add(percentage);
        bestUnusedQuoteStats.partitionAdmittedAggHookCount++;
      }
      for (const displaced of stats.displacedNoHookQuotes) {
        const route = displaced.route as RouteBasic<TPool>;
        const key = `${percentage}:${route.path
          .map(p => p.address.toString().toLowerCase())
          .join(',')}`;
        if (bestUnusedQuoteStats.seenDisplacedKeys.has(key)) continue;
        bestUnusedQuoteStats.seenDisplacedKeys.add(key);
        bestUnusedQuoteStats.displacedNoHookQuotes.push(displaced);
      }
      // Capture the per-bucket displacement-event tuple for the
      // gas-adjusted counterfactual emitter (`emitKBudgetEvictionImpact`).
      // Only fires when the partition gate admitted AND at least one
      // no-hook was in the strict counterfactual replacement slice
      // (`partitionEvictedNoHookQuotes` — Codex review finding #3).
      //
      // Codex review finding #1: a coarse key of
      // `${percentage}:${admittedAggHookRouteKey}` lets the
      // first-write of an early benign DFS visit suppress a later
      // harmful visit at the same percentage that admitted the same
      // agg-hook but had a different slot-zero or different
      // displaced slate (conflict-filter shifts under
      // `usedRoutes`). Include the slot-zero route key AND the
      // partition-evicted route keys in the event identity so each
      // unique slate gets its own event and the emitter's
      // worst-case aggregation across events surfaces the harmful
      // slate when it exists.
      if (
        stats.partitionEvictedNoHookQuotes.length > 0 &&
        stats.admittedAggHookQuote !== undefined &&
        stats.slotZeroNoHookQuote !== undefined
      ) {
        const routeKey = (route: RouteBasic<TPool>): string =>
          `${route.path
            .map(p => p.address.toString().toLowerCase())
            .join(',')}-${route.percentage}`;
        const admittedRouteKey = routeKey(
          stats.admittedAggHookQuote.route as RouteBasic<TPool>
        );
        const slotZeroRouteKey = routeKey(
          stats.slotZeroNoHookQuote.route as RouteBasic<TPool>
        );
        // Sort displaced route keys so different DFS visits that
        // observe the same set in a different order collapse to one
        // event (and only DIFFERENT sets get distinct events).
        const displacedKeys = stats.partitionEvictedNoHookQuotes
          .map(q => routeKey(q.route as RouteBasic<TPool>))
          .sort();
        const eventKey = `${percentage}:${admittedRouteKey}:${slotZeroRouteKey}:${displacedKeys.join('|')}`;
        if (!bestUnusedQuoteStats.displacementEvents.has(eventKey)) {
          bestUnusedQuoteStats.displacementEvents.set(eventKey, {
            percentage,
            admittedAggHookQuote: stats.admittedAggHookQuote,
            slotZeroNoHookQuote: stats.slotZeroNoHookQuote,
            displacedNoHookQuotes: stats.partitionEvictedNoHookQuotes,
          });
        }
      }
      if (!bestUnusedQuoteStats.seenBucketKeys.has(percentage)) {
        bestUnusedQuoteStats.seenBucketKeys.add(percentage);
        bestUnusedQuoteStats.bucketShapeCounts[stats.bucketShape]++;
      }
      if (stats.projectedGateVerdict !== undefined) {
        const protocol = stats.projectedGateProtocol ?? 'unknown';
        const dedupeKey = `${percentage}:${protocol}`;
        // Worst-case verdict aggregation per Codex adversarial-review
        // finding #1. If the current visit's verdict is more severe
        // than the stored verdict, replace it.
        const existing =
          bestUnusedQuoteStats.projectedGateWorstVerdict.get(dedupeKey);
        if (
          existing === undefined ||
          this.projectedGateVerdictSeverity(stats.projectedGateVerdict) >
            this.projectedGateVerdictSeverity(existing)
        ) {
          bestUnusedQuoteStats.projectedGateWorstVerdict.set(
            dedupeKey,
            stats.projectedGateVerdict
          );
        }
      }
      return stats.quotes;
    };

    // First, add all 100% routes from the best quotes
    const levelOneStartTime = this.now();
    const fullQuotes = percentageToSortedQuotes.get(100) || [];
    // Try all 100% routes since they're the most efficient
    for (let i = 0; i < fullQuotes.length; i++) {
      addCombination([fullQuotes[i].route as RouteBasic<TPool>]);
    }

    // If we only want single routes, return early
    if (maxSplits === 1) {
      recordLevelLatency(1, levelOneStartTime);
      emitFindBestSplitsLatencyMetrics(this.now() - startTime);
      return result;
    }

    // Set previous level best amount after processing level 1
    previousLevelBestAmount = currentLevelBestAmount;
    recordLevelLatency(1, levelOneStartTime);

    ctx.logger.debug(
      `QuoteBestSplitFinder: after level 1 we got ${result.length} route combinations`
    );
    ctx.logger.debug('QuoteBestSplitFinder level snapshot', {
      splitLevel: 1,
      bestAmount: currentLevelBestAmount.toString(),
      bestCombinationKey,
      bestFoundAtLevel,
      combinationsFound: result.length,
      elapsedMs: this.now() - startTime,
    });

    // Largest percentage bucket that actually has quotes and can appear as a
    // split leg (legs are never 100%). Bounds which split levels are feasible:
    // level L can only cover 100% when L * maxSplitEligiblePct >= 100. For
    // huge trades the large-share buckets are empty (those quotes revert
    // on-chain), so shallow levels are provably dead and only deep splits of
    // small legs can complete.
    let maxSplitEligiblePct = 0;
    for (const [pct, pctQuotes] of percentageToSortedQuotes) {
      if (pct < 100 && pctQuotes.length > 0 && pct > maxSplitEligiblePct) {
        maxSplitEligiblePct = pct;
      }
    }

    const eventLoopSlicer = new EventLoopSlicer(this.splitSearchYieldSliceMs);

    // Helper function to generate combinations level by level
    const generateCombinationsForLevel = async (
      splitLevel: number,
      remainingPercentage: number,
      currentRoutes: RouteBasic<TPool>[]
    ) => {
      // Check for timeout
      if (this.now() - startTime > timeoutMs) {
        timedOut = true;
        earlyExitReason = 'timeout';
        return;
      }
      await eventLoopSlicer.yieldIfSliceElapsed();

      // If we've reached our target split level and used exactly 100%, add the combination
      if (splitLevel === 0 && remainingPercentage === 0) {
        addCombination(currentRoutes);
        return;
      }

      // If we can't complete this combination, return
      if (splitLevel === 0 || remainingPercentage === 0) {
        return;
      }

      // The legs left can't cover the remaining percentage — dead branch.
      if (splitLevel * maxSplitEligiblePct < remainingPercentage) {
        return;
      }

      // If this is the last split (splitLevel = 1), use the remaining percentage directly
      if (splitLevel === 1) {
        // Only proceed if remaining percentage is valid
        if (
          remainingPercentage >= percentageStep &&
          remainingPercentage <= 100 - percentageStep
        ) {
          const availableQuotes = getBestUnusedQuotes(
            remainingPercentage,
            currentRoutes
          );

          // Try each available quote
          for (const quote of availableQuotes) {
            const route = quote.route as RouteBasic<TPool>;
            currentRoutes.push(route);
            await generateCombinationsForLevel(0, 0, currentRoutes);
            currentRoutes.pop();

            if (timedOut) break;
          }
        }
        return;
      }

      // For non-final splits, iterate through possible percentages
      const maxPercent = Math.min(remainingPercentage, 100 - percentageStep);
      for (
        let percent = percentageStep;
        percent <= maxPercent && !timedOut;
        percent += percentageStep
      ) {
        // Check for timeout in the percentage loop
        if (this.now() - startTime > timeoutMs) {
          timedOut = true;
          earlyExitReason = 'timeout';
          return;
        }

        // Get best available quotes for this percentage
        const availableQuotes = getBestUnusedQuotes(percent, currentRoutes);

        // Try each available quote
        for (const quote of availableQuotes) {
          // Check for timeout in the inner loop
          if (this.now() - startTime > timeoutMs) {
            timedOut = true;
            earlyExitReason = 'timeout';
            return;
          }

          const route = quote.route as RouteBasic<TPool>;
          currentRoutes.push(route);
          await generateCombinationsForLevel(
            splitLevel - 1,
            remainingPercentage - percent,
            currentRoutes
          );
          currentRoutes.pop();

          if (timedOut) break;
        }
      }
    };

    // Generate combinations level by level, from 2 splits up to maxSplits
    for (let level = 2; level <= maxSplits && !timedOut; level++) {
      // Skip levels that provably can't sum to 100% before spending any DFS
      // budget or touching the per-level bookkeeping — a skipped level must
      // not trip the no_new_routes / low_improvement exits below.
      if (level * maxSplitEligiblePct < 100) {
        ctx.logger.debug(
          `QuoteBestSplitFinder: skipping infeasible level ${level} (maxSplitEligiblePct=${maxSplitEligiblePct})`
        );
        await ctx.metrics.count(
          buildMetricKey('QuoteBestSplitFinder.Level.SkippedInfeasible'),
          1,
          {
            tags: [...metricTags, `level:${level}`],
          }
        );
        continue;
      }
      const levelStartTime = this.now();
      currentSearchLevel = level;
      await ctx.metrics.count(
        buildMetricKey(`QuoteBestSplitFinder.Level.Invocations.${level}`),
        1,
        {
          tags: metricTags,
        }
      );

      // New-combination accounting via the dedupe set, NOT `result.length`
      // deltas: the set only grows, so its delta equals the number of adds
      // this level whether or not bounded-growth compaction shrank `result`
      // mid-level. (With compaction off the two are identical — every add
      // pushes exactly one entry and the level-end truncation hasn't run yet.)
      const previousCombinationCount = combinations.size;
      // Reset current level best amount before processing new level
      currentLevelBestAmount = previousLevelBestAmount;
      // Snapshot the timeout flag to detect mid-level truncation. If
      // generateCombinationsForLevel sets `timedOut`, this level's results are
      // partial — we must not infer convergence from the partial improvement.
      const wasTimedOutBeforeLevel = timedOut;
      await generateCombinationsForLevel(level, 100, []);
      const wasTruncatedThisLevel = !wasTimedOutBeforeLevel && timedOut;

      const combinationsAddedThisLevel =
        combinations.size - previousCombinationCount;

      await ctx.metrics.count(
        buildMetricKey(`QuoteBestSplitFinder.Level.Results.${level}`),
        combinationsAddedThisLevel,
        {
          tags: metricTags,
        }
      );

      ctx.logger.debug(
        `QuoteBestSplitFinder: after level ${level} we got ${result.length} route combinations`
      );
      ctx.logger.debug('QuoteBestSplitFinder level snapshot', {
        splitLevel: level,
        bestAmount: currentLevelBestAmount.toString(),
        bestCombinationKey,
        bestFoundAtLevel,
        // Pre-filter `result` length, as before (compaction can make this
        // smaller than the cumulative unique count under the flag).
        combinationsFound: result.length,
        cumulativeUniqueCombinations: combinations.size,
        newCombinationsThisLevel: combinationsAddedThisLevel,
        elapsedMs: this.now() - startTime,
        timedOut,
      });

      // Snapshot the pre-truncation candidate set so the
      // `FilterAndSortFullRouteBias` emitter at end of `findBestSplits`
      // can compare the best 100% route against the best split EVEN
      // WHEN the bias drops every split (the `fullRoutes.length >=
      // maxSplitRoutes` branch returns only 100% routes). Without this
      // snapshot, the metric would emit `verdict:no_split` in exactly
      // the case it's meant to size, undercounting the bug shape.
      lastUnfilteredResult = result.slice();
      // Filter and sort results after each level to keep array size manageable
      const filterSortStartTime = this.now();
      result = this.filterAndSortResults(
        result,
        maxSplitRoutes,
        quoteMap,
        tradeType
      );
      filterSortLatenciesMs.set(level, this.now() - filterSortStartTime);
      resultSorted = true;
      // Shadow-budget snapshot at the level boundary. Boundary granularity
      // — not exact elapsed — keeps this off the hot DFS path; for the
      // budget question ("what would a ~checkpoint-sized budget have
      // returned") a boundary-late snapshot only UNDERSTATES the quality
      // delta, never overstates it. Uses the direction-aware max-score
      // scan, NOT result[0]: the truncation branch pins an unscored full
      // route at index 0 (see bestScoredCombination).
      if (this.SHADOW_CHECKPOINT_MS > 0 && shadowCheckpointBest !== undefined) {
        // A level completed after the snapshot: the comparison window is
        // non-empty (see the levelsAfterCheckpoint emission tag).
        shadowLevelsAfterCheckpoint++;
      }
      if (
        this.SHADOW_CHECKPOINT_MS > 0 &&
        shadowCheckpointBest === undefined &&
        result.length > 0 &&
        this.now() - startTime >= this.SHADOW_CHECKPOINT_MS
      ) {
        shadowCheckpointBest = this.bestScoredCombination(
          result,
          quoteMap,
          tradeType,
          getCombinationKey
        );
      }
      // The truncation's `fullRoutes.length >= maxSplitRoutes` branch can
      // drop fulls from `result`; recompute so the compaction gate keeps
      // counting only fulls actually in `result` (O(maxSplitRoutes) scan).
      fullRouteCount = result.filter(isFullRouteCombination).length;

      // Exit early if no new routes were added (check before filtering) —
      // but never with an empty result: for huge trades the shallow buckets
      // are all empty and the first complete combinations only appear at
      // deeper levels, so an empty level here proves nothing about them.
      // Nor for a level the timeout cut short: zero adds there means the
      // budget ran out before the DFS reached a leaf, not that the level is
      // exhausted, so earlyExitReason must stay 'timeout' (the loop's
      // `!timedOut` guard ends the search anyway).
      if (
        combinationsAddedThisLevel === 0 &&
        result.length > 0 &&
        !wasTruncatedThisLevel
      ) {
        ctx.logger.debug(
          `QuoteBestSplitFinder: No new routes added at level ${level}, exiting early`
        );
        earlyExitReason = 'no_new_routes';
        recordLevelLatency(level, levelStartTime);
        break;
      }

      // Calculate improvement percentage — direction-aware: EXACT_OUT
      // improves by LOWERING the required input, so the delta is inverted
      // (with the raw subtraction an IMPROVING exact-out level computed a
      // negative improvement and tripped the low_improvement exit).
      if (previousLevelBestAmount > 0n) {
        const levelDelta =
          tradeType === TradeType.ExactOut
            ? previousLevelBestAmount - currentLevelBestAmount
            : currentLevelBestAmount - previousLevelBestAmount;
        const improvement =
          (Number(levelDelta) / Number(previousLevelBestAmount)) * 100;

        ctx.logger.debug(
          `QuoteBestSplitFinder: Level ${level} improvement: ${improvement.toFixed(5)}%`
        );

        // Exit if improvement is less than 0.01%, but only if we've tried at
        // least 3 splits and this level finished generating combinations. A
        // level whose recursion was cut off by the split-finder timeout
        // produces a partial result whose 0% "improvement" is meaningless;
        // the loop's top-of-iteration `!timedOut` guard will end the search
        // anyway, so we just skip the spurious low-improvement exit here.
        if (
          level >= this.MIN_SPLIT_LEVELS_BEFORE_EARLY_EXIT &&
          improvement < this.MIN_IMPROVEMENT_PCT_PER_LEVEL &&
          !wasTruncatedThisLevel
        ) {
          ctx.logger.debug(
            `QuoteBestSplitFinder: Improvement less than 0.01% at level ${level}, exiting early`
          );
          earlyExitReason = 'low_improvement';
          recordLevelLatency(level, levelStartTime);
          break;
        }
      }

      previousLevelBestAmount = currentLevelBestAmount;
      recordLevelLatency(level, levelStartTime);
    }

    // Every level can be skipped as infeasible (e.g. only the 100% bucket has
    // quotes), in which case no per-level filterAndSortResults ran and the
    // result is still in insertion order — sort it here. Guarded so a
    // truncated-then-sorted result keeps the per-level full-route-first
    // ordering instead of being re-sorted globally.
    if (!resultSorted) {
      result = this.filterAndSortResults(
        result,
        maxSplitRoutes,
        quoteMap,
        tradeType
      );
    }

    if (timedOut) {
      ctx.logger.warn(
        `QuoteBestSplitFinder: Timed out after ${timeoutMs}ms with ${result.length} combinations found`
      );
      await ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.TimedOut'),
        1,
        {
          // hasResult:true = the timeout still delivered best-so-far
          // combinations; hasResult:false = timed out empty-handed.
          tags: [...metricTags, `hasResult:${result.length > 0}`],
        }
      );
    } else {
      ctx.logger.debug(
        `QuoteBestSplitFinder: Pre-filter ${result.length} route combinations`
      );
    }

    // (B) Final-winner discovery levels: which level each of the top-N results
    // was first discovered. If the eventual winner appears at L2 or L3, that
    // proves later-level search wasn't load-bearing for this request.
    const topResultsDiscoveryLevels = result
      .slice(0, Math.min(5, result.length))
      .map((combination, idx) => {
        const key = getCombinationKey(combination);
        const totalAmount = combination.reduce(
          (sum, route) => sum + (quoteMap.get(route)?.amount ?? 0n),
          0n
        );
        return {
          rank: idx,
          firstSeenAtLevel: combinationFirstSeenLevel.get(key) ?? null,
          amount: totalAmount.toString(),
          numRoutes: combination.length,
        };
      });
    ctx.logger.debug('QuoteBestSplitFinder top results discovery levels', {
      bestFoundAtLevel,
      bestAmount: currentLevelBestAmount.toString(),
      topResultsDiscoveryLevels,
    });

    const elapsedMs = this.now() - startTime;
    emitFindBestSplitsLatencyMetrics(elapsedMs);

    ctx.logger.debug('QuoteBestSplitFinder observability', {
      chainId,
      percentageStep,
      maxSplits,
      maxSplitRoutes,
      timeoutMs,
      elapsedMs,
      timedOut,
      earlyExitReason,
      combinationsFound: result.length,
      bestUnusedQuoteStats,
      bestFoundAtLevel,
      bestAmount: currentLevelBestAmount.toString(),
    });
    const earlyExitTag = `earlyExitReason:${earlyExitReason ?? 'normal'}`;
    // Discovery level of the RETURNED winner (result[0] after the
    // gas-adjusted sort). NOT bestFoundAtLevel: that tracks the raw-amount
    // frontrunner, which disagrees whenever gas costs shift the ranking and
    // is wrong-signed for EXACT_OUT (lower is better there).
    const winnerFoundAtLevel =
      result.length > 0
        ? (combinationFirstSeenLevel.get(getCombinationKey(result[0])) ?? 0)
        : 0;
    // Coarsened bucket-shape tag: the largest split-eligible percentage
    // bucket, bounded to 5 values. `le20` is the huge-trade shape where only
    // deep splits can complete; `none` means only the 100% bucket had quotes.
    const maxLegPctTag = `maxLegPct:${
      maxSplitEligiblePct === 0
        ? 'none'
        : maxSplitEligiblePct <= 20
          ? 'le20'
          : maxSplitEligiblePct <= 35
            ? 'le35'
            : maxSplitEligiblePct <= 50
              ? 'le50'
              : 'gt50'
    }`;
    await Promise.all([
      ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.PrunedByConflict'),
        bestUnusedQuoteStats.droppedByConflict,
        {tags: metricTags}
      ),
      ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.PrunedByLimit'),
        bestUnusedQuoteStats.droppedByLimit,
        {tags: metricTags}
      ),
      ctx.metrics.count(buildMetricKey('QuoteBestSplitFinder.EarlyExit'), 1, {
        tags: [
          ...metricTags,
          earlyExitTag,
          maxLegPctTag,
          `testAggHooks:${testAggHooks}`,
        ],
      }),
      // Level the returned winner was first discovered at (bounded by
      // maxSplits; `none` = no combinations found). Distinguishes "deep
      // search runs" from "deep search wins".
      ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.BestFoundAtLevel'),
        1,
        {
          tags: [
            ...metricTags,
            `level:${winnerFoundAtLevel === 0 ? 'none' : winnerFoundAtLevel}`,
          ],
        }
      ),
      // Bounded-growth compactions this request. Nonzero = this request
      // would have ballooned `result` past the cap (the overrun population);
      // rate x cap sizes the sort work the bound is saving.
      ...(compactionCount > 0
        ? [
            ctx.metrics.count(
              buildMetricKey('QuoteBestSplitFinder.ResultCompactions'),
              compactionCount,
              {tags: metricTags}
            ),
          ]
        : []),
    ]);

    // Shadow-budget quality delta: how much worse the checkpoint-time winner
    // is than the final winner, gas-adjusted and direction-aware, bucketed
    // to bounded tag values. Emitted ONLY for searches that ran past the
    // checkpoint (fast searches are unaffected by any budget change).
    // Instrumentation must never affect the search result.
    if (shadowCheckpointBest !== undefined && result.length > 0) {
      try {
        // Same max-score scan as the snapshot — NOT result[0], which the
        // truncation branch pins to an unscored full route (comparing two
        // pinned identical entries would emit same_winner on exactly the
        // large searches the budget decision is about).
        const finalBest = this.bestScoredCombination(
          result,
          quoteMap,
          tradeType,
          getCombinationKey
        );
        let deltaTag: string;
        if (finalBest === undefined) {
          deltaTag = 'delta:same_winner';
        } else if (finalBest.key === shadowCheckpointBest.key) {
          deltaTag = 'delta:same_winner';
        } else {
          // ExactIn: higher score better, checkpoint worse by final - ckpt.
          // ExactOut: lower better, checkpoint worse by ckpt - final.
          const checkpointWorseBy =
            tradeType === TradeType.ExactOut
              ? shadowCheckpointBest.score - finalBest.score
              : finalBest.score - shadowCheckpointBest.score;
          if (checkpointWorseBy <= 0n) {
            // Different combination, equal-or-better score: the extra
            // budget changed the winner without improving it.
            deltaTag = 'delta:equal_or_better';
          } else {
            const denom =
              finalBest.score < 0n ? -finalBest.score : finalBest.score;
            const bps =
              denom > 0n ? (checkpointWorseBy * 10_000n) / denom : 10_000n;
            deltaTag =
              bps < 1n
                ? 'delta:lt_1bps'
                : bps < 10n
                  ? 'delta:lt_10bps'
                  : bps < 100n
                    ? 'delta:lt_100bps'
                    : 'delta:gte_100bps';
          }
        }
        // levelsAfterCheckpoint:0 = the snapshot boundary was the last
        // boundary — same_winner by construction, filterable. budgetMs
        // separates the sync search (~3s) from the async worker's ~30s
        // searches, which share this env flag and would otherwise skew
        // the sync-budget read pessimistic (bounded: configured budgets).
        const levelsTag = `levelsAfterCheckpoint:${
          shadowLevelsAfterCheckpoint >= 3
            ? '3plus'
            : shadowLevelsAfterCheckpoint
        }`;
        const budgetTag = `budgetMs:${timeoutMs}`;
        void Promise.resolve(
          ctx.metrics.count(
            buildMetricKey('QuoteBestSplitFinder.ShadowCheckpoint'),
            1,
            {tags: [...metricTags, deltaTag, levelsTag, budgetTag]}
          )
        ).catch(() => {});
      } catch {
        // Shadow instrumentation must not affect split search.
      }
    }

    // Chosen-split gas comparison: PR #8161/#8195/#8272 closed the per-
    // percentage gates. Post-PR-#8272 prod still shows
    // `winnerByGasAdjustedQuote=UniRoute` at ~35/10min with different
    // hook shapes than the Curve+Fluid v4 chain — Tempo/Fluid combos
    // distributed across larger percentage allocations. Hypothesis: the
    // residual is at the SPLIT-LEVEL ranking — `scoreAndSortCombinations`
    // ranks combinations by RAW amount only, so a marginally-raw-better
    // agg-hook combination can outrank a no-hook combination that uses
    // materially less gas. This instrumentation compares the chosen
    // top-ranked split against the best no-hook-only combination in
    // `result` so we can confirm or rule out that hypothesis in prod
    // before drafting another fix.
    this.maybeLogChosenSplitGasComparison(
      result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      aggHookAttribution
    );

    // Catch-all winner attribution: fires whenever testAggHooks=true and
    // the chosen split contains any agg-hook leg. The 5 sibling logs
    // emit their own attribution flags into `aggHookAttribution`; this
    // emission unions them with payload context so the residual
    // population (winner=agg-hook AND every flag=false) becomes a
    // single DD query.
    this.emitAggHookWinnerAttribution(
      result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      aggHookAttribution
    );

    // Cat-B catch-all (symmetric to Cat-A): fires whenever
    // `testAggHooks=true` AND the chosen winner has NO agg-hook leg.
    // Trading-service Cat-B (~40% of `winnerByGasAdjustedQuote:UniRoute`
    // losses) covers the population where treatment lost on both raw
    // and gas-adjusted — i.e. treatment chose a no-hook winner that's
    // worse than control's no-hook winner. From inside the treatment
    // run we don't know what control would have picked, but we can
    // surface the signals that distinguish "search degraded by the
    // wider candidate set" from "genuine no-better-quote-exists":
    // findBestSplits timeout (B1 mechanism), and the best agg-hook
    // alternative considered (size + raw/gas deltas vs the chosen
    // no-hook winner).
    this.emitNoHookWinnerCatBAttribution(
      result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      {firedFindBestSplitsTimedOut: timedOut}
    );

    // Residual attribution: post-PR-#8431 the K-budget anchor bug is
    // closed. Remaining Cat-B is small (~$600/hr on prod) and lives in
    // mechanisms we haven't sized: K-budget *eviction* propagation (the
    // partition admit displaces a no-hook quote needed for the best
    // multi-leg) and `filterAndSortResults`'s 100%-routes-first bias.
    // These two emissions size each mechanism's prod prevalence in one
    // request without requiring a re-DFS.
    this.emitKBudgetAdmitWinnerCorrelation(
      result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      bestUnusedQuoteStats.partitionAdmittedAggHookCount
    );
    this.emitFilterAndSortFullRouteBias(
      // Use the pre-truncation snapshot so the metric can see split
      // routes that the 100%-first bias dropped. Falls back to the
      // post-filter result when no level ran (empty trade) so the
      // emitter still gets a sensible input.
      lastUnfilteredResult.length > 0 ? lastUnfilteredResult : result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags
    );
    this.emitKBudgetEvictionPermanentExclusion(
      result,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      bestUnusedQuoteStats.displacedNoHookQuotes
    );
    this.emitKBudgetBucketProfile(
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      bestUnusedQuoteStats.bucketShapeCounts
    );
    this.emitAggHookWinnerGasPerProtocol(
      result,
      quoteMap,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags
    );
    this.emitAggHookWinnerByAddress(
      result,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags
    );
    this.emitKBudgetAdmitProjectedLoss(
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      bestUnusedQuoteStats.projectedGateWorstVerdict
    );
    this.emitKBudgetEvictionImpact(
      result,
      chainId,
      ctx,
      testAggHooks,
      tradeType,
      metricTags,
      bestUnusedQuoteStats.partitionAdmittedAggHookCount,
      bestUnusedQuoteStats.displacementEvents
    );

    return result;
  }

  /**
   * Residual attribution: sizes the worst-case K-budget eviction harm.
   * Tracks no-hook quotes the partition admit pushed past the K-slot
   * truncation point, then checks each one against the final `result`.
   * A displaced route counts as "permanently excluded" if its full
   * pool-sequence doesn't appear in ANY combination of `result` —
   * meaning the eviction removed it from the candidate set entirely,
   * not just from one percentage bucket.
   *
   * Metric `QuoteBestSplitFinder.KBudgetEvictionPermanentExclusion`
   * fires once per request (when `testAggHooks=true` AND at least one
   * displacement happened) with tags:
   *   `excludedAny:{true,false}` — was any displaced route never seen
   *     again in `result`?
   *   `excludedCountBucket:{0, 1, 2, 3, 4_plus}` — quantizes the
   *     displaced-and-excluded count for histogram view.
   *   `displacedCountBucket:{1, 2, 3, 4_plus}` — total displaced
   *     count for context.
   *
   * Cost: scan over `result` is bounded by `maxSplitRoutes`; comparing
   * routes via pool-address string is O(legs). For typical
   * `maxSplitRoutes=5` and ≤10 displaced quotes, the work is small.
   */
  private emitKBudgetEvictionPermanentExclusion(
    result: RouteBasic<TPool>[][],
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    displacedNoHookQuotes: QuoteBasic[]
  ): void {
    if (!testAggHooks) return;
    if (displacedNoHookQuotes.length === 0) return;

    const routeKey = (route: RouteBasic<TPool>): string =>
      `${route.path.map(p => p.address.toString().toLowerCase()).join(',')}-${route.percentage}`;

    // Build the set of every route key present in `result` for O(1)
    // lookup. A displaced route counts as "available elsewhere" if
    // its key matches any of these.
    const resultRouteKeys = new Set<string>();
    for (const combination of result) {
      for (const route of combination) {
        resultRouteKeys.add(routeKey(route));
      }
    }

    let excludedCount = 0;
    for (const displaced of displacedNoHookQuotes) {
      const route = displaced.route as RouteBasic<TPool>;
      if (!resultRouteKeys.has(routeKey(route))) {
        excludedCount++;
      }
    }

    const quantize = (n: number): string => {
      if (n === 0) return '0';
      if (n === 1) return '1';
      if (n === 2) return '2';
      if (n === 3) return '3';
      return '4_plus';
    };

    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.KBudgetEvictionPermanentExclusion'),
      1,
      {
        tags: [
          ...metricTags,
          `excludedAny:${excludedCount > 0}`,
          `excludedCountBucket:${quantize(excludedCount)}`,
          `displacedCountBucket:${quantize(displacedNoHookQuotes.length)}`,
          `testAggHooks:${testAggHooks}`,
          `tradeType:${tradeType}`,
        ],
      }
    );
  }

  /**
   * Residual attribution: sizes the per-request bucket-shape
   * distribution. A trade's percentage buckets can be any mix of
   * both-populated (partition admitted or rejected), no-hook-only,
   * agg-hook-only (sole-candidate admitted or rejected), or empty.
   * The mix characterizes the candidate-set asymmetry between the
   * agg-hook-enabled and no-agg-hook RUNs of uniroute, which is the
   * underlying cause of pool-discovery divergence and cross-percentage
   * K-slot interactions.
   *
   * Emits one metric per request when `testAggHooks=true`, with one
   * tag per bucket shape carrying the request-level count quantized
   * into 0/1/2/3/4_plus buckets. DD aggregation by request lets us
   * compute the request-level distribution of shapes.
   *
   * Why per-request rather than per-bucket: per-bucket counts already
   * exist via `PartitionDecision` and `SoleCandidateDecision`. The
   * per-request profile is what's missing — it tells us whether
   * harmful interactions concentrate in requests with certain shape
   * mixes (e.g., 3+ admit-buckets per request).
   */
  private emitKBudgetBucketProfile(
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    bucketShapeCounts: {
      both_populated_partition_admitted: number;
      both_populated_partition_rejected: number;
      no_hook_only: number;
      agg_hook_only_admitted: number;
      agg_hook_only_rejected: number;
      empty: number;
    }
  ): void {
    if (!testAggHooks) return;

    const quantize = (n: number): string => {
      if (n === 0) return '0';
      if (n === 1) return '1';
      if (n === 2) return '2';
      if (n === 3) return '3';
      return '4_plus';
    };

    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.KBudgetBucketProfile'),
      1,
      {
        tags: [
          ...metricTags,
          `bothPopulatedAdmittedBucket:${quantize(bucketShapeCounts.both_populated_partition_admitted)}`,
          `bothPopulatedRejectedBucket:${quantize(bucketShapeCounts.both_populated_partition_rejected)}`,
          `noHookOnlyBucket:${quantize(bucketShapeCounts.no_hook_only)}`,
          `aggHookOnlyAdmittedBucket:${quantize(bucketShapeCounts.agg_hook_only_admitted)}`,
          `aggHookOnlyRejectedBucket:${quantize(bucketShapeCounts.agg_hook_only_rejected)}`,
          `emptyBucket:${quantize(bucketShapeCounts.empty)}`,
          `testAggHooks:${testAggHooks}`,
          `tradeType:${tradeType}`,
        ],
      }
    );
  }

  /**
   * Residual attribution: per-protocol gas-cost distribution on the
   * agg-hook leg(s) of the chosen winner. Outliers in per-protocol
   * gas reporting are evidence of stale or under-estimated gas cost
   * for hook calls — a separate residual mechanism from the K-budget
   * and 100%-bias paths.
   *
   * Emits one metric per agg-hook leg in the chosen winner, with the
   * protocol identifier (e.g. `FluidDexT1`) and a quantized
   * `gasCostInQuoteToken` bucket so DD's distribution view can show
   * per-protocol percentiles. Fires only when `testAggHooks=true`
   * AND the chosen winner has at least one agg-hook leg with
   * `gasDetails.gasCostInQuoteToken` populated.
   *
   * Per-leg granularity means single-request multiple agg-hook legs
   * emit multiple datapoints — acceptable because the metric is a
   * `dist` (DD aggregates internally) rather than a per-request count.
   */
  private emitAggHookWinnerGasPerProtocol(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[]
  ): void {
    if (!testAggHooks) return;
    if (result.length === 0) return;

    const top = result[0];
    for (const route of top) {
      if (!routeUsesAggHook(route, chainId)) continue;
      const quote = quoteMap.get(route);
      const gasCost = quote?.gasDetails?.gasCostInQuoteToken;
      if (gasCost === undefined) continue;

      // Identify the agg-hook protocol via the hook-address registry
      // (`getProtocolForAggHookAddress`), NOT via `pool.protocol`.
      // The pool's `protocol` getter returns the Uniswap protocol
      // family (V4Pool → Protocol.V4) — staging post-deploy
      // confirmed every emission tagged `protocol:v4` because every
      // agg-hook pool is a V4Pool, which made the per-protocol
      // distribution useless. The registry lookup returns the actual
      // agg-hook protocol identifier (Protocol.FLUIDDEXT1,
      // Protocol.CURVESTABLESWAP, etc.) which is the value we need
      // to distinguish per-hook gas-cost outliers.
      const aggHookLeg = route.path.find(pool => isAggHookPool(pool, chainId));
      const protocolTag =
        aggHookLeg === undefined || !(aggHookLeg instanceof V4Pool)
          ? null
          : String(
              getProtocolForAggHookAddress(aggHookLeg.hooks, chainId) ??
                aggHookLeg.protocol
            );

      void ctx.metrics.dist(
        buildMetricKey('QuoteBestSplitFinder.AggHookWinnerGasPerProtocol'),
        Number(gasCost),
        {
          tags: [
            ...metricTags,
            `protocol:${protocolTag ?? 'unknown'}`,
            `testAggHooks:${testAggHooks}`,
            `tradeType:${tradeType}`,
          ],
        }
      );
    }
  }

  /**
   * Per-(hook-address, protocol) winner count. The existing
   * `AggHookWinnerGasPerProtocol` aggregates by protocol only, which
   * isn't granular enough to inform a per-(hook, pair) denylist —
   * each agg-hook protocol registers many hook addresses (FluidDexT1
   * has ~7+ on mainnet) and they can have wildly different win/loss
   * profiles per token pair.
   *
   * This metric pairs with the existing Cat-A/Cat-B
   * `catALossTreatmentHookAddresses` field on the trading-side
   * comparison logs. Together they let us compute per-hook win/loss
   * ratios in DD, scope per-(hook, pair) for hooks where the loss
   * rate is concentrated, and surface candidates for targeted
   * exclusion without sacrificing hooks that are net-positive
   * overall.
   *
   * Cardinality: bounded — the `hookAddress` tag is restricted to
   * registered agg-hook addresses (via `getProtocolForAggHookAddress`
   * lookup). On mainnet today that's ~15 addresses across
   * FluidDexT1 / FluidDexLite / CurveStableSwapNG; chain-wide totals
   * stay well under 100. Skips unrecognized hooks defensively so an
   * unregistered hook can't blow out the tag set.
   *
   * Fires once per (hookAddress, protocol) pair present in the
   * chosen winner — deduped by a per-request `seenHookKeys` Set so
   * a winner that uses the same hook twice (via different splits)
   * doesn't double-count. Gated on `testAggHooks=true`.
   */
  private emitAggHookWinnerByAddress(
    result: RouteBasic<TPool>[][],
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[]
  ): void {
    if (!testAggHooks) return;
    if (result.length === 0) return;

    const top = result[0];
    const seenHookKeys = new Set<string>();

    for (const route of top) {
      if (!routeUsesAggHook(route, chainId)) continue;
      for (const pool of route.path) {
        if (!(pool instanceof V4Pool)) continue;
        const hookAddress = pool.hooks;
        if (typeof hookAddress !== 'string') continue;
        const lowerHookAddress = hookAddress.toLowerCase();
        const protocol = getProtocolForAggHookAddress(
          lowerHookAddress,
          chainId
        );
        // Defensive: drop unrecognized hooks so the metric's tag
        // cardinality stays bounded by the registry.
        if (protocol === undefined) continue;

        const dedupeKey = `${lowerHookAddress}:${protocol}`;
        if (seenHookKeys.has(dedupeKey)) continue;
        seenHookKeys.add(dedupeKey);

        void ctx.metrics.count(
          buildMetricKey('QuoteBestSplitFinder.AggHookWinnerByAddress'),
          1,
          {
            tags: [
              ...metricTags,
              `hookAddress:${lowerHookAddress}`,
              `protocol:${protocol}`,
              `tradeType:${tradeType}`,
              `testAggHooks:${testAggHooks}`,
            ],
          }
        );
      }
    }
  }

  /**
   * Residual attribution: when the K-budget partition gate admits
   * agg-hook into the K-slot pool at any percentage during a request
   * (counted in `bestUnusedQuoteStats.partitionAdmittedAggHookCount`),
   * we don't currently know whether that admit *propagates* to the
   * final chosen winner. This emission ties admit-count to winner-
   * agg-hook-presence so prod telemetry can answer "how often does a
   * partition admit cause the trade to choose an agg-hook route?"
   *
   * Tags:
   *   `partitionAdmitted:{true,false}` — true iff
   *     `partitionAdmittedAggHookCount > 0` for this request
   *   `winnerHasAggHook:{true,false}` — true iff the top-ranked
   *     combination in `result` contains any agg-hook route
   *
   * The 2×2 contingency table in DD lets us size:
   *   - `true × true`: admit propagated to winner (suspected harmful)
   *   - `true × false`: admit was harmless (winner was no-hook anyway)
   *   - `false × true`: agg-hook reached the winner via sole-candidate
   *     or another path (separate mechanism)
   *   - `false × false`: no agg-hook involvement
   *
   * Fires exactly once per request when `testAggHooks=true`. Gated on
   * `testAggHooks` because the attribution is only meaningful when the
   * agg-hooks-enabled run actually has agg-hook routes in the
   * candidate set.
   */
  /**
   * Severity ranking for projected-gate verdicts. Used by the wrapper
   * accumulator to retain the worst-case verdict per (percentage,
   * protocol) across DFS revisits — see the
   * `projectedGateWorstVerdict` field in `bestUnusedQuoteStats` and
   * Codex adversarial-review finding #1. Higher = more severe for the
   * what-if signal we're measuring.
   *
   *   `admit_raw_only`     — 4 (highest: the population the projection
   *                              flip would change; must never be
   *                              overwritten by a benign earlier visit).
   *   `admit_both`         — 3
   *   `reject_raw_amount`  — 2
   *   `reject_gas_use`     — 1
   *   `no_data`            — 0 (lowest: defensive admit, no projection
   *                              info)
   */
  private projectedGateVerdictSeverity(
    verdict:
      | 'admit_both'
      | 'admit_raw_only'
      | 'reject_raw_amount'
      | 'reject_gas_use'
      | 'no_data'
  ): number {
    switch (verdict) {
      case 'admit_raw_only':
        return 4;
      case 'admit_both':
        return 3;
      case 'reject_raw_amount':
        return 2;
      case 'reject_gas_use':
        return 1;
      case 'no_data':
        return 0;
    }
  }

  /**
   * Per-request what-if metric for the projected gas-adjusted gate.
   * Emits one count per (verdict × protocol) combination present in
   * the accumulator. Input is the WORST-CASE verdict per (percentage,
   * protocol) — see the `projectedGateWorstVerdict` field in
   * `bestUnusedQuoteStats` and Codex adversarial-review finding #1
   * for why first-visit dedupe was wrong.
   *
   * Verdicts (see `projectedGateVerdict` in `getBestUnusedQuotesStats`):
   *   `admit_both`        — existing gate admitted AND projection-only
   *                         gate would also admit (post-flip behavior
   *                         unchanged).
   *   `admit_raw_only`    — existing gate admitted BUT projection-only
   *                         gate would reject (the population the
   *                         `AGG_HOOK_PARTITION_USE_PROJECTED_GAS_ADJ_GATE`
   *                         flip removes — pre-flip sizing dashboard).
   *   `reject_raw_amount` — existing raw-amount gate already rejected
   *                         (projection irrelevant).
   *   `reject_gas_use`    — existing gas-use gate already rejected
   *                         (projection irrelevant).
   *   `no_data`           — `gasCostInQuoteToken` missing on a side;
   *                         defensive admit.
   *
   * Fires once per (verdict, protocol) combination that has at least
   * one bucket assigned, with the bucket count as the metric value.
   * `protocol` is the agg-hook winner's protocol (e.g. `FluidDexT1`);
   * falls back to `unknown` when the hook isn't in the registry.
   * Emits regardless of the kill-switch state so we size the pre-flip
   * baseline.
   */
  private emitKBudgetAdmitProjectedLoss(
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    worstVerdictByKey: Map<
      string,
      | 'admit_both'
      | 'admit_raw_only'
      | 'reject_raw_amount'
      | 'reject_gas_use'
      | 'no_data'
    >
  ): void {
    if (!testAggHooks) return;
    // Aggregate the per-(percentage, protocol) worst-case verdicts
    // into (verdict, protocol) → bucket counts.
    const verdictCounts: Record<string, Map<string, number>> = {
      admit_both: new Map(),
      admit_raw_only: new Map(),
      reject_raw_amount: new Map(),
      reject_gas_use: new Map(),
      no_data: new Map(),
    };
    for (const [key, verdict] of worstVerdictByKey) {
      // Key shape is `${percentage}:${protocol}`. Split once on `:`,
      // restoring colons in the protocol field for safety.
      const splitAt = key.indexOf(':');
      const protocol = splitAt === -1 ? 'unknown' : key.slice(splitAt + 1);
      const m = verdictCounts[verdict];
      m.set(protocol, (m.get(protocol) ?? 0) + 1);
    }
    for (const verdict of Object.keys(verdictCounts)) {
      for (const [protocol, count] of verdictCounts[verdict]) {
        if (count === 0) continue;
        void ctx.metrics.count(
          buildMetricKey('QuoteBestSplitFinder.KBudgetAdmitProjectedLoss'),
          count,
          {
            tags: [
              ...metricTags,
              `verdict:${verdict}`,
              `protocol:${protocol}`,
              `tradeType:${tradeType}`,
              `testAggHooks:${testAggHooks}`,
            ],
          }
        );
      }
    }
  }

  /**
   * What-if metric: when the K-budget partition admits an agg-hook
   * quote and truncates at least one no-hook quote, would the best
   * displaced no-hook have scored strictly better on gas-adjusted
   * terms than the actually-admitted slate at that bucket? This is
   * the "K-budget eviction" bug fingerprint: a partition admit that's
   * locally correct (calibrated gas-adj passes the gate's tolerance)
   * but globally harmful (the displaced no-hook would have been the
   * route DFS needed to build the winning combination).
   *
   * Emits exactly once per request with one of these verdicts:
   *   no_displacement              — control bucket: no partition admit OR
   *                                  every admit landed in a single-no-hook
   *                                  bucket (no truncation possible).
   *   admit_no_truncation          — gate admitted in at least one bucket
   *                                  but no no-hook was truncated (e.g. the
   *                                  bucket had only one no-hook quote, so
   *                                  slot 0 keeps it and slot 1 takes the
   *                                  agg-hook). Admit is "free" from a
   *                                  displacement standpoint.
   *   admit_harmful_gas_adj        — eviction-bug fingerprint: the best
   *                                  displaced no-hook scores STRICTLY
   *                                  better gas-adjusted than BOTH the
   *                                  admitted agg-hook AND the slot-0
   *                                  no-hook by more than
   *                                  AGG_HOOK_PARTITION_TOLERANCE_BPS.
   *                                  Sign-normalized for tradeType.
   *   admit_neutral_gas_adj        — displacement happened but the gas-adj
   *                                  gap is within tolerance (near-tie).
   *   admit_correct_gas_adj        — displaced no-hook scores strictly
   *                                  WORSE than the admitted slate — gate
   *                                  correctly dropped the inferior
   *                                  candidate.
   *   displaced_absorbed_in_result — displacement happened AND the best
   *                                  displaced route key appears in some
   *                                  combination in `result` (DFS
   *                                  substituted it back from an adjacent
   *                                  bucket). Emitted only as a fallback
   *                                  for the gas_data_missing branch — the
   *                                  primary "absorbed" signal is the
   *                                  `displacedAbsorbed` tag on the
   *                                  harmful/neutral/correct verdicts.
   *   gas_data_missing             — displacement happened but
   *                                  `gasCostInQuoteToken` is missing on
   *                                  the displaced quote or both anchors,
   *                                  so the gas-adj counterfactual is
   *                                  undefined. No raw-amount fallback —
   *                                  Codex review #2 finding 6.
   *
   * Cross-reference: pair `verdict:admit_harmful_gas_adj` with
   * `displacedAbsorbed:false` in DD to size the genuine smoking-gun
   * subpopulation (the DFS couldn't recover the displaced quote from
   * another bucket).
   */
  private emitKBudgetEvictionImpact(
    result: RouteBasic<TPool>[][],
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    partitionAdmittedAggHookCount: number,
    displacementEvents: Map<
      string,
      {
        percentage: number;
        admittedAggHookQuote: QuoteBasic;
        slotZeroNoHookQuote: QuoteBasic;
        displacedNoHookQuotes: QuoteBasic[];
      }
    >
  ): void {
    if (!testAggHooks) return;

    // Whether the chosen winner (result[0]) contains any agg-hook
    // leg. Mirrors the helper used by emitKBudgetAdmitWinnerCorrelation
    // so cross-metric joins by tag value are consistent.
    const winnerHasAggHook =
      result.length > 0 &&
      result[0].some(route => routeUsesAggHook(route, chainId));

    const emit = (
      verdict:
        | 'no_displacement'
        | 'admit_no_truncation'
        | 'admit_harmful_gas_adj'
        | 'admit_neutral_gas_adj'
        | 'admit_correct_gas_adj'
        | 'displaced_absorbed_in_result'
        | 'gas_data_missing',
      displacedAbsorbed: 'true' | 'false' | 'na',
      displacedScoreDeltaBucket: string
    ): void => {
      void ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.KBudgetEvictionImpact'),
        1,
        {
          tags: [
            // tradeType comes in via ...metricTags (UniRouteBL adds
            // `tradeType:${tradeType}`); testAggHooks is always true here
            // (the method early-returns when !testAggHooks), so neither is
            // emitted explicitly — both would be redundant dimensions.
            ...metricTags,
            `verdict:${verdict}`,
            `winnerHasAggHook:${winnerHasAggHook}`,
            `displacedAbsorbed:${displacedAbsorbed}`,
            `displacedScoreDeltaBucket:${displacedScoreDeltaBucket}`,
          ],
        }
      );
    };

    // Control bucket: no displacement at all this request.
    if (displacementEvents.size === 0) {
      if (partitionAdmittedAggHookCount > 0) {
        // The gate admitted in at least one bucket but never
        // truncated — single-no-hook bucket admit shape.
        emit('admit_no_truncation', 'na', 'na');
      } else {
        emit('no_displacement', 'na', 'na');
      }
      return;
    }

    // Build the result route-key set for the displacedAbsorbed
    // check. Use the same identity as
    // `emitKBudgetEvictionPermanentExclusion` (pool path PLUS
    // percentage) so a displaced 50% route is NOT marked absorbed
    // by a 25% route that just happens to share the same pool path
    // — different percentages produce different gas-adj math and
    // are not equivalent routes (Codex review finding #2).
    const routeKey = (route: RouteBasic<TPool>): string =>
      `${route.path
        .map(p => p.address.toString().toLowerCase())
        .join(',')}-${route.percentage}`;
    const resultRouteKeySet = new Set<string>();
    for (const combination of result) {
      for (const route of combination) {
        resultRouteKeySet.add(routeKey(route));
      }
    }

    // For EXACT_IN: gas-adj score = amount - gasCostInQuoteToken,
    //   higher is better. delta := displacedScore - anchorScore;
    //   positive ⇒ displaced better.
    // For EXACT_OUT: gas-adj score = amount + gasCostInQuoteToken,
    //   LOWER is better. delta := anchorScore - displacedScore;
    //   positive ⇒ displaced better (sign-normalized).
    // anchor := the gas-adj-best of (admittedAggHook, slotZeroNoHook)
    //   — admit is harmful only if displaced beats BOTH.
    const scoreOf = (q: QuoteBasic): {score: bigint; gasComplete: boolean} => {
      const gasCost = q.gasDetails?.gasCostInQuoteToken;
      if (gasCost === undefined) {
        return {score: q.amount, gasComplete: false};
      }
      return {
        score:
          tradeType === TradeType.ExactIn
            ? q.amount - gasCost
            : q.amount + gasCost,
        gasComplete: true,
      };
    };

    const betterOfAnchorScores = (
      a: {score: bigint; gasComplete: boolean},
      b: {score: bigint; gasComplete: boolean}
    ): {score: bigint; gasComplete: boolean} => {
      // Pick the anchor that's better gas-adjusted (the harder bar
      // for the displaced to beat). Higher score wins for EXACT_IN,
      // lower for EXACT_OUT.
      if (tradeType === TradeType.ExactIn) {
        return a.score >= b.score ? a : b;
      }
      return a.score <= b.score ? a : b;
    };

    const betterDisplacedScore = (
      best: {score: bigint; gasComplete: boolean; quote: QuoteBasic} | null,
      candidate: {score: bigint; gasComplete: boolean; quote: QuoteBasic}
    ): {score: bigint; gasComplete: boolean; quote: QuoteBasic} => {
      if (best === null) return candidate;
      if (tradeType === TradeType.ExactIn) {
        return candidate.score > best.score ? candidate : best;
      }
      return candidate.score < best.score ? candidate : best;
    };

    const tolerance = Number(this.AGG_HOOK_PARTITION_TOLERANCE_BPS);

    const quantizeBpsBucket = (b: number): string => {
      if (b <= -50) return 'le_neg_50';
      if (b <= -10) return 'neg_50_to_neg_10';
      if (b <= -1) return 'neg_10_to_neg_1';
      if (b < 0) return 'neg_1_to_0';
      if (b < 1) return '0_to_1';
      if (b < 10) return '1_to_10';
      if (b < 50) return '10_to_50';
      return 'gt_50';
    };

    // Classify each displacement event independently into
    // (verdict, displacedAbsorbed, deltaBps). Codex adversarial-review
    // finding: aggregating raw-unit score deltas across events
    // before computing bps is wrong — a large-notional event with a
    // 0-bps gas-adj impact can have a bigger raw-wei delta than a
    // small-notional event with materially harmful bps. Picking the
    // larger-raw event suppresses the harmful one. Fix: compute the
    // verdict and absorption per event up front, then select by
    // operational severity (with bps magnitude as a tiebreaker
    // within a severity tier).
    type EventClassification = {
      verdict:
        | 'admit_harmful_gas_adj'
        | 'admit_neutral_gas_adj'
        | 'admit_correct_gas_adj'
        | 'displaced_absorbed_in_result'
        | 'gas_data_missing';
      displacedAbsorbed: 'true' | 'false';
      deltaBps: number;
      bucket: string;
    };

    const classifications: EventClassification[] = [];
    for (const event of displacementEvents.values()) {
      const admittedScore = scoreOf(event.admittedAggHookQuote);
      const slotZeroScore = scoreOf(event.slotZeroNoHookQuote);
      const anchor = betterOfAnchorScores(admittedScore, slotZeroScore);
      const anchorAmount =
        anchor === admittedScore
          ? event.admittedAggHookQuote.amount
          : event.slotZeroNoHookQuote.amount;

      let bestDisplaced: {
        score: bigint;
        gasComplete: boolean;
        quote: QuoteBasic;
      } | null = null;
      for (const dq of event.displacedNoHookQuotes) {
        const s = scoreOf(dq);
        bestDisplaced = betterDisplacedScore(bestDisplaced, {
          ...s,
          quote: dq,
        });
      }
      if (bestDisplaced === null) continue;

      const bestDisplacedKey = routeKey(
        bestDisplaced.quote.route as RouteBasic<TPool>
      );
      const displacedAbsorbed: 'true' | 'false' = resultRouteKeySet.has(
        bestDisplacedKey
      )
        ? 'true'
        : 'false';

      if (!bestDisplaced.gasComplete || !anchor.gasComplete) {
        // gas_data_missing has the absorbed-override semantic — if
        // the displaced route showed up elsewhere in result, surface
        // displaced_absorbed_in_result instead of the data gap.
        classifications.push({
          verdict:
            displacedAbsorbed === 'true'
              ? 'displaced_absorbed_in_result'
              : 'gas_data_missing',
          displacedAbsorbed,
          deltaBps: 0,
          bucket: 'na',
        });
        continue;
      }

      const rawDelta =
        tradeType === TradeType.ExactIn
          ? bestDisplaced.score - anchor.score
          : anchor.score - bestDisplaced.score;
      const safeAnchorAmt = anchorAmount === 0n ? 1n : anchorAmount;
      const deltaBps = Number((rawDelta * 10_000n) / safeAnchorAmt);
      const bucket = quantizeBpsBucket(deltaBps);

      let verdict: EventClassification['verdict'];
      if (deltaBps > tolerance) {
        verdict = 'admit_harmful_gas_adj';
      } else if (deltaBps >= -tolerance) {
        verdict = 'admit_neutral_gas_adj';
      } else {
        verdict = 'admit_correct_gas_adj';
      }
      classifications.push({verdict, displacedAbsorbed, deltaBps, bucket});
    }

    if (classifications.length === 0) {
      // Every event had displacedNoHookQuotes.length=0 — shouldn't
      // happen given the upstream capture gate, but be defensive.
      emit('admit_no_truncation', 'na', 'na');
      return;
    }

    // Operational-severity ranking. Lower rank = more important
    // signal to surface; the dashboard's most-actionable query is
    // `verdict:admit_harmful_gas_adj AND displacedAbsorbed:false`,
    // so prefer that over absorbed harmful, over gas-missing, over
    // neutral, over correct, over benign absorbed. Within a tier,
    // tiebreak on bps magnitude (descending — larger harm is more
    // interesting both for harmful and for spotting near-misses).
    const severityRank = (c: EventClassification): number => {
      if (
        c.verdict === 'admit_harmful_gas_adj' &&
        c.displacedAbsorbed === 'false'
      )
        return 0;
      if (c.verdict === 'admit_harmful_gas_adj') return 1;
      if (c.verdict === 'gas_data_missing') return 2;
      if (c.verdict === 'admit_neutral_gas_adj') return 3;
      if (c.verdict === 'admit_correct_gas_adj') return 4;
      return 5; // displaced_absorbed_in_result — fully benign
    };
    classifications.sort((a, b) => {
      const r = severityRank(a) - severityRank(b);
      if (r !== 0) return r;
      return Math.abs(b.deltaBps) - Math.abs(a.deltaBps);
    });

    const winner = classifications[0];
    emit(winner.verdict, winner.displacedAbsorbed, winner.bucket);
  }

  private emitKBudgetAdmitWinnerCorrelation(
    result: RouteBasic<TPool>[][],
    _quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    partitionAdmittedAggHookCount: number
  ): void {
    if (!testAggHooks) return;
    if (result.length === 0) return;

    const top = result[0];
    const winnerHasAggHook = top.some(route =>
      routeUsesAggHook(route, chainId)
    );
    const partitionAdmitted = partitionAdmittedAggHookCount > 0;

    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.KBudgetAdmitWinnerCorrelation'),
      1,
      {
        tags: [
          ...metricTags,
          `partitionAdmitted:${partitionAdmitted}`,
          `winnerHasAggHook:${winnerHasAggHook}`,
          `testAggHooks:${testAggHooks}`,
          `tradeType:${tradeType}`,
        ],
      }
    );
  }

  /**
   * Residual attribution: `filterAndSortResults` returns 100% routes
   * before split routes regardless of gas-adjusted score. When both
   * are present in `result`, the downstream consumer picks `result[0]`
   * — a 100% route — even if the best split has higher gas-adjusted
   * score. This emission sizes how often that 100%-bias produces a
   * gas-adj-worse winner.
   *
   * Tags:
   *   `verdict:no_pct100`          — no 100% routes in result
   *   `verdict:no_split`           — no split routes in result
   *   `verdict:pct100_beats_split` — top 100% has higher (better)
   *                                  score than top split (no bias
   *                                  issue)
   *   `verdict:split_beats_pct100` — top split has higher score than
   *                                  top 100% but is ranked below
   *                                  (the bug shape)
   *   `verdict:tie`                — equal scores
   *   `topPct100HasAggHook:{true,false}` — whether the top 100% route
   *                                         uses an agg-hook (only
   *                                         set when verdict involves
   *                                         100% routes)
   *   `topPct100GasComplete:{true,false}` — whether the top 100% had
   *                                          `gasCostInQuoteToken`
   *                                          populated on every leg.
   *                                          When false, its score is
   *                                          a raw-amount fallback —
   *                                          same fallback the live
   *                                          scorer uses.
   *   `topSplitGasComplete:{true,false}`  — same for the top split.
   *
   * IMPORTANT: when gas info is incomplete on EITHER side the
   * comparison still emits a score-based verdict — `gas_info_missing`
   * is NOT a separate verdict. The live `scoreAndSortCombinations`
   * ranks mixed-completeness combinations together (raw fallback for
   * the incomplete one, gas-adjusted for the complete one), and the
   * bias metric must mirror that semantic so it captures real
   * dropped-split cases where the live scorer's raw fallback was the
   * mechanism. The two completeness tags let DD analysts filter to
   * the clean-gas subset if they want a stricter view.
   *
   * Fires exactly once per request when `testAggHooks=true`.
   */
  private emitFilterAndSortFullRouteBias(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[]
  ): void {
    if (!testAggHooks) return;

    const isFullRoute = (combo: RouteBasic<TPool>[]) =>
      combo.length === 1 && combo[0].percentage === 100;

    const pct100Combinations = result.filter(isFullRoute);
    const splitCombinations = result.filter(combo => !isFullRoute(combo));

    if (pct100Combinations.length === 0 && splitCombinations.length === 0) {
      return;
    }

    const baseTags = [
      ...metricTags,
      `testAggHooks:${testAggHooks}`,
      `tradeType:${tradeType}`,
    ];

    // Compute gas-adjusted scores for both top routes using the same
    // formula as `scoreAndSortCombinations`. Fall back to raw amount
    // when any leg's `gasCostInQuoteToken` is missing — same
    // fallback rule the live scorer uses, so the metric's verdict
    // matches the scorer's behavior.
    const scoreCombination = (
      combination: RouteBasic<TPool>[]
    ): {score: bigint; gasComplete: boolean} => {
      let totalAmount = 0n;
      let totalGas = 0n;
      let allGasPopulated = true;
      for (const route of combination) {
        const quote = quoteMap.get(route);
        if (!quote) continue;
        totalAmount += quote.amount;
        const gas = quote.gasDetails?.gasCostInQuoteToken;
        if (gas === undefined) {
          allGasPopulated = false;
        } else {
          totalGas += gas;
        }
      }
      const score = allGasPopulated
        ? tradeType === TradeType.ExactIn
          ? totalAmount - totalGas
          : totalAmount + totalGas
        : totalAmount;
      return {score, gasComplete: allGasPopulated};
    };

    // The input is the PRE-truncation candidate set, so the entries
    // are in DFS insertion order — not sorted by score. Pick the
    // best of each group by computing scores for all members and
    // selecting the max (ExactIn) / min (ExactOut). Using
    // `.find(...)` would return the first inserted, which can be
    // arbitrarily wrong on the unfiltered array; that's the bug
    // shape the Codex review surfaced.
    const bestOf = (
      combos: RouteBasic<TPool>[][]
    ): {
      combo: RouteBasic<TPool>[];
      score: bigint;
      gasComplete: boolean;
    } | null => {
      if (combos.length === 0) return null;
      let best: {
        combo: RouteBasic<TPool>[];
        score: bigint;
        gasComplete: boolean;
      } | null = null;
      for (const combo of combos) {
        const scored = scoreCombination(combo);
        if (best === null) {
          best = {combo, ...scored};
          continue;
        }
        const isBetter =
          tradeType === TradeType.ExactIn
            ? scored.score > best.score
            : scored.score < best.score;
        if (isBetter) {
          best = {combo, ...scored};
        }
      }
      return best;
    };

    const topPct100 = bestOf(pct100Combinations);
    const topSplit = bestOf(splitCombinations);

    if (!topPct100) {
      void ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.FilterAndSortFullRouteBias'),
        1,
        {tags: [...baseTags, 'verdict:no_pct100']}
      );
      return;
    }

    const topPct100HasAggHook = topPct100.combo.some(r =>
      routeUsesAggHook(r, chainId)
    );

    if (!topSplit) {
      void ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.FilterAndSortFullRouteBias'),
        1,
        {
          tags: [
            ...baseTags,
            'verdict:no_split',
            `topPct100HasAggHook:${topPct100HasAggHook}`,
            `topPct100GasComplete:${topPct100.gasComplete}`,
          ],
        }
      );
      return;
    }

    // Always emit a score-based verdict. Live `scoreAndSortCombinations`
    // ranks mixed-completeness combinations together (raw fallback for
    // incomplete entries, gas-adjusted for complete ones); the bias
    // metric mirrors that. The `topPct100GasComplete` and
    // `topSplitGasComplete` tags expose the data-quality so DD
    // analysts can filter to a strict-gas subset when needed without
    // suppressing the verdict outright.
    //
    // For ExactIn, higher score is better. For ExactOut, lower score
    // is better.
    const pct100Better =
      tradeType === TradeType.ExactIn
        ? topPct100.score > topSplit.score
        : topPct100.score < topSplit.score;
    const splitBetter =
      tradeType === TradeType.ExactIn
        ? topSplit.score > topPct100.score
        : topSplit.score < topPct100.score;
    const verdict = pct100Better
      ? 'pct100_beats_split'
      : splitBetter
        ? 'split_beats_pct100'
        : 'tie';

    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.FilterAndSortFullRouteBias'),
      1,
      {
        tags: [
          ...baseTags,
          `verdict:${verdict}`,
          `topPct100HasAggHook:${topPct100HasAggHook}`,
          `topPct100GasComplete:${topPct100.gasComplete}`,
          `topSplitGasComplete:${topSplit.gasComplete}`,
        ],
      }
    );
  }

  /**
   * Investigation-only: at the end of `findBestSplits`, compare the
   * chosen top-ranked split against the best no-hook-only alternative
   * present in the candidate set. Emits one metric per call (verdict
   * tag covers every branch) and one log per call on the harmful
   * verdict.
   *
   * Verdict tags:
   *   `nohook_only`              chosen split has zero agg-hook routes
   *   `agghook_no_alternative`   chosen split has agg-hook AND no
   *                              pure-no-hook combination exists in
   *                              the candidate set
   *   `agghook_chosen_lower_gas` chosen split has agg-hook AND a
   *                              no-hook alternative existed with
   *                              equal or higher gas (legitimate)
   *   `agghook_chosen_higher_gas` chosen split has agg-hook AND a
   *                               no-hook alternative existed with
   *                               strictly lower gas (the suspected
   *                               residual loss mechanism)
   *   `empty_result`             result has no combinations
   *   `gas_info_missing`         a route in the chosen or alternative
   *                              combination has no gasUse; comparison
   *                              would be undefined
   */
  private maybeLogChosenSplitGasComparison(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    aggHookAttribution: {
      firedChosenSplitGasWorse: boolean;
    }
  ): void {
    if (!testAggHooks) return;

    const baseTags = [
      ...metricTags,
      `testAggHooks:${testAggHooks}`,
      `tradeType:${tradeType}`,
    ];
    const emitMetric = (verdict: string): void => {
      void ctx.metrics.count(
        buildMetricKey('QuoteBestSplitFinder.ChosenSplitGasComparison'),
        1,
        {tags: [...baseTags, `splitVerdict:${verdict}`]}
      );
    };

    if (result.length === 0) {
      emitMetric('empty_result');
      return;
    }

    // Compute stats (raw total + gas total + hasAggHook) for one
    // combination. Returns undefined when any route in the combination
    // is missing gasUse — we can't make a defensible comparison.
    const statsFor = (
      combination: RouteBasic<TPool>[]
    ):
      | {rawTotal: bigint; gasTotal: bigint; hasAggHook: boolean}
      | undefined => {
      let rawTotal = 0n;
      let gasTotal = 0n;
      let hasAggHook = false;
      for (const route of combination) {
        const quote = quoteMap.get(route);
        if (!quote) return undefined;
        const gasUse = quote.gasDetails?.gasUse;
        if (gasUse === undefined) return undefined;
        rawTotal += quote.amount;
        gasTotal += gasUse;
        if (routeUsesAggHook(route, chainId)) hasAggHook = true;
      }
      return {rawTotal, gasTotal, hasAggHook};
    };

    const chosenStats = statsFor(result[0]);
    if (chosenStats === undefined) {
      emitMetric('gas_info_missing');
      return;
    }

    if (!chosenStats.hasAggHook) {
      emitMetric('nohook_only');
      return;
    }

    // Scan for the best no-hook-only alternative (highest-ranked
    // combination with no agg-hook routes). `result` is already
    // sorted by raw amount in the trade-direction-appropriate order
    // (cf. `scoreAndSortCombinations`), so the first match is the
    // best raw alternative.
    let noHookAltStats:
      | {rawTotal: bigint; gasTotal: bigint; hasAggHook: boolean}
      | undefined;
    let noHookAltCombination: RouteBasic<TPool>[] | undefined;
    for (let i = 1; i < result.length; i++) {
      const stats = statsFor(result[i]);
      if (stats === undefined) continue;
      if (stats.hasAggHook) continue;
      noHookAltStats = stats;
      noHookAltCombination = result[i];
      break;
    }

    if (noHookAltStats === undefined) {
      emitMetric('agghook_no_alternative');
      return;
    }

    if (chosenStats.gasTotal <= noHookAltStats.gasTotal) {
      emitMetric('agghook_chosen_lower_gas');
      return;
    }

    emitMetric('agghook_chosen_higher_gas');
    aggHookAttribution.firedChosenSplitGasWorse = true;

    // Log the harmful case once per request with enough detail to
    // correlate with the trading-service `winnerByGasAdjustedQuote`
    // signal.
    ctx.logger.info(
      'QuoteBestSplitFinder chosen split has agg-hook with worse gas than no-hook alternative',
      {
        chainId,
        tradeType,
        chosenSplit: {
          rawTotal: chosenStats.rawTotal.toString(),
          gasTotal: chosenStats.gasTotal.toString(),
          legCount: result[0].length,
          legs: result[0].map(route => ({
            routeHash: hashForLogging(route.toString()),
            percentage: route.percentage,
            usesAggHook: routeUsesAggHook(route, chainId),
            amount: quoteMap.get(route)?.amount.toString(),
            gasUse: quoteMap.get(route)?.gasDetails?.gasUse?.toString(),
          })),
        },
        noHookAlternative: {
          rawTotal: noHookAltStats.rawTotal.toString(),
          gasTotal: noHookAltStats.gasTotal.toString(),
          legCount: noHookAltCombination!.length,
          legs: noHookAltCombination!.map(route => ({
            routeHash: hashForLogging(route.toString()),
            percentage: route.percentage,
            amount: quoteMap.get(route)?.amount.toString(),
            gasUse: quoteMap.get(route)?.gasDetails?.gasUse?.toString(),
          })),
        },
        gasTotalDelta: (
          chosenStats.gasTotal - noHookAltStats.gasTotal
        ).toString(),
        rawTotalDelta: (
          chosenStats.rawTotal - noHookAltStats.rawTotal
        ).toString(),
      }
    );
  }

  /**
   * Catch-all attribution emission. Fires whenever `testAggHooks=true`
   * AND the chosen split contains any agg-hook leg. Emits both:
   *
   *   - `QuoteBestSplitFinder.AggHookWinnerAttribution` metric tagged
   *     with each `firedXxx:true|false` flag so DD can size the
   *     fraction of agg-hook-winners that fire no other verdict log
   *     (the residual the trading-service Category A query keeps
   *     attributing to "no log fired").
   *
   *   - `QuoteBestSplitFinder agg-hook selected as winner` log with
   *     attribution flags + payload (chosen split, best no-hook
   *     alternative, gas/raw deltas, missing-gas leg count).
   *
   * Pre-existing per-mechanism logs continue to fire on their specific
   * harmful verdicts; this emission is additive and self-contained so
   * a single DD query
   *
   *     `@attribution.firedPartitionKeptHigherGas:false
   *      @attribution.firedSoleCandidateAdmit:false
   *      @attribution.firedSoleCandidateGasWorse:false
   *      @attribution.firedChosenSplitGasWorse:false
   *      @attribution.firedAnchorSubOptimal:false`
   *
   * returns the residual population for further investigation.
   */
  private emitAggHookWinnerAttribution(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    aggHookAttribution: {
      firedPartitionKeptHigherGas: boolean;
      firedSoleCandidateAdmit: boolean;
      firedSoleCandidateGasWorse: boolean;
      firedChosenSplitGasWorse: boolean;
      firedAnchorSubOptimal: boolean;
    }
  ): void {
    if (!testAggHooks) return;
    if (result.length === 0) return;

    // The user-facing winner is selected downstream of findBestSplits
    // by the BL, which picks the combination with the highest raw
    // amount (matches `quoteAmount` in the response). `result[0]` is
    // NOT a reliable proxy because `filterAndSortResults` puts 100%
    // single-pool routes first regardless of score, so when the
    // winning combination is a split, it lives at `result[1+]`. Scan
    // the entire result and treat the highest-raw combination as
    // "the winner" for attribution purposes. This matches what
    // trading-service Cat-A classification sees.
    let chosenIdx = 0;
    let chosenRawTotal = 0n;
    let chosenGasTotal = 0n;
    let chosenLegsWithMissingGas = 0;
    let chosenHasAggHook = false;
    let chosenAggHookLegCount = 0;
    for (let i = 0; i < result.length; i++) {
      let raw = 0n;
      let gas = 0n;
      let missingGas = 0;
      let hasAggHook = false;
      let aggHookLegCount = 0;
      for (const route of result[i]) {
        const quote = quoteMap.get(route);
        if (!quote) {
          missingGas++;
          continue;
        }
        raw += quote.amount;
        const gasUse = quote.gasDetails?.gasUse;
        if (gasUse === undefined) {
          missingGas++;
        } else {
          gas += gasUse;
        }
        if (routeUsesAggHook(route, chainId)) {
          hasAggHook = true;
          aggHookLegCount++;
        }
      }
      if (i === 0 || raw > chosenRawTotal) {
        chosenIdx = i;
        chosenRawTotal = raw;
        chosenGasTotal = gas;
        chosenLegsWithMissingGas = missingGas;
        chosenHasAggHook = hasAggHook;
        chosenAggHookLegCount = aggHookLegCount;
      }
    }
    if (!chosenHasAggHook) return;
    const chosen = result[chosenIdx];

    // Find the highest-raw no-hook-only alternative in the result for
    // the payload (lets the residual be diagnosed in DD without
    // another deploy). Best-effort: skip combinations with any
    // missing gas. Skips the chosen combination itself.
    let noHookAltRawTotal: bigint | undefined;
    let noHookAltGasTotal: bigint | undefined;
    let noHookAltLegCount: number | undefined;
    for (let i = 0; i < result.length; i++) {
      if (i === chosenIdx) continue;
      const combination = result[i];
      let raw = 0n;
      let gas = 0n;
      let hasAggHook = false;
      let missingGas = false;
      for (const route of combination) {
        const quote = quoteMap.get(route);
        if (!quote || quote.gasDetails?.gasUse === undefined) {
          missingGas = true;
          break;
        }
        if (routeUsesAggHook(route, chainId)) {
          hasAggHook = true;
          break;
        }
        raw += quote.amount;
        gas += quote.gasDetails.gasUse;
      }
      if (missingGas || hasAggHook) continue;
      if (noHookAltRawTotal === undefined || raw > noHookAltRawTotal) {
        noHookAltRawTotal = raw;
        noHookAltGasTotal = gas;
        noHookAltLegCount = combination.length;
      }
    }

    // Shape-level Cat-A flag: chosen agg-hook winner has both higher
    // raw AND higher gas than the best no-hook alternative in result.
    // This is the structural fingerprint of a Cat-A loss within
    // uniroute (treatment raw-better, gas-worse). Distinct from the 5
    // mechanism flags above, which fire only on partition / sole-
    // candidate gate decisions and miss the 100%-single-leg agg-hook
    // winners (no partition fires at all on a 1-leg 100% combination).
    // Empirical prod measurement: ~95% of single-leg-100% agg-hook
    // winner catch-all residuals were attributable wins (equal gas
    // vs no-hook alt); only the ~5% with this flag set are the true
    // Cat-A loss-candidate population.
    const firedRawBetterGasWorseVsNoHookAlt =
      noHookAltRawTotal !== undefined &&
      noHookAltGasTotal !== undefined &&
      chosenRawTotal > noHookAltRawTotal &&
      chosenGasTotal > noHookAltGasTotal;

    const anyFired =
      aggHookAttribution.firedPartitionKeptHigherGas ||
      aggHookAttribution.firedSoleCandidateAdmit ||
      aggHookAttribution.firedSoleCandidateGasWorse ||
      aggHookAttribution.firedChosenSplitGasWorse ||
      aggHookAttribution.firedAnchorSubOptimal ||
      firedRawBetterGasWorseVsNoHookAlt;
    // Cardinality guard (cf. PR #8341): the metric tag list excludes
    // the 5 per-mechanism `firedXxx` flags. Including them would push
    // explicit-tag combinations to 2^5 × tradeType × chainId × ~auto-tag
    // multiplier into multi-million-timeseries territory, well above
    // the 500K SRE pager threshold. Per-mechanism categorization is
    // available on the log payload via the `attribution` object — DD
    // log analytics is the right surface for that breakdown. The
    // metric only sizes the residual rate via `attributed:true|false`.
    const baseTags = [
      ...metricTags,
      `testAggHooks:${testAggHooks}`,
      `tradeType:${tradeType}`,
    ];
    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.AggHookWinnerAttribution'),
      1,
      {tags: [...baseTags, `attributed:${anyFired}`]}
    );

    ctx.logger.info('QuoteBestSplitFinder agg-hook selected as winner', {
      chainId,
      tradeType,
      attribution: {
        ...aggHookAttribution,
        firedRawBetterGasWorseVsNoHookAlt,
        anyFired,
      },
      chosenSplit: {
        rawTotal: chosenRawTotal.toString(),
        gasTotal: chosenGasTotal.toString(),
        legCount: chosen.length,
        aggHookLegCount: chosenAggHookLegCount,
        legsWithMissingGas: chosenLegsWithMissingGas,
        // Index in `result` array. 0 = filterAndSortResults' top
        // (often a 100% single-pool route). >0 means the highest-raw
        // combination was a multi-leg split that sat behind a 100%
        // route in `result`. Useful for sanity-checking the catch-all
        // is targeting what the BL actually picks.
        resultIdx: chosenIdx,
        winnerRouteHash: hashForLogging(chosen[0].toString()),
      },
      noHookAlternative:
        noHookAltRawTotal !== undefined
          ? {
              rawTotal: noHookAltRawTotal.toString(),
              gasTotal: noHookAltGasTotal!.toString(),
              legCount: noHookAltLegCount,
              rawTotalDelta: (chosenRawTotal - noHookAltRawTotal).toString(),
              gasTotalDelta: (chosenGasTotal - noHookAltGasTotal!).toString(),
            }
          : null,
    });
  }

  /**
   * Cat-B catch-all attribution emission, symmetric to
   * `emitAggHookWinnerAttribution`. Fires whenever `testAggHooks=true`
   * AND the chosen winner has NO agg-hook leg. Emits both:
   *
   *   - `QuoteBestSplitFinder.NoHookWinnerCatBAttribution` metric
   *     tagged with `attributed:true|false` so DD can size the
   *     fraction of testAggHooks=true no-hook-winners that fire no
   *     known Cat-B mechanism log.
   *
   *   - `QuoteBestSplitFinder no-hook winner with agg-hooks enabled`
   *     log with attribution flags + payload (chosen split, best
   *     agg-hook alternative present in the result, raw/gas deltas).
   *
   * Today the only known Cat-B mechanism is the findBestSplits
   * timeout (PR #8069 investigation surfaced the compute-exhaustion
   * pattern). Future Cat-B mechanisms (K-budget eviction pressure,
   * pool-discovery divergence) can be added as additional `firedXxx`
   * flags without changing the emission cadence.
   */
  private emitNoHookWinnerCatBAttribution(
    result: RouteBasic<TPool>[][],
    quoteMap: Map<RouteBasic<TPool>, QuoteBasic>,
    chainId: ChainId,
    ctx: UniContext,
    testAggHooks: boolean | undefined,
    tradeType: TradeType,
    metricTags: string[],
    noHookCatBAttribution: {
      firedFindBestSplitsTimedOut: boolean;
    }
  ): void {
    if (!testAggHooks) return;
    if (result.length === 0) return;

    // Same winner detection as Cat-A: scan all of result for the
    // highest-raw combination (matches BL selection).
    let chosenIdx = 0;
    let chosenRawTotal = 0n;
    let chosenGasTotal = 0n;
    let chosenLegsWithMissingGas = 0;
    let chosenHasAggHook = false;
    for (let i = 0; i < result.length; i++) {
      let raw = 0n;
      let gas = 0n;
      let missingGas = 0;
      let hasAggHook = false;
      for (const route of result[i]) {
        const quote = quoteMap.get(route);
        if (!quote) {
          missingGas++;
          continue;
        }
        raw += quote.amount;
        const gasUse = quote.gasDetails?.gasUse;
        if (gasUse === undefined) {
          missingGas++;
        } else {
          gas += gasUse;
        }
        if (routeUsesAggHook(route, chainId)) {
          hasAggHook = true;
        }
      }
      if (i === 0 || raw > chosenRawTotal) {
        chosenIdx = i;
        chosenRawTotal = raw;
        chosenGasTotal = gas;
        chosenLegsWithMissingGas = missingGas;
        chosenHasAggHook = hasAggHook;
      }
    }
    // Cat-A's emission handles the agg-hook-winner case; don't
    // double-emit.
    if (chosenHasAggHook) return;
    const chosen = result[chosenIdx];

    // Find the highest-raw combination in result that DOES contain
    // agg-hook (the "what could have been picked if the BL had
    // selected differently"). Lets DD log analytics see whether the
    // agg-hook universe held a competitive alternative.
    let bestAggHookAltRawTotal: bigint | undefined;
    let bestAggHookAltGasTotal: bigint | undefined;
    let bestAggHookAltLegCount: number | undefined;
    let bestAggHookAltAggHookLegCount: number | undefined;
    for (let i = 0; i < result.length; i++) {
      if (i === chosenIdx) continue;
      const combination = result[i];
      let raw = 0n;
      let gas = 0n;
      let aggHookLegs = 0;
      let missingGas = false;
      for (const route of combination) {
        const quote = quoteMap.get(route);
        if (!quote || quote.gasDetails?.gasUse === undefined) {
          missingGas = true;
          break;
        }
        raw += quote.amount;
        gas += quote.gasDetails.gasUse;
        if (routeUsesAggHook(route, chainId)) {
          aggHookLegs++;
        }
      }
      if (missingGas || aggHookLegs === 0) continue;
      if (
        bestAggHookAltRawTotal === undefined ||
        raw > bestAggHookAltRawTotal
      ) {
        bestAggHookAltRawTotal = raw;
        bestAggHookAltGasTotal = gas;
        bestAggHookAltLegCount = combination.length;
        bestAggHookAltAggHookLegCount = aggHookLegs;
      }
    }

    // Shape-level Cat-B flag: the result contains an agg-hook
    // alternative with BOTH lower gas AND lower raw than the chosen
    // no-hook winner. Gas-adj-wise that alt MIGHT have been a better
    // pick (definitive answer depends on `gasCostInQuoteToken` which
    // isn't in the catch-all payload), so this flags Cat-B losses
    // where the BL had a cheaper-gas agg-hook option but chose
    // no-hook on raw alone. Empirical prod measurement: ~15% of Cat-B
    // catch-all residuals fit this shape — the rest are either
    // "no agg-hook in result" or "agg-hook alt strictly worse",
    // neither of which is a loss mechanism.
    const firedAggHookAltLowerGasAndRaw =
      bestAggHookAltRawTotal !== undefined &&
      bestAggHookAltGasTotal !== undefined &&
      chosenRawTotal > bestAggHookAltRawTotal &&
      chosenGasTotal > bestAggHookAltGasTotal;

    const anyFired =
      noHookCatBAttribution.firedFindBestSplitsTimedOut ||
      firedAggHookAltLowerGasAndRaw;
    // Cardinality guard (cf. PR #8341): the metric tag list excludes
    // the per-mechanism `firedXxx` flags. They live on the log payload
    // only — DD log analytics is the right surface for per-mechanism
    // breakdowns.
    const baseTags = [
      ...metricTags,
      `testAggHooks:${testAggHooks}`,
      `tradeType:${tradeType}`,
    ];
    void ctx.metrics.count(
      buildMetricKey('QuoteBestSplitFinder.NoHookWinnerCatBAttribution'),
      1,
      {tags: [...baseTags, `attributed:${anyFired}`]}
    );

    ctx.logger.info(
      'QuoteBestSplitFinder no-hook winner with agg-hooks enabled',
      {
        chainId,
        tradeType,
        attribution: {
          ...noHookCatBAttribution,
          firedAggHookAltLowerGasAndRaw,
          anyFired,
        },
        chosenSplit: {
          rawTotal: chosenRawTotal.toString(),
          gasTotal: chosenGasTotal.toString(),
          legCount: chosen.length,
          legsWithMissingGas: chosenLegsWithMissingGas,
          resultIdx: chosenIdx,
          winnerRouteHash: hashForLogging(chosen[0].toString()),
        },
        bestAggHookAlternative:
          bestAggHookAltRawTotal !== undefined
            ? {
                rawTotal: bestAggHookAltRawTotal.toString(),
                gasTotal: bestAggHookAltGasTotal!.toString(),
                legCount: bestAggHookAltLegCount,
                aggHookLegCount: bestAggHookAltAggHookLegCount,
                rawTotalDelta: (
                  chosenRawTotal - bestAggHookAltRawTotal
                ).toString(),
                gasTotalDelta: (
                  chosenGasTotal - bestAggHookAltGasTotal!
                ).toString(),
              }
            : null,
      }
    );
  }
}
