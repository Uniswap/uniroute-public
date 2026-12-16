import {isGasConversionTrustworthy} from './quote/selector/gasConversionTrust';
import {Context} from '@uniswap/lib-uni/context';
import {Trade} from '@uniswap/router-sdk';
import {
  Currency,
  CurrencyAmount,
  Percent,
  TradeType as SdkTradeType,
} from '@uniswap/sdk-core';
import {CanonicalPools} from '../lib/CanonicalPools';
import {
  DebugInfo,
  DeleteCachedRoutesRequest,
  DeleteCachedRoutesResponse,
  GetCachedRoutesBucketResponse,
  GetCachedRoutesRequest,
  GetCachedRoutesResponse,
  InspectCacheKeyRequest,
  InspectCacheKeyResponse,
  PerHopSlippage,
  PoolInRoute,
  QuoteRequest,
  QuoteResponse,
  Route,
  RouteCandidate,
  DebugInfoSchema,
  DebugRouteCandidateSchema,
  DeleteCachedRoutesResponseSchema,
  GetCachedRoutesBucketResponseSchema,
  GetCachedRoutesResponseSchema,
  InspectCacheKeyResponseSchema,
  MethodParametersSchema,
  PoolInRouteSchema,
  QuoteRequestSchema,
  QuoteResponseSchema,
  RouteSchema,
  RouteCandidateSchema,
  TokenInRouteSchema,
} from '../../gen/uniroute/v1/api_pb';
import {
  buildSwapMethodParameters,
  buildTrade,
  MethodParameters as SDKMethodParameters,
} from '../lib/methodParameters';
import {
  buildMetricKey,
  ChainId,
  IUniRouteServiceConfig,
  LambdaType,
  MetricFailureReason,
  QuoteService,
  needsGasPriceFetching,
  getUniRouteSyncCacheMissRouteFinderOverrides,
  MIN_REQUEST_ROUTING_TIME_BUDGET_MS,
  TAG_STATUS_FAILURE,
  TAG_STATUS_SUCCESS,
} from '../lib/config';
import {Address} from '../models/address/Address';
import {BlockNumberCache} from '../lib/blockNumberCache';
import {IChainRepository} from '../stores/chain/IChainRepository';
import {TradeType} from '../models/quote/TradeType';
import {IQuoteFetcher, QuoteFetchReport} from '../stores/quote/IQuoteFetcher';
import {OnChainQuoteFetchError} from '../stores/quote/OnChainQuoteFetchError';
import {Chain} from '../models/chain/Chain';
import {Pool} from '../models/pool/Pool';
import {IQuoteSelector} from './quote/selector/IQuoteSelector';
import {
  onlyUniswapProtocolsIncludedAndMixed,
  allUniswapNativeProtocolsIncludedAndMixed,
  convertCurrencyInfoToSdkCurrency,
  erc20TokenToSdkToken,
  fetchAllInvolvedTokens,
  logElapsedTime,
  protocolToPoolTypeString,
  sanitizeRequestSourceTag,
  updateQuoteSplitWithFreshPoolDetails,
  isExternalProtocol,
  UNISWAP_NATIVE_PROTOCOLS,
  allUniswapAndSomeExternalProtocolsAndMixed,
  withLatencyMetric,
} from '../lib/helpers';
import {Erc20Token} from '../models/token/Erc20Token';
import {Protocol} from '../models/pool/Protocol';
import {V3Pool} from '../models/pool/V3Pool';
import {V2Pool} from '../models/pool/V2Pool';
import {ITokenHandler} from '../stores/token/ITokenHandler';
import {deliveryHeadroomBand, deliveryShortfallBps} from './simulatedDelivery';
import {isChainSelected} from '../stores/token/storage/tokenMetadataChainSelection';
import {
  IRoutesRepository,
  RouteDiscoveryResult,
} from '../stores/route/IRoutesRepository';
import {IUniRoutedBL, QuoteOptions} from './IUniRouteBL';
import {IGasEstimateProvider} from './gas/estimator/GasEstimateProvider';
import {QuoteStatus} from '../models/quote/QuoteStatus';
import {IPoolDiscoverer, UniPoolInfo} from './pool-discovery/interface';
import {IFreshPoolDetailsWrapper} from '../stores/pool/FreshPoolDetailsWrapper';
import {IRedisCache} from '@uniswap/lib-cache';
import {
  CachedRouteEvictionCause,
  ICachedRoutesRepository,
} from '../stores/route/uniroutes/ICachedRoutesRepository';
import {INoRouteCacheRepository} from '../stores/route/uniroutes/NoRouteCacheRepository';
import {QuoteType} from '../models/quote/QuoteType';
import {RouteBasic} from '../models/route/RouteBasic';
import {EnumUtils} from '../lib/EnumUtils';
import {QuoteErrorReason, quoteErrorData} from '../lib/quoteErrorReason';
import {QuoteSplit, allocateAmounts} from '../models/quote/QuoteSplit';
import {SwapInfo} from '../models/quote/SwapInfo';
import {IRouteQuoteAllocator} from './route/RouteQuoteAllocator';
import {IGasConverter} from './gas/converter/IGasConverter';
import {getGasToken} from '../lib/tokenUtils';
import {routesHaveUncommonIntermediate} from '../lib/routeIntermediates';
import {uncountedOutputBuyTax} from '../lib/fotQuoteAdjustment';
import {routerCustodiesExactInOutput} from '../lib/routerOutputCustody';
import {usdGasTokensByChain} from './gas/gas-helpers';
import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {IQuoteStrategy} from './strategy/IQuoteStrategy';
import {
  hasSimulatedGasEstimate,
  isSimulationError,
  ISimulator,
  revertedOnAmountLimit,
  SimulationResult,
  SimulationStatus,
} from './simulator/ISimulator';
import {ResolvedStateOverride} from './simulator/ResolvedStateOverride';
import {
  StateOverrideResolver,
  detectDuplicateResolvedWrites,
} from './simulator/StateOverrideResolver';
import {SwapOptionsFactory} from './swap/SwapOptionsFactory';
import {buildSwapSteps} from './swap/SwapStepsFactory';
import {
  buildSwapSpecification,
  buildSwapStepsMethodParameters,
} from './swap/SwapStepsBuilder';
import {create} from '@bufbuild/protobuf';
import type {JsonObject} from '@bufbuild/protobuf';
import {CurrencyInfo} from '../models/currency/CurrencyInfo';
import {IQuoteRequestValidator} from './QuoteRequestValidator';
import {
  calculateUsdAmount,
  getBucketFromAmount,
  UsdBucket,
} from '../stores/route/uniroutes/usdBucketUtils';
import {
  getCorrectedQuote,
  getCorrectedQuoteGasAdjusted,
  getPortionAmount,
  getPortionQuoteAmount,
  getQuoteGasAndPortionAdjusted,
} from '../lib/portionUtils';
import {HooksOptions} from '../models/hooks/HooksOptions';
import {
  Experiment,
  getExperimentHookAddresses,
} from '../models/hooks/Experiment';
import {resolveNamespaces} from './namespaces/RouteNamespaceResolver';
import {ITokenProvider} from '../stores/token/provider/TokenProvider';
import {
  containsExternalTransferFailedTokens,
  containsFOT,
  isFeeOnTransferToken,
  FAKE_TICK_SPACING,
  filterRoutesWithFotIntermediaryTokens,
  isValidRoute,
} from '../lib/poolUtils';
import {
  dropRoutesThroughBarredIntermediaries,
  UnverifiedIntermediaryReason,
} from '../lib/blockaidIntermediaries';
import {PerChainLogBudget} from '../stores/token/storage/PerChainLogBudget';
import {RecentKeySet} from '../stores/token/storage/RecentKeySet';
import {
  dropRoutesThroughRefusedPools,
  intermediaryTransfersOfRoute,
  poolProbeTargetsForRoutes,
  RouteEnds,
  v4PoolManagerAddressOf,
} from '../lib/fotPoolProbeRoutes';
import {IPoolTransferProbe} from '../stores/fee-on-transfer/pool-probe/PoolTransferProbe';
import {BigNumber} from '@ethersproject/bignumber';
import {JsonRpcProvider} from '@ethersproject/providers';
import assert from 'assert';
import {
  getHookMinSwapGasLimit,
  MAX_HOOK_MIN_SWAP_GAS_LIMIT,
  getProtocolForAggHookAddress,
  isZlcaHookSettleBeforeSwap,
  isZlcaHookSettleBeforeSwapForTrade,
} from '../lib/poolCaching/util/hooksAddressesAllowlist';
import {RedisCache} from '@uniswap/lib-cache/redis';
import {simulationFailedGasUse} from './simulator/routing-api-port/gasLimit';
import {gasRegimeForChain} from './gas/gas-costs';
import {IChainFeatures} from '@uniswap/lib-chain-features';
import {SwapOptionsUniversalRouter} from './simulator/sor-port/simulation-provider';
import {SwapStep, UniversalRouterVersion} from '@uniswap/universal-router-sdk';
import {
  namespaceFieldsForLogging,
  routeSetCountsForLogging,
  summarizeRouteForLogging,
  summarizeRoutesForLogging,
  routeUsesHook,
  routeUsesAggHook,
} from '../lib/observability';
import {capRoutesByAggHookClass} from '../lib/routeCap';
import {
  CacheNamespaceName,
  EMPTY_NAMESPACE_CONTEXT,
  getActiveExperiment,
  isNamespaceActive,
} from '../models/hooks/namespaces';
import {RouteNamespaceContext} from '../models/hooks/namespaces/CacheNamespace';
import {
  Erc4626RegistrySnapshot,
  Erc4626WrapperRegistrySource,
} from './registry/Erc4626WrapperRegistry';
import {routeViolatesErc4626Invariants} from '../models/hooks/Erc4626WrapperHooks';
import {V4Pool} from '../models/pool/V4Pool';

/**
 * Inspects the tokensInfo map for the direct-swap pair (tokenIn, tokenOut)
 * and reports whether either token is fee-on-transfer or has a failed
 * external transfer.
 */
function detectFotInDirectSwap(
  tokensInfo: Map<string, Erc20Token | null>,
  tokenInCurrencyInfo: CurrencyInfo,
  tokenOutCurrencyInfo: CurrencyInfo
): {fotInDirectSwap: boolean; externalTransferFailedInDirectSwap: boolean} {
  const directSwapTokens = new Map(
    Array.from(tokensInfo).filter(([k]) =>
      [
        tokenInCurrencyInfo.wrappedAddress.toString(),
        tokenOutCurrencyInfo.wrappedAddress.toString(),
      ].includes(k)
    )
  );
  return {
    fotInDirectSwap: containsFOT(directSwapTokens),
    externalTransferFailedInDirectSwap:
      containsExternalTransferFailedTokens(directSwapTokens),
  };
}

// The address a route-cache key (and its pending / no-route cooldown
// markers) carries for a token: the native token keys under ADDRESS_ZERO,
// matching the native-input V4 leg `readCachedRoutes` reads.
function routeCacheKeyAddress(currencyInfo: CurrencyInfo): Address {
  return currencyInfo.isNative
    ? new Address(ADDRESS_ZERO)
    : currencyInfo.wrappedAddress;
}

/**
 * Computes the USD value of the input amount and its bucket.
 */
function computeUsdBucket(
  chainId: ChainId,
  amountIn: bigint,
  tradeType: TradeType,
  tokenInCurrencyInfo: CurrencyInfo,
  tokenOutCurrencyInfo: CurrencyInfo,
  tokensInfo: Map<string, Erc20Token | null>
): {
  usdAmount: number | undefined;
  usdBucket: UsdBucket;
} {
  const usdAmount = calculateUsdAmount(
    chainId,
    amountIn,
    tradeType,
    tokenInCurrencyInfo.wrappedAddress,
    tokenOutCurrencyInfo.wrappedAddress,
    tokensInfo
  );
  return {
    usdAmount,
    usdBucket: getBucketFromAmount(usdAmount),
  };
}

// Cap on RouteCandidate entries returned when includeRouteCandidates is set.
export const MAX_ROUTE_CANDIDATES = 5;

function routeUsesSettleBeforeSwapHook(
  route: RouteBasic<Pool>,
  chainId: number
): boolean {
  return route.path.some(
    pool =>
      pool instanceof V4Pool && isZlcaHookSettleBeforeSwap(chainId, pool.hooks)
  );
}

// Canonical whole-split route key. Also the identity used to match a split
// against simulation-failure records and the served quote — keep the three
// in sync by always going through this helper.
function routeStringForQuoteSplit(quoteSplit: QuoteSplit): string {
  return quoteSplit.quotes.map(quote => quote.route.toString()).join(', ');
}

// Canonical whole-split quoted amount (sum across split legs). Shared by the
// response quoteAmount, debug candidates, simulation expected-out, and
// routeCandidates so the four never diverge.
function totalQuoteAmountForQuoteSplit(quoteSplit: QuoteSplit): bigint {
  return quoteSplit.quotes.reduce((sum, quote) => sum + quote.amount, 0n);
}

/**
 * The trade's amount limit at the under-delivery probe's tolerance, for the
 * reject log: the minimum output for exact-in, the maximum input for
 * exact-out.
 */
function probeAmountLimitOf(
  trade: Trade<Currency, Currency, SdkTradeType>,
  tradeType: TradeType,
  tolerance: Percent | undefined
): {probeAmountLimit?: string} {
  if (tolerance === undefined) return {};
  try {
    const limit =
      tradeType === TradeType.ExactIn
        ? trade.minimumAmountOut(tolerance)
        : trade.maximumAmountIn(tolerance);
    return {probeAmountLimit: limit.quotient.toString()};
  } catch {
    return {probeAmountLimit: 'unavailable'};
  }
}

/** Whether the simulation ran the swap through, a seeded run included */
function swapExecuted(result?: SimulationResult): boolean {
  return (
    result?.status === SimulationStatus.SUCCESS ||
    (result?.status === SimulationStatus.INSUFFICIENT_BALANCE &&
      result.seeded === true)
  );
}

// The Blockaid-barred intermediary log names each (chain, token) once per
// process per dedupe window, so a popular pair through the same trap copies
// does not repeat it on every quote; the per-chain cap is a storm guard for a
// burst of new copies. Module-global so every BL instance shares them.
const BLOCKAID_BARRED_LOG_LINES_PER_MINUTE = 40;
const BLOCKAID_BARRED_LOG_WINDOW_MS = 60_000;
const BLOCKAID_BARRED_DEDUPE_TTL_MS = 10 * 60_000;
const BLOCKAID_BARRED_DEDUPE_MAX_KEYS = 10_000;
const BLOCKAID_BARRED_LOG_BUDGET = new PerChainLogBudget(
  BLOCKAID_BARRED_LOG_LINES_PER_MINUTE,
  BLOCKAID_BARRED_LOG_WINDOW_MS
);
const RECENT_BLOCKAID_BARRED_TOKENS = new RecentKeySet(
  BLOCKAID_BARRED_DEDUPE_TTL_MS,
  BLOCKAID_BARRED_DEDUPE_MAX_KEYS
);

const BPS_PER_UNIT = 10_000;
// Split searches re-run without the paths that under-delivered, before the
// request answers no-route.
const UNDER_DELIVERY_RESEARCH_ROUNDS = 2;
// Simulations a request may spend on the 100% single-path candidates of the
// legs of splits that under-delivered when no single path was blamed. Each
// one runs in sequence on the request path, so this is a hard per-request
// bound rather than a tunable.
const UNDER_DELIVERY_LEG_PROBE_MAX_SIMS = 3;
const MS_PER_SECOND = 1_000;

/** What one pass of candidate simulations found */
type SimulatedCandidates = {
  bestQuote: QuoteSplit | undefined;
  // False when bestQuote is the all-failed fallback or there is none
  simulationPassed: boolean;
  unviableRouteStrings: string[];
  // Pool paths of single-path candidates rejected for under-delivery
  underDeliveredPoolPathKeys: string[];
  // `routeStringForQuoteSplit` ids of every candidate rejected for it
  underDeliveredCandidateIds: string[];
  underDeliveryRejected: boolean;
  simulationAttempts: number;
};

/** Split cap for quotes into a transfer-locked token (`applySingleRouteForLockedOutput`). */
const LOCKED_OUTPUT_MAX_SPLITS = 1;
const FRESH_CONTRIBUTION_LOW_BPS = 50n;
const FRESH_CONTRIBUTION_HIGH_BPS = 500n;

type CachedRoutesStatus = 'hit' | 'hitWithDiscovery' | 'miss';

export class UniRouteBL implements IUniRoutedBL {
  // Config-derived internal state (same pattern as QuoteBestSplitFinder's
  // bounded-growth flag), not an injected dependency.
  private readonly blockNumberCache: BlockNumberCache;

  constructor(
    private readonly serviceConfig: IUniRouteServiceConfig,
    private readonly redisCache: IRedisCache<string, string>,
    private readonly chainRepository: IChainRepository,
    private readonly poolDiscoverer: IPoolDiscoverer<UniPoolInfo>,
    private readonly freshPoolDetailsWrapper: IFreshPoolDetailsWrapper,
    private readonly tokenHandler: ITokenHandler,
    private readonly quoteFetcher: IQuoteFetcher,
    private readonly quoteSelector: IQuoteSelector,
    private readonly routeQuoteAllocator: IRouteQuoteAllocator<Pool>,
    private readonly gasEstimateProvider: IGasEstimateProvider,
    private readonly gasConverter: IGasConverter,
    private readonly routeRepository: IRoutesRepository,
    private readonly cachedRoutesRepository: ICachedRoutesRepository,
    private readonly noRouteCacheRepository: INoRouteCacheRepository,
    private readonly quoteStrategy: IQuoteStrategy,
    private readonly simulator: ISimulator,
    private readonly quoteRequestValidator: IQuoteRequestValidator,
    private readonly tokenProvider: ITokenProvider,
    private readonly rpcProviderMap: Map<ChainId, JsonRpcProvider>,
    private readonly stateOverrideResolver: StateOverrideResolver,
    private readonly chainFeatures: IChainFeatures,
    private readonly erc4626WrapperRegistry?: Erc4626WrapperRegistrySource,
    private readonly poolTransferProbe?: IPoolTransferProbe
  ) {
    this.blockNumberCache = new BlockNumberCache(
      serviceConfig.BlockNumberCache.TtlMs,
      serviceConfig.BlockNumberCache.TtlMsByChain
    );
  }

  /**
   * Token Pair Journey Through UniRoute System
   * =======================================================
   *
   * Input: TokenIn/TokenOut pair + Amount + TradeType + QuoteType + ChainId
   *
   * CACHED ROUTES CHECK (Fast Quote Type)
   * ------------------------------------
   * [Input] ---[Cache Check]---> Cache Hit:  Use cached routes, skip to quote finding
   *                              Cache Miss: Continue with route discovery
   *
   *                              Cache contains:
   *                              - Previously discovered best routes
   *                              - For same token pair and chainId
   *                              - For same protocols
   *                              - Within expiry window
   *
   *                              For detailed implementation see:
   *                              CachedRoutesRepository class
   *                              - Redis sorted sets for storage
   *                              - Async route refresh mechanism (FRESH quote type)
   *                              - Pool state sanitization
   *
   * 1. POOL DISCOVERY & ROUTE CREATION (Skip if cache hit)
   * ----------------------------------------------------
   * TokenIn ----[Pool Discovery]----> [Pool1, Pool2, Pool3, ...]
   *   |
   * TokenOut                          Each pool contains:
   *                                   - Protocol (V2/V3/V4)
   *                                   - Liquidity/Reserves
   *                                   - Tokens & Decimals
   *                                   - Fee tiers (V3/V4)
   *
   *                                   ⬇
   *
   *                                   [Route1]: Pool1 -> Pool2
   *                                   [Route2]: Pool3
   *                                   [Route3]: Pool1 -> Pool4 -> Pool5
   *
   *                                   RouteBasic[] objects with:
   *                                   - Path of pools
   *                                   - Protocol per pool
   *                                   - Token pairs per hop
   *
   * 2. QUOTE FINDING STRATEGY
   * ------------------------
   * [Routes] ---[Strategy]---> Best Quote
   *
   *                            The provided strategy handles:
   *                            - Route splitting and combinations
   *                            - Quote fetching
   *                            - Gas use estimation
   *                            - Quote stitching
   *                            - Top candidate (split) routes selection
   *
   *                            See individual strategy implementations for details
   *                            on their specific quote finding approaches.
   *
   * 3. GAS ADJUSTED QUOTE AMOUNT ESTIMATION & QUOTE SELECTION
   * --------------------------------
   * Gas adjusted quote estimation and best quote selection
   * from the optimized set of route combinations.
   *
   * 4. SIMULATION & VALIDATION
   * -------------------------
   * [Best Quotes] ---[Simulation]---> Valid Quote
   *
   *                            Simulation process:
   *                            - Attempts to simulate each quote in order
   *                            - Validates transaction execution
   *                            - Updates gas estimates
   *                            - Returns first successful simulation
   *                            - Falls back to next quote if simulation fails
   *
   * 5. CACHE UPDATE
   * --------------
   * Best QuoteSplit:                Cache Updates:
   * [Route1_75% + Route2_25%] -->   Route1 cached independently
   *                                  Route2 cached independently
   *
   *                                  Each route is cached separately
   *                                  regardless of its % in the split,
   *                                  allowing future reuse in different
   *                                  combinations
   *
   * Output: QuoteResponse with best route(s), amounts, and gas estimates
   */
  async quote(
    ctx: Context,
    request: QuoteRequest,
    options?: QuoteOptions
  ): Promise<QuoteResponse> {
    // Validate request inputs
    const invalidRequestResponse =
      await this.quoteRequestValidator.validateInputs(request, ctx);
    if (invalidRequestResponse) {
      return invalidRequestResponse;
    }

    const quoteCallStartTime = Date.now();

    // When a caller waits, the route timeout bounds the request; off the
    // request path (refresh workers) the search runs to completion.
    const routingDeadlineMs =
      options?.abortSignal === undefined
        ? undefined
        : quoteCallStartTime +
          this.serviceConfig.Lambda.TimeoutSeconds * MS_PER_SECOND;

    const emitCallMetrics = async (tags: string[]) => {
      await ctx.metrics.count(buildMetricKey('Call'), 1, {tags});
      await ctx.metrics.dist(
        buildMetricKey('Latency.dist'),
        Date.now() - quoteCallStartTime,
        {tags}
      );
    };

    const parsed = await this.parseQuoteRequest(ctx, request, options);
    const {
      chain,
      tradeType,
      originalAmountIn,
      quoteType,
      hooksOptions,
      forceMixed,
      protocols,
      experiment,
      nsCtx,
      erc4626Snapshot,
      namespaceLogFields,
      debugLogs,
      includeRouteCandidates,
      portionBips,
      portionRecipient,
      requestBlockNumber,
      priorityFeePerGasWei,
      requestSource,
      universalRouterSwapsteps,
    } = parsed;
    let amountIn = originalAmountIn;
    const metricTags = [
      `quoteservice:${this.serviceConfig.QuoteService}`,
      `chain:${ChainId[chain.chainId]}`,
      `tradeType:${tradeType}`,
      `quoteType:${quoteType}`,
      `protocols:${protocols.sort().join('_').toLowerCase()}`,
      `strategy:${this.quoteStrategy.name()}`,
      `hooksOptions:${hooksOptions}`,
      `requestSource:${sanitizeRequestSourceTag(requestSource)}`,
    ];

    await ctx.metrics.count(buildMetricKey('QuoteRequest.Experiment'), 1, {
      tags: [`experiment:${experiment ?? 'none'}`],
    });

    // Log for debugging token usage spikes
    ctx.logger.info('Quote request parsed', {
      quoteService: this.serviceConfig.QuoteService,
      chain: ChainId[chain.chainId],
      tokenIn: request.tokenInAddress,
      tokenOut: request.tokenOutAddress,
      amount: request.amount,
      tradeType,
      quoteType,
      protocols: protocols.sort().join(',').toLowerCase(),
      hooksOptions,
      ...namespaceLogFields,
      hasExternalProtocols: isExternalProtocol(protocols),
      experiment,
      testAggHooks: options?.testAggHooks,
      requestSource,
      forceMixed,
      portionBips,
      universalRouterVersion: options?.universalRouterVersion,
      priorityFeePerGasWei: request.priorityFeePerGasWei,
    });

    try {
      const {
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tokensInfo,
        blockNumber,
        gasPrice,
      } = await this.fetchRequestData(
        ctx,
        chain,
        request,
        requestBlockNumber,
        metricTags
      );
      const underDeliveryCheckBlock = this.underDeliveryCheckBlock(
        ctx,
        chain.chainId,
        request,
        requestBlockNumber,
        blockNumber
      );

      const {fotInDirectSwap, externalTransferFailedInDirectSwap} =
        detectFotInDirectSwap(
          tokensInfo,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo
        );

      // FOT tokens are not supported for EXACT_OUT trades. Fee-on-transfer tokens
      // take a percentage during each transfer, making exact output guarantees impossible.
      if (fotInDirectSwap && tradeType === TradeType.ExactOut) {
        metricTags.push(`status:${QuoteStatus.NoRoute}`);
        metricTags.push('reason:fot_exact_out');
        await emitCallMetrics(metricTags);
        return create(QuoteResponseSchema, {
          error: {
            code: 400,
            message: 'FOT tokens are not supported for EXACT_OUT trade type',
            data: quoteErrorData(QuoteErrorReason.FOT_EXACT_OUT),
          },
          hitsCachedRoutes: false,
        });
      }

      if (
        tradeType === TradeType.ExactOut &&
        erc4626Snapshot &&
        (erc4626Snapshot.getByXStock(
          tokenInCurrencyInfo.wrappedAddress.toString()
        ) ||
          erc4626Snapshot.getByXStock(
            tokenOutCurrencyInfo.wrappedAddress.toString()
          ))
      ) {
        metricTags.push(`status:${QuoteStatus.NoRoute}`);
        metricTags.push('reason:xstock_exact_out');
        await emitCallMetrics(metricTags);
        return create(QuoteResponseSchema, {
          error: {
            code: 400,
            message: 'xStock tokens are not supported for EXACT_OUT trade type',
            data: quoteErrorData(QuoteErrorReason.XSTOCK_EXACT_OUT),
          },
          hitsCachedRoutes: false,
        });
      }

      // Resolve client-supplied state overrides. The validator gates every
      // shape the resolver can throw on, so a non-zero failedCount in the
      // production path means validator ↔ resolver drift (server bug) —
      // fail fast with a 4xx so the drift surfaces immediately instead of
      // silently simulating against incomplete state.
      //
      // Post-resolve we also reject any bundle whose resolved entries
      // collide on the same (contract, slot), (contract, balance), or
      // (contract, code) write. The encoder applies last-wins, so a
      // duplicate is ambiguous from the client's perspective and would
      // either silently overwrite earlier intent or (for a same-value
      // no-op) cause the pre-sim guard to false-fallback to live RPC.
      // Failing fast at validation keeps both the simulator path and the
      // pre-sim guard simple.
      let resolvedStateOverrides: ResolvedStateOverride[] | undefined;
      if (request.stateOverrides.length > 0) {
        const result = await this.stateOverrideResolver.resolve(
          request.stateOverrides,
          chain.chainId,
          ctx
        );
        if (result.failedCount > 0) {
          metricTags.push(`status:${QuoteStatus.NoRoute}`);
          metricTags.push('reason:state_override_resolve_failed');
          await emitCallMetrics(metricTags);
          return create(QuoteResponseSchema, {
            error: {
              code: 400,
              message: `${result.failedCount} state override(s) could not be resolved; check STATE_OVERRIDE_NOT_APPLIED logs for per-entry detail`,
              data: quoteErrorData(
                QuoteErrorReason.STATE_OVERRIDE_RESOLVE_FAILED
              ),
            },
            hitsCachedRoutes: false,
          });
        }
        const collision = detectDuplicateResolvedWrites(result.resolved);
        if (collision) {
          metricTags.push(`status:${QuoteStatus.NoRoute}`);
          metricTags.push('reason:state_override_duplicate_write');
          await emitCallMetrics(metricTags);
          return create(QuoteResponseSchema, {
            error: {
              code: 400,
              message: `Duplicate state override write at ${collision}; each (contract, slot/balance/code) target must be written by at most one entry`,
              data: quoteErrorData(
                QuoteErrorReason.STATE_OVERRIDE_DUPLICATE_WRITE
              ),
            },
            hitsCachedRoutes: false,
          });
        }
        resolvedStateOverrides = result.resolved;
        if (resolvedStateOverrides.length > 0) {
          await ctx.metrics.count(
            'SimulationStateOverridesApplied',
            resolvedStateOverrides.length,
            {
              tags: [`chain:${chain.chainId}`],
            }
          );
        }
      }

      // Do portion adjustments if needed for ExactOut.
      // In swapsteps mode Trading owns the fee math and will pass a flat fee
      // to `encodeSwaps`, so UniRoute leaves `amountIn` raw and routes the
      // unmodified user-requested amount.
      if (tradeType === TradeType.ExactOut && !universalRouterSwapsteps) {
        const portionAmount = getPortionAmount(
          fotInDirectSwap,
          externalTransferFailedInDirectSwap,
          amountIn,
          portionBips,
          portionRecipient
        );
        amountIn += portionAmount;
      }

      const {usdAmount, usdBucket} = computeUsdBucket(
        chain.chainId,
        amountIn,
        tradeType,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tokensInfo
      );

      metricTags.push(`bucket:${usdBucket}`);
      ctx.logger.debug('Calculated USD amount and bucket', {
        amountIn: amountIn.toString(),
        usdAmount,
        usdBucket,
        tokenIn: tokenInCurrencyInfo.wrappedAddress.toString(),
        tokenOut: tokenOutCurrencyInfo.wrappedAddress.toString(),
      });

      // Check caches: no-route negative cache and route cache in parallel.
      const shouldCheckCache =
        (onlyUniswapProtocolsIncludedAndMixed(protocols) ||
          (allUniswapAndSomeExternalProtocolsAndMixed(protocols) &&
            this.serviceConfig.CachedRoutes.AggHooksReadEnabled)) &&
        hooksOptions === HooksOptions.HOOKS_INCLUSIVE &&
        this.serviceConfig.CachedRoutes.Enabled &&
        (!isNamespaceActive(nsCtx, CacheNamespaceName.Erc4626WrapperHooks) ||
          this.serviceConfig.CachedRoutes.Erc4626WrapperHooksReadEnabled);

      let routes: RouteBasic<Pool>[] = [];
      let usedCachedRoutes = false;
      const hitDiscoveryEnabled =
        quoteType === QuoteType.Fast &&
        shouldCheckCache &&
        this.isHitDiscoveryEnabledForChain(chain.chainId);
      // Keep cached instances separate until fresh routes have been capped.
      const cachedRouteInstances = new Set<RouteBasic<Pool>>();
      let appendedCachedPoolPathKeys = new Set<string>();
      // Provenance: every cached route read on this request, including ones
      // dropped for the agg-hook rule or re-found by fresh. Used to judge
      // whether a winner's contribution actually came from fresh discovery.
      const allCachedPoolPathKeys = new Set<string>();
      // Tracks whether the cache read itself returned routes, independent of
      // whether any of them ended up appended, so FreshContribution still
      // gets a comparison on a full-overlap hit.
      let cacheReadReturnedRoutes = false;
      // Owed exactly once when fresh discovery produced the union 'routes'
      // sub-outcome, regardless of whether the hit ultimately counts as a
      // cache hit. Consumed at the
      // forceMixed no-route early return or after the quote pipeline runs.
      let pendingRoutesOutcome: string | undefined;
      const fetchFresh = () =>
        this.fetchFreshRoutes(
          ctx,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          protocols,
          tradeType,
          fotInDirectSwap,
          hooksOptions,
          nsCtx,
          options?.testAggHooks,
          metricTags
        );
      const chainTag = `chain:${ChainId[chain.chainId]}`;
      const countHitDiscovery = (resultTag: string, status: string) => {
        void ctx.metrics
          .count(buildMetricKey('CachedRoutes.HitDiscovery'), 1, {
            tags: [chainTag, status, resultTag],
          })
          .catch(() => undefined);
      };
      let freshStartTime = 0;
      let freshSettlement:
        | Promise<
            PromiseSettledResult<Awaited<ReturnType<typeof fetchFresh>>>[]
          >
        | undefined;
      let freshLatencyMs: number | undefined;
      const startFresh = () => {
        freshStartTime = Date.now();
        freshSettlement = Promise.allSettled([fetchFresh()]);
        void freshSettlement.then(() => {
          freshLatencyMs = Date.now() - freshStartTime;
        });
      };
      let degradedDiscovery = false;
      if (quoteType === QuoteType.Fast && shouldCheckCache) {
        const cacheResult = await this.tryReadAndShortCircuitCache(
          ctx,
          request,
          options,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          tradeType,
          amountIn,
          usdBucket,
          quoteType,
          protocols,
          nsCtx,
          metricTags,
          hitDiscoveryEnabled ? startFresh : undefined
        );
        if ('shortCircuit' in cacheResult) {
          await emitCallMetrics(metricTags);
          return cacheResult.shortCircuit;
        }
        if (hitDiscoveryEnabled && !freshSettlement) {
          // The cliff path starts fresh before returning routes.
          // Guard a future caller that returns routes without starting it.
          startFresh();
        }
        if (hitDiscoveryEnabled && freshSettlement) {
          const [freshResult] = await freshSettlement;
          const cached = cacheResult.routes;
          if (cached.length === 0) {
            if (freshResult.status === 'rejected') throw freshResult.reason;
            routes = freshResult.value.routes;
            degradedDiscovery = freshResult.value.degradedReasons.length > 0;
          } else {
            cacheReadReturnedRoutes = true;
            // Filled before any de-dupe or agg-hook exclusion below, so a
            // winner that fresh also found is still provenance-cached.
            for (const route of cached) {
              allCachedPoolPathKeys.add(route.poolPathKey());
            }
            if (freshResult.status === 'rejected') {
              countHitDiscovery('reason:discovery_error', 'status:failure');
              const error = freshResult.reason;
              ctx.logger.warn('Fresh discovery failed on cache hit', {
                chainId: chain.chainId,
                errorName: error instanceof Error ? error.name : 'Unknown',
              });
              throw error;
            }
            const fresh = freshResult.value;
            degradedDiscovery = fresh.degradedReasons.length > 0;
            if (fresh.degradedReasons.length > 0 && fresh.routes.length === 0) {
              countHitDiscovery('reason:discovery_degraded', 'status:failure');
              routes = fresh.routes;
              usedCachedRoutes = false;
            } else if (fresh.routes.length === 0) {
              routes = cached;
              usedCachedRoutes = true;
              for (const route of cached) {
                cachedRouteInstances.add(route);
              }
              countHitDiscovery('outcome:empty', 'status:success');
            } else {
              pendingRoutesOutcome =
                fresh.degradedReasons.length > 0
                  ? 'outcome:routes_degraded'
                  : 'outcome:routes';
              // Aggregator-hook cached paths are excluded from the append so
              // they never ride the cap's agg-hook budget; the clean-empty
              // branch above has no fresh set to partition against and keeps
              // them. Both branches are bounded in capRoutesAndObserve.
              const cachedCandidates = cached.filter(
                route => routeUsesAggHook(route, chain.chainId) === false
              );
              for (const route of cachedCandidates) {
                cachedRouteInstances.add(route);
              }
              routes = [...fresh.routes, ...cachedCandidates];
              usedCachedRoutes = cachedCandidates.length > 0;
            }
            if (usedCachedRoutes) {
              // Kept as its own statement: chaining `.catch` makes the
              // formatter wrap `ctx.metrics` and `.dist(` onto separate lines,
              // which the `verify-dist-metric-coverage` matcher cannot see.
              const hitDiscoveryLatencyDist = ctx.metrics.dist(
                buildMetricKey('CachedRoutes.HitDiscovery.Latency.dist'),
                freshLatencyMs ?? Date.now() - freshStartTime,
                {tags: [chainTag]}
              );
              void hitDiscoveryLatencyDist.catch(() => undefined);
            }
          }
        } else {
          routes = cacheResult.routes;
          usedCachedRoutes = cacheResult.usedCachedRoutes;
        }
      }
      if (!hitDiscoveryEnabled && routes.length === 0) {
        const fresh = await fetchFresh();
        routes = fresh.routes;
        degradedDiscovery = fresh.degradedReasons.length > 0;
      }

      const cachedRoutesStatus: CachedRoutesStatus = usedCachedRoutes
        ? hitDiscoveryEnabled
          ? 'hitWithDiscovery'
          : 'hit'
        : 'miss';
      metricTags.push(`cachedRoutesStatus:${cachedRoutesStatus}`);

      const baseEffectiveConfig = this.selectEffectiveConfig(protocols);
      const effectiveConfig = this.applySingleRouteForLockedOutput(
        this.applyRequestRoutingTimeBudget(
          baseEffectiveConfig,
          request.maxRoutingTimeMs
        ),
        chain.chainId,
        tokenOutCurrencyInfo
      );
      // Budget-capped gets its own tag value so a cache-hit quote with a
      // caller budget doesn't start reading as `reduced`.
      const routeFinderConfigTag =
        effectiveConfig !== baseEffectiveConfig
          ? 'budget_capped'
          : baseEffectiveConfig !== this.serviceConfig
            ? 'reduced'
            : 'original';

      const routesBeforeValidityFilters = routes.length;
      // True only when the union 'routes' outcome handed at least one fresh
      // route to the filters below — a clean-empty hit is all-cached by
      // construction and must never trip the FreshFilteredOut signal.
      const hadFreshRouteBeforeValidityFilters = routes.some(
        route => cachedRouteInstances.has(route) === false
      );
      const validRoutes = await this.filterInvalidRoutes(
        ctx,
        routes,
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        metricTags
      );
      routes = validRoutes.routes;
      let settleBeforeSwapRoutesDropped = validRoutes.settleBeforeSwapDropped;
      const routesAfterValidityFilters = routes.length;

      // The fresh-discovery fallback above keys on the pre-filter route
      // count, so a cached read whose routes are all invalid for this
      // request's shape (e.g. the dual-key read serving a wrapped-input
      // wrap route to a native-input request) skips discovery and then
      // empties here, 404ing a pair that has routable liquidity
      // (ROUTE-1695). Re-run discovery through the same validity filter,
      // and treat the request as a cache miss downstream — the routes in
      // play are fresh, and (in async mode) the cache-write path must not
      // skip persisting them as a double-write.
      if (!hitDiscoveryEnabled && routes.length === 0 && usedCachedRoutes) {
        usedCachedRoutes = false;
        await ctx.metrics.count(
          buildMetricKey('CachedRoutes.AllInvalidFreshFallback'),
          1,
          {tags: metricTags}
        );
        const fresh = await this.fetchFreshRoutes(
          ctx,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          protocols,
          tradeType,
          fotInDirectSwap,
          hooksOptions,
          nsCtx,
          options?.testAggHooks,
          metricTags
        );
        degradedDiscovery = fresh.degradedReasons.length > 0;
        const validFreshRoutes = await this.filterInvalidRoutes(
          ctx,
          fresh.routes,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          tradeType,
          metricTags
        );
        routes = validFreshRoutes.routes;
        settleBeforeSwapRoutesDropped +=
          validFreshRoutes.settleBeforeSwapDropped;
      }

      if (routes.length === 0 && settleBeforeSwapRoutesDropped > 0) {
        ctx.logger.warn(
          'ExactOut settle-before-swap hook filter left no routes',
          {
            chainId: chain.chainId,
            tradeType,
            routesDropped: settleBeforeSwapRoutesDropped,
          }
        );
      }

      const shapeFiltered = await this.applyRequestShapeRouteFilters(
        ctx,
        chain,
        routes,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        tokensInfo,
        erc4626Snapshot
      );
      routes = shapeFiltered.routes;
      const {routesAfterErc4626Filter, routesAfterFotIntermediaryFilter} =
        shapeFiltered;

      // A cached route through a Blockaid-flagged intermediary would be
      // dropped again on every read and hold a slot a clean route could take,
      // so it leaves the cache now rather than at the key's next rewrite.
      if (
        usedCachedRoutes &&
        shouldCheckCache &&
        shapeFiltered.blockaidFlaggedRoutes.length > 0
      ) {
        // Not awaited: the quote does not need the cache cleaned first, and
        // evictCachedRoutes counts and logs its own failures, never throws.
        void this.cachedRoutesRepository
          .evictCachedRoutes(
            nsCtx,
            chain.chainId,
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            tradeType,
            amountIn,
            usdBucket,
            protocols,
            new Set(
              shapeFiltered.blockaidFlaggedRoutes.map(route =>
                route.poolPathKey()
              )
            ),
            CachedRouteEvictionCause.BlockaidFlaggedIntermediary,
            ctx
          )
          .catch(() => undefined);
      }

      // The all-invalid fallback above runs before these request-shape
      // filters, so a cached-only read whose every route they drop (each
      // through a Blockaid-flagged or fee-on-transfer intermediary, say) would
      // 404 a pair fresh discovery can route. Re-run discovery through both
      // filter stages and treat the request as a cache miss downstream.
      if (
        !hitDiscoveryEnabled &&
        usedCachedRoutes &&
        routes.length === 0 &&
        routesAfterValidityFilters > 0
      ) {
        usedCachedRoutes = false;
        void ctx.metrics
          .count(
            buildMetricKey('CachedRoutes.AllShapeFilteredFreshFallback'),
            1,
            {
              tags: [chainTag],
            }
          )
          .catch(() => undefined);
        const fresh = await fetchFresh();
        degradedDiscovery = fresh.degradedReasons.length > 0;
        const validFreshRoutes = await this.filterInvalidRoutes(
          ctx,
          fresh.routes,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          tradeType,
          metricTags
        );
        settleBeforeSwapRoutesDropped +=
          validFreshRoutes.settleBeforeSwapDropped;
        routes = (
          await this.applyRequestShapeRouteFilters(
            ctx,
            chain,
            validFreshRoutes.routes,
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            tradeType,
            tokensInfo,
            erc4626Snapshot
          )
        ).routes;
      }
      const routesAfterExactOutWrapperHookFilter = routes.length;

      if (forceMixed) {
        const forceMixedResult = this.enforceForceMixed(
          ctx,
          request,
          routes,
          debugLogs,
          usedCachedRoutes,
          usdBucket
        );
        if (forceMixedResult.forceMixedNoRouteResponse) {
          if (pendingRoutesOutcome) {
            countHitDiscovery(pendingRoutesOutcome, 'status:success');
          }
          metricTags.push(`status:${QuoteStatus.NoRoute}`);
          metricTags.push('reason:force_mixed_no_route');
          await emitCallMetrics(metricTags);
          return forceMixedResult.forceMixedNoRouteResponse;
        }
        routes = forceMixedResult.routes;
      }
      const routesAfterForceMixed = routes.length;

      // Signal (without failing the request — the filters are request-shape
      // rules a miss applies too) when the request-shape filters above
      // stripped every fresh route from a union hit, leaving only cached
      // routes with no indication that fresh discovery's contribution was
      // silently discarded rather than genuinely absent.
      if (
        cachedRoutesStatus === 'hitWithDiscovery' &&
        hadFreshRouteBeforeValidityFilters &&
        routes.length > 0 &&
        routes.every(route => cachedRouteInstances.has(route))
      ) {
        void ctx.metrics
          .count(buildMetricKey('CachedRoutes.FreshFilteredOut'), 1, {
            tags: [chainTag, TAG_STATUS_FAILURE, 'reason:validity_filters'],
          })
          .catch(() => undefined);
        ctx.logger.warn(
          'Validity filters removed every fresh route on cache hit',
          {
            chainId: chain.chainId,
            routesBeforeValidityFilters,
            routesAfterValidityFilters,
            routesAfterErc4626Filter,
            routesAfterFotIntermediaryFilter,
            routesAfterExactOutWrapperHookFilter,
            routesAfterForceMixed,
          }
        );
      }

      const cappedRoutes = await this.capRoutesAndObserve(
        ctx,
        chain,
        tradeType,
        quoteType,
        hooksOptions,
        protocols,
        options?.testAggHooks,
        routes,
        effectiveConfig,
        routeFinderConfigTag,
        cachedRouteInstances,
        cachedRoutesStatus
      );
      routes = cappedRoutes.routes;
      appendedCachedPoolPathKeys = cappedRoutes.appendedCachedPoolPathKeys;

      // Do some logging
      ctx.logger.debug(`Routes (${routes.length})`, {
        v2Routes: routes
          .filter(r => r.protocol === Protocol.V2)
          .map(r => r.toString()),
        v3Routes: routes
          .filter(r => r.protocol === Protocol.V3)
          .map(r => r.toString()),
        v4Routes: routes
          .filter(r => r.protocol === Protocol.V4)
          .map(r => r.toString()),
        mixedRoutes: routes
          .filter(r => r.protocol === Protocol.MIXED)
          .map(r => r.toString()),
      });

      const quotePipelineResult = await this.runQuotePipeline(
        ctx,
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        amountIn,
        tradeType,
        protocols,
        effectiveConfig,
        routes,
        tokensInfo,
        request,
        options,
        metricTags,
        requestBlockNumber,
        gasPrice,
        resolvedStateOverrides,
        priorityFeePerGasWei,
        underDeliveryCheckBlock,
        routingDeadlineMs,
        erc4626Snapshot?.hookCodeOverrides
      );
      let {bestQuoteCandidates, bestQuote, incompleteSearch} =
        quotePipelineResult;
      let {unviableRouteStrings, searchAbandoned} = quotePipelineResult;
      const {
        underDeliveredRoutePoolPathKeys,
        underDeliveryRejected,
        droppedRoutes,
        droppedRoutePoolPathKeys,
        quotedRoutePoolPathKeys,
      } = quotePipelineResult;

      if (pendingRoutesOutcome) {
        const winnerIsAppendedOnly =
          bestQuote !== undefined &&
          this.isAllCachedQuoteSplit(bestQuote, appendedCachedPoolPathKeys);
        const freshRouteKeys = new Set(
          routes
            .filter(
              route => !appendedCachedPoolPathKeys.has(route.poolPathKey())
            )
            .map(route => route.poolPathKey())
        );
        const freshRouteDropped = droppedRoutePoolPathKeys.some(key =>
          freshRouteKeys.has(key)
        );
        const freshRouteQuoted = quotedRoutePoolPathKeys.some(key =>
          freshRouteKeys.has(key)
        );
        if (winnerIsAppendedOnly && freshRouteDropped && !freshRouteQuoted) {
          countHitDiscovery('reason:quote_degraded', 'status:failure');
          ctx.logger.warn(
            'Quote fetch dropped every fresh route that could have quoted on cache hit',
            {chainId: chain.chainId, droppedRoutes}
          );
          incompleteSearch = true;
          bestQuote = undefined;
          bestQuoteCandidates = [];
          usedCachedRoutes = false;
          pendingRoutesOutcome = undefined;
        }
        if (freshRouteDropped && freshRouteQuoted) {
          void ctx.metrics
            .count(buildMetricKey('CachedRoutes.HitDiscovery.PartialDrop'), 1, {
              // `winner:cached` is the residual a dashboard watches: a weak
              // fresh survivor kept the request alive while better fresh
              // routes dropped and a cached route won.
              tags: [
                chainTag,
                TAG_STATUS_FAILURE,
                'reason:dropped_routes',
                `winner:${winnerIsAppendedOnly ? 'cached' : 'fresh'}`,
              ],
            })
            .catch(() => undefined);
        }
        if (pendingRoutesOutcome) {
          countHitDiscovery(pendingRoutesOutcome, 'status:success');
        }
      }

      if (hitDiscoveryEnabled && cacheReadReturnedRoutes && !incompleteSearch) {
        this.countFreshContribution(
          ctx,
          chain.chainId,
          tradeType,
          bestQuoteCandidates,
          bestQuote,
          allCachedPoolPathKeys
        );
      }

      if (underDeliveredRoutePoolPathKeys.length > 0 && shouldCheckCache) {
        await this.cachedRoutesRepository.evictCachedRoutes(
          nsCtx,
          chain.chainId,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          tradeType,
          amountIn,
          usdBucket,
          protocols,
          new Set(underDeliveredRoutePoolPathKeys),
          CachedRouteEvictionCause.UnderDelivery,
          ctx
        );
      }
      // A cached route set whose every candidate under-delivered says
      // nothing about the pair's fresh routes, so search them instead of
      // answering no-route.
      if (
        bestQuote === undefined &&
        underDeliveryRejected &&
        usedCachedRoutes &&
        (cachedRoutesStatus === 'hit' ||
          routes.every(route => cachedRouteInstances.has(route)))
      ) {
        ctx.logger.warn(
          'Every cached candidate under-delivered; searching fresh routes',
          {chainId: chain.chainId, underDeliveredRoutePoolPathKeys}
        );
        const countFreshSearch = (statusTags: string[]) => {
          void ctx.metrics
            .count(buildMetricKey('CachedRoutes.UnderDeliveryFreshSearch'), 1, {
              tags: [chainTag, ...statusTags],
            })
            .catch(() => undefined);
        };
        try {
          const excludedPoolPathKeys = new Set(underDeliveredRoutePoolPathKeys);
          const fresh = await fetchFresh();
          degradedDiscovery = fresh.degradedReasons.length > 0;
          const validFreshRoutes = await this.filterInvalidRoutes(
            ctx,
            fresh.routes.filter(
              route => !excludedPoolPathKeys.has(route.poolPathKey())
            ),
            chain,
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            tradeType,
            metricTags
          );
          let freshRoutes = (
            await this.applyRequestShapeRouteFilters(
              ctx,
              chain,
              validFreshRoutes.routes,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              tradeType,
              tokensInfo,
              erc4626Snapshot
            )
          ).routes;
          if (forceMixed) {
            const forceMixedResult = this.enforceForceMixed(
              ctx,
              request,
              freshRoutes,
              debugLogs,
              false,
              usdBucket
            );
            freshRoutes = forceMixedResult.forceMixedNoRouteResponse
              ? []
              : forceMixedResult.routes;
          }
          routes = (
            await this.capRoutesAndObserve(
              ctx,
              chain,
              tradeType,
              quoteType,
              hooksOptions,
              protocols,
              options?.testAggHooks,
              freshRoutes,
              effectiveConfig,
              routeFinderConfigTag,
              new Set(),
              'miss'
            )
          ).routes;
          usedCachedRoutes = false;
          const freshPipelineResult = await this.runQuotePipeline(
            ctx,
            chain,
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            amountIn,
            tradeType,
            protocols,
            effectiveConfig,
            routes,
            tokensInfo,
            request,
            options,
            metricTags,
            requestBlockNumber,
            gasPrice,
            resolvedStateOverrides,
            priorityFeePerGasWei,
            underDeliveryCheckBlock,
            routingDeadlineMs,
            erc4626Snapshot?.hookCodeOverrides
          );
          ({bestQuoteCandidates, bestQuote, incompleteSearch, searchAbandoned} =
            freshPipelineResult);
          unviableRouteStrings = [
            ...unviableRouteStrings,
            ...freshPipelineResult.unviableRouteStrings,
          ];
          if (freshPipelineResult.underDeliveredRoutePoolPathKeys.length > 0) {
            await this.cachedRoutesRepository.evictCachedRoutes(
              nsCtx,
              chain.chainId,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              tradeType,
              amountIn,
              usdBucket,
              protocols,
              new Set(freshPipelineResult.underDeliveredRoutePoolPathKeys),
              CachedRouteEvictionCause.UnderDelivery,
              ctx
            );
          }
        } catch (error) {
          countFreshSearch([TAG_STATUS_FAILURE, 'reason:quote_error']);
          throw error;
        }
        countFreshSearch(
          bestQuote !== undefined
            ? [TAG_STATUS_SUCCESS]
            : [
                TAG_STATUS_FAILURE,
                incompleteSearch
                  ? 'reason:incomplete_search'
                  : 'reason:no_route',
              ]
        );
      }

      let status = QuoteStatus.Pending;
      if (bestQuote) {
        ctx.logger.debug('Best quote:', {
          route: bestQuote.quotes.map(q => ({
            routeString: q.route.toString(),
            amount: q.amount.toString(),
          })),
        });
        status = QuoteStatus.Success;

        await this.emitExperimentHookMatchMetric(
          ctx,
          chain,
          bestQuote,
          getActiveExperiment(nsCtx),
          metricTags
        );
        await this.emitAggHookLeakMetrics(
          ctx,
          chain,
          bestQuote,
          protocols,
          usedCachedRoutes,
          options,
          metricTags
        );
        await this.refreshBestQuotePoolDetailsIfNeeded(
          ctx,
          chain,
          bestQuote,
          metricTags,
          requestBlockNumber
        );
      } else {
        status = QuoteStatus.NoRoute;
      }

      // Report metrics
      metricTags.push(`status:${status}`);
      metricTags.push(
        `simulationStatus:${bestQuote?.simulationResult?.status}`
      );
      metricTags.push(`routeFinderConfig:${routeFinderConfigTag}`);
      await emitCallMetrics(metricTags);

      await this.writeCachesIfAsync(
        status,
        bestQuote,
        ctx,
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        amountIn,
        usdBucket,
        usdAmount,
        quoteType,
        hooksOptions,
        protocols,
        nsCtx,
        namespaceLogFields,
        usedCachedRoutes,
        shouldCheckCache,
        incompleteSearch,
        searchAbandoned,
        degradedDiscovery,
        underDeliveryRejected,
        underDeliveryCheckBlock !== undefined,
        options,
        metricTags
      );

      if (status === QuoteStatus.NoRoute) {
        return create(QuoteResponseSchema, {
          error: {
            code: 404,
            message: `No valid quotes found for pair ${request.tokenInAddress} -> ${request.tokenOutAddress}`,
            data: quoteErrorData(QuoteErrorReason.NO_ROUTE),
          },
          hitsCachedRoutes: usedCachedRoutes,
          usdBucket: usdBucket.toString(),
          debugInfo: debugLogs
            ? this.constructDebugInfo(routes, bestQuoteCandidates)
            : undefined,
        });
      }

      // Construct debugLogs if requested
      let debugInfo: DebugInfo | undefined;
      if (debugLogs) {
        debugInfo = this.constructDebugInfo(routes, bestQuoteCandidates);
      }

      const routeCandidates = includeRouteCandidates
        ? this.constructRouteCandidates(
            bestQuoteCandidates,
            tradeType,
            bestQuote!,
            unviableRouteStrings
          )
        : undefined;

      // Populate response
      return await this.populateQuoteResponse(
        ctx,
        blockNumber,
        amountIn,
        originalAmountIn,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        request.slippageTolerance,
        tradeType,
        bestQuote!,
        chain,
        usedCachedRoutes,
        fotInDirectSwap,
        externalTransferFailedInDirectSwap,
        usdBucket,
        portionBips,
        portionRecipient,
        debugInfo,
        universalRouterSwapsteps,
        options?.universalRouterVersion,
        routeCandidates
      );
    } catch (error) {
      // If request fails, log metric + request details for debugging purposes
      await ctx.metrics.count(buildMetricKey('UnhandledError'), 1, {
        tags: metricTags,
      });
      ctx.logger.error('Unhandled error in quote method', {
        error: error instanceof Error ? error.message : String(error),
        errorStack: error instanceof Error ? error.stack : undefined,
        // Only our own fetch error gets its cause unwrapped, and only in the
        // bounded form it defines. An arbitrary `cause` is not safe to log:
        // undici's is the socket error behind 'fetch failed', which names the
        // peer IP:port, and ethers' embeds whole request and response bodies.
        ...(error instanceof OnChainQuoteFetchError ? error.toLogFields() : {}),
        request: {
          tokenInChainId: request.tokenInChainId,
          tokenInAddress: request.tokenInAddress,
          tokenOutChainId: request.tokenOutChainId,
          tokenOutAddress: request.tokenOutAddress,
          amount: request.amount,
          tradeType: request.tradeType,
          quoteType: request.quoteType,
          protocols: request.protocols,
          hooksOptions: request.hooksOptions,
          slippageTolerance: request.slippageTolerance,
          portionBips: request.portionBips,
          portionRecipient: request.portionRecipient,
          debugLogs: request.debugLogs,
          recipient: request.recipient,
          simulateFromAddress: request.simulateFromAddress,
        },
      });
      throw error;
    }
  }

  /**
   * Parses a QuoteRequest + QuoteOptions into the derived values used
   * throughout quote(). Resolves the chain (the only async step) and
   * computes the cache-namespace context once per request.
   */
  private async parseQuoteRequest(
    ctx: Context,
    request: QuoteRequest,
    options?: QuoteOptions
  ) {
    const chain = await this.chainRepository.getChain(request.tokenInChainId)!;
    const tradeType = EnumUtils.stringToEnum(TradeType, request.tradeType);
    const originalAmountIn = BigInt(request.amount);
    const quoteType = EnumUtils.stringToEnum(QuoteType, request.quoteType);
    const hooksOptions = EnumUtils.stringToEnum(
      HooksOptions,
      request.hooksOptions ?? HooksOptions.HOOKS_INCLUSIVE
    );
    const forceMixed = request.forceMixed;
    const protocols = request.protocols
      .split(',')
      .map(p => EnumUtils.stringToEnum(Protocol, p));
    const experiment = options?.experiment;
    const erc4626Snapshot = this.erc4626WrapperRegistry
      ? await this.erc4626WrapperRegistry.getSnapshot(chain.chainId, ctx)
      : undefined;
    const nsCtx = resolveNamespaces({
      protocols,
      hooksOptions,
      experiment,
      tokenInAddress: request.tokenInAddress,
      tokenOutAddress: request.tokenOutAddress,
      chainId: chain.chainId,
      erc4626Snapshot,
    });
    const namespaceLogFields = namespaceFieldsForLogging(
      nsCtx.allowedNamespaces
    );
    return {
      chain,
      tradeType,
      originalAmountIn,
      quoteType,
      hooksOptions,
      forceMixed,
      protocols,
      experiment,
      nsCtx,
      erc4626Snapshot,
      namespaceLogFields,
      debugLogs: request.debugLogs,
      includeRouteCandidates: request.includeRouteCandidates === true,
      portionBips: request.portionBips,
      portionRecipient: request.portionRecipient,
      requestBlockNumber: request.blockNumber,
      priorityFeePerGasWei:
        request.priorityFeePerGasWei === undefined
          ? undefined
          : BigInt(request.priorityFeePerGasWei),
      requestSource: options?.requestSource?.toLowerCase() || 'unknown',
      universalRouterSwapsteps: options?.universalRouterSwapsteps === true,
    };
  }

  // eth_blockNumber for the quote, via the in-process TTL cache when the
  // chain's TTL > 0. The GetBlockNumber latency dist wraps the cache
  // lookup (hits fold in as ~0ms samples), while GetBlockNumber.Refresh
  // wraps only the real RPCs so provider latency stays observable once
  // hits dominate. The BlockNumberCache counter attributes hit/joined/miss
  // shares and, per house metric rules, counts failures with a reason tag
  // so a failing cohort is never invisible.
  private async getBlockNumber(
    chain: Chain,
    ctx: Context,
    rpcMetricTags: string[]
  ): Promise<number> {
    // Refresh-dist wrapping only when the cache is enabled for this chain:
    // passthrough mode must emit exactly the pre-cache metric set (a new
    // dist name emitting fleet-wide before its datadog-cloud allowlist
    // seeding is the #10501 gotcha).
    const rawFetch = () =>
      this.rpcProviderMap.get(chain.chainId)!.getBlockNumber();
    const fetch =
      this.blockNumberCache.ttlMsFor(chain.chainId) > 0
        ? () =>
            withLatencyMetric(
              'GetBlockNumber.Refresh',
              ctx,
              rpcMetricTags,
              rawFetch
            )
        : rawFetch;
    try {
      const {value, status} = await withLatencyMetric(
        'GetBlockNumber',
        ctx,
        rpcMetricTags,
        () => this.blockNumberCache.get(chain.chainId, fetch)
      );
      if (this.blockNumberCache.enabled) {
        await ctx.metrics.count(buildMetricKey('BlockNumberCache'), 1, {
          tags: [...rpcMetricTags, `status:${status}`],
        });
      }
      return value;
    } catch (error) {
      if (this.blockNumberCache.enabled) {
        await ctx.metrics.count(buildMetricKey('BlockNumberCache'), 1, {
          tags: [
            ...rpcMetricTags,
            'status:failure',
            `reason:${MetricFailureReason.RPC_ERROR}`,
          ],
        });
      }
      throw error;
    }
  }

  /**
   * Fetches the per-request data needed before route discovery: token
   * currency info (parallel), token metadata + block number + gas price
   * (parallel). Preserves the two-stage await pattern of the inline code.
   */
  private async fetchRequestData(
    ctx: Context,
    chain: Chain,
    request: QuoteRequest,
    requestBlockNumber: number | undefined,
    metricTags: string[]
  ) {
    // Start parallel token search operations
    const [tokenInCurrencyInfo, tokenOutCurrencyInfo] = await Promise.all([
      this.tokenProvider.searchForToken(chain, request.tokenInAddress, ctx),
      this.tokenProvider.searchForToken(chain, request.tokenOutAddress, ctx),
    ]);

    // Check if we need to fetch gasPrice based on chain and tokens
    const needToFetchGasPrice = needsGasPriceFetching(
      chain.chainId,
      tokenInCurrencyInfo.wrappedAddress.address,
      tokenOutCurrencyInfo.wrappedAddress.address
    );

    // Fetch tokens info and block number in parallel
    // Those are needed for fot detection, gas estimation and quote conversion to USD.
    const getTokensStartTime = Date.now();
    ctx.logger.debug('Starting getTokens and block number fetch');

    // Chain-only tags for the per-RPC latency dists: the full request
    // metricTags vector (protocols, requestSource, ...) multiplies series
    // count without adding signal for a single RPC call.
    const rpcMetricTags = [`chain:${ChainId[chain.chainId]}`];
    const [tokensInfo, blockNumber, gasPriceResult] = await Promise.all([
      // Timed separately from the sibling RPC arms so the composite
      // GetTokensAndBlockNumber tail splits into the token branch vs
      // block/gas branch (the token arm is a Redis → Aurora → on-chain
      // cascade with very different tail behavior than one eth_ RPC).
      withLatencyMetric('GetTokens', ctx, rpcMetricTags, () =>
        this.tokenHandler.getTokens(
          chain,
          [
            tokenInCurrencyInfo.wrappedAddress,
            tokenOutCurrencyInfo.wrappedAddress,
            new Address(getGasToken(chain.chainId).address),
            ...(usdGasTokensByChain[chain.chainId] ?? []).map(
              t => new Address(t.address)
            ),
          ],
          ctx
        )
      ),
      requestBlockNumber !== undefined
        ? Promise.resolve(requestBlockNumber)
        : this.serviceConfig.ResponseRequirements.NeedsBlockNumber
          ? this.getBlockNumber(chain, ctx, rpcMetricTags)
          : Promise.resolve<number>(0),
      needToFetchGasPrice
        ? withLatencyMetric('GetGasPrice', ctx, rpcMetricTags, () =>
            this.rpcProviderMap.get(chain.chainId)!.getGasPrice()
          )
        : Promise.resolve<BigNumber | undefined>(undefined),
    ]);
    // Use gasPriceResult if it is defined and greater than 0, otherwise use undefined
    const gasPrice =
      gasPriceResult !== undefined && gasPriceResult.gt(0)
        ? gasPriceResult.toBigInt()
        : undefined;

    await logElapsedTime(
      'GetTokensAndBlockNumber',
      getTokensStartTime,
      ctx,
      metricTags
    );

    return {
      tokenInCurrencyInfo,
      tokenOutCurrencyInfo,
      tokensInfo,
      blockNumber,
      gasPrice,
    };
  }

  /**
   * Starts the no-route and positive cache reads together. With hit discovery
   * enabled, awaits the cliff first and starts fresh discovery if it does not
   * match, then awaits the positive routes. A matching cliff with positive
   * routes also starts fresh discovery before returning those routes.
   * When discovery is disabled, awaits both reads in parallel.
   *
   *   - If the negative cache says "no route at this amount" AND the
   *     positive cache returned nothing, short-circuit `quote()` with a
   *     404 (emit `NoRouteCache.Hit`, set `x-no-route-cache-hit`, push
   *     the `noRouteCacheHit` tag).
   *   - Otherwise, run the heavy post-processing on the cached-routes
   *     read result (refresh trigger, score/slice, summary log/metrics)
   *     and return its output for the caller to use as the route list.
   *
   * The positive cache wins on conflicts because cached routes are per-USD-bucket positive
   * evidence, whereas no-route is per-amount-cliff negative evidence.
   */
  private async tryReadAndShortCircuitCache(
    ctx: Context,
    request: QuoteRequest,
    options: QuoteOptions | undefined,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    amountIn: bigint,
    usdBucket: UsdBucket,
    quoteType: QuoteType,
    protocols: Protocol[],
    nsCtx: RouteNamespaceContext,
    metricTags: string[],
    startFresh?: () => void
  ): Promise<
    | {shortCircuit: QuoteResponse}
    | {routes: RouteBasic<Pool>[]; usedCachedRoutes: boolean}
  > {
    // A matching cliff still reads the positive cache before deciding, so
    // bucket-specific positive evidence can override the amount cliff.
    const cacheReadStartTime = Date.now();
    const amountCliffPromise = this.noRouteCacheRepository.getAmountCliff(
      nsCtx,
      protocols,
      chain.chainId,
      tokenInCurrencyInfo.wrappedAddress,
      tokenOutCurrencyInfo.wrappedAddress,
      tradeType,
      ctx
    );
    const readCachedRoutes = () =>
      this.cachedRoutesRepository.readCachedRoutes(
        nsCtx,
        chain.chainId,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        amountIn,
        usdBucket,
        protocols,
        ctx
      );
    let amountCliff: bigint | undefined;
    let readResult: Awaited<ReturnType<typeof readCachedRoutes>>;
    if (startFresh) {
      const readResultPromise = readCachedRoutes();
      amountCliff = await amountCliffPromise;
      if (amountCliff === undefined || amountIn < amountCliff) startFresh();
      readResult = await readResultPromise;
      if (
        amountCliff !== undefined &&
        amountIn >= amountCliff &&
        readResult.totalValidRouteCount > 0
      ) {
        startFresh();
      }
    } else {
      [amountCliff, readResult] = await Promise.all([
        amountCliffPromise,
        readCachedRoutes(),
      ]);
    }
    const noRouteCliffHit =
      amountCliff !== undefined && amountIn >= amountCliff;
    const hasCachedRoutes = readResult.totalValidRouteCount > 0;

    // Short-circuit only when both signals agree: no-route cliff hit AND
    // no positive cached evidence. If cached routes exist we prefer them —
    // they're keyed on the USD bucket, which is finer-grained than the
    // amount-cliff scalar.
    if (noRouteCliffHit && !hasCachedRoutes) {
      metricTags.push(`status:${QuoteStatus.NoRoute}`);
      metricTags.push('cachedRoutesStatus:noRouteCacheHit');
      await ctx.metrics.count(buildMetricKey('NoRouteCache.Hit'), 1, {
        tags: metricTags,
      });
      ctx.handlerContext.responseHeader.set('x-no-route-cache-hit', 'true');
      return {
        shortCircuit: create(QuoteResponseSchema, {
          error: {
            code: 404,
            message: `No valid quotes found for pair ${request.tokenInAddress} -> ${request.tokenOutAddress}`,
            data: quoteErrorData(QuoteErrorReason.NO_ROUTE_CACHE_HIT),
          },
          hitsCachedRoutes: false,
          usdBucket: usdBucket.toString(),
        }),
      };
    }

    // Tag the call-level metric so Datadog can break it down by final
    // status. `Call{noRouteCacheOverride:true}` counts requests where the
    // cliff was overridden by the positive cache; cross-tabbed with the
    // existing `status:` tag we get both the rescue rate (status:Success)
    // and the wasted-work rate (status:NoRoute) without a second metric.
    //
    // Caveat worth noting: the positive cache is keyed by USD bucket, not
    // by `amountIn`, so a cached route from a smaller trade in the same
    // bucket can override an amount-specific cliff. The downstream
    // on-chain quoter validates at the requested amount and drops routes
    // that can't actually serve it, so this trades latency (not
    // correctness) on genuinely-no-route requests.
    const noRouteCacheOverride = noRouteCliffHit && hasCachedRoutes;
    if (noRouteCacheOverride) {
      metricTags.push('noRouteCacheOverride:true');
    }

    // Cache miss OR positive hit: run the heavy post-processing so the
    // read-stage metrics fire whether or not we use the routes. The async
    // refresh is a separate, mode-gated step run in parallel — sync BLs
    // invoke it; async BLs never do (would recurse since the refresh is
    // itself an async deep-search request). Refresh failures are logged
    // and swallowed so a wobbly Redis/SQS read inside the refresh path
    // can't fail the user's quote.
    const refreshPromise =
      this.serviceConfig.Lambda.Type === LambdaType.Sync
        ? this.cachedRoutesRepository
            .maybeEnqueueAsyncRefresh(
              readResult,
              nsCtx,
              protocols,
              chain.chainId,
              tradeType,
              amountIn,
              usdBucket,
              quoteType,
              noRouteCacheOverride,
              request,
              ctx,
              options
            )
            .catch((err: unknown) => {
              ctx.logger.warn('Async refresh enqueue failed', {
                error: err instanceof Error ? err.message : String(err),
              });
            })
        : Promise.resolve();
    const [routes] = await Promise.all([
      this.cachedRoutesRepository.processCachedRoutesResult(
        readResult,
        nsCtx,
        chain.chainId,
        tradeType,
        amountIn,
        usdBucket,
        quoteType,
        protocols,
        request,
        ctx,
        options
      ),
      refreshPromise,
    ]);

    // Preserve the pre-refactor `GetCachedRoutes` metric semantic:
    // fires only on the non-short-circuit path and brackets the full
    // cache pipeline (parallel reads + processing). Pre-refactor this
    // wrapped just the sequential `cachedRoutesRepository.getCachedRoutes`
    // call; the parallel-read + process structure is the equivalent
    // unit of work, so existing dashboards/alerts on this metric keep
    // their meaning.
    await logElapsedTime(
      'GetCachedRoutes',
      cacheReadStartTime,
      ctx,
      metricTags
    );

    return {routes, usedCachedRoutes: routes.length > 0};
  }

  /**
   * Caps fresh routes to `effectiveConfig.RouteFinder.MaxRoutes` (which may
   * be reduced on sync cache miss), then appends cached routes the capped
   * fresh set does not already cover. On a miss, all routes are fresh. Emits:
   * a debug log with before/after counts + dropped-route summaries, plus
   * `RouteCap.*` count metrics by total / protocol / hop count. Returns
   * the (possibly truncated) route list and appended cached keys.
   */
  private async capRoutesAndObserve(
    ctx: Context,
    chain: Chain,
    tradeType: TradeType,
    quoteType: QuoteType,
    hooksOptions: HooksOptions,
    protocols: Protocol[],
    testAggHooks: boolean | undefined,
    routes: RouteBasic<Pool>[],
    effectiveConfig: IUniRouteServiceConfig,
    routeFinderConfigTag: string,
    cachedRouteInstances: ReadonlySet<RouteBasic<Pool>>,
    cachedRoutesStatus: CachedRoutesStatus
  ): Promise<{
    routes: RouteBasic<Pool>[];
    appendedCachedPoolPathKeys: Set<string>;
  }> {
    const routesBeforeEffectiveSlice = routes;
    const freshRoutes: RouteBasic<Pool>[] = [];
    const cachedRoutes: RouteBasic<Pool>[] = [];
    for (const route of routes) {
      if (cachedRouteInstances.has(route)) {
        cachedRoutes.push(route);
      } else {
        freshRoutes.push(route);
      }
    }
    const routeCapResult = capRoutesByAggHookClass(
      freshRoutes,
      effectiveConfig.RouteFinder.MaxRoutes,
      chain.chainId
    );
    const cappedFreshKeys = new Set(
      routeCapResult.routes.map(route => route.poolPathKey())
    );
    const appendedCached = cachedRoutes
      .filter(route => cappedFreshKeys.has(route.poolPathKey()) === false)
      .slice(0, this.maxAppendedCachedRoutesPerHit());
    const appendedCachedPoolPathKeys = new Set(
      appendedCached.map(route => route.poolPathKey())
    );
    const cappedRoutes = [...routeCapResult.routes, ...appendedCached];
    const beforeRouteCounts = routeSetCountsForLogging(
      routesBeforeEffectiveSlice,
      chain.chainId
    );
    const afterRouteCounts = routeSetCountsForLogging(
      cappedRoutes,
      chain.chainId
    );
    const retainedRoutes = new Set(cappedRoutes);
    ctx.logger.debug('Route cap observability', {
      chainId: chain.chainId,
      tradeType,
      quoteType,
      hooksOptions,
      protocols: protocols.join(',').toLowerCase(),
      cachedRoutesStatus,
      maxRoutes: effectiveConfig.RouteFinder.MaxRoutes,
      capMode: routeCapResult.usedAggHookPartition
        ? 'per_agg_hook_class'
        : 'global',
      noAggHookRoutesRetained: routeCapResult.noAggHookRoutesRetained,
      aggHookRoutesRetained: routeCapResult.aggHookRoutesRetained,
      routeFinderConfig: routeFinderConfigTag,
      beforeSlice: beforeRouteCounts,
      afterSlice: afterRouteCounts,
      droppedRouteSummaries: summarizeRoutesForLogging(
        routesBeforeEffectiveSlice
          .filter(route => !retainedRoutes.has(route))
          .slice(0, 20),
        chain.chainId
      ).map(route => ({
        routeHash: route.routeHash,
        protocol: route.protocol,
        hopCount: route.hopCount,
        hasAggHookPool: route.hasAggHookPool,
      })),
    });
    const routeCapBaseTags = [
      `chain:${ChainId[chain.chainId]}`,
      `tradeType:${tradeType}`,
      `hooksOptions:${hooksOptions}`,
      `cachedRoutesStatus:${cachedRoutesStatus}`,
      `testAggHooks:${testAggHooks}`,
    ];
    const routeCapChainTag = `chain:${ChainId[chain.chainId]}`;
    const routeCapTestAggHooksTag = `testAggHooks:${testAggHooks}`;
    const capModeTag = `capMode:${
      routeCapResult.usedAggHookPartition ? 'per_agg_hook_class' : 'global'
    }`;
    await Promise.all([
      ctx.metrics.count(
        buildMetricKey('RouteCap.RoutesBeforeSlice.Total'),
        beforeRouteCounts.totalRoutes,
        {tags: routeCapBaseTags}
      ),
      ctx.metrics.count(
        buildMetricKey('RouteCap.RoutesAfterSlice.Total'),
        afterRouteCounts.totalRoutes,
        {tags: routeCapBaseTags}
      ),
      // Per-class retained-route counts. Existing
      // `RoutesAfterSlice.Total` reports total kept across classes; these
      // two split that total by class so we can see whether agg-hook
      // routing is correctly admitting full no-hook + additional
      // agg-hook (after PR #8301) vs the prior 50/50-split policy.
      // Emitted as distributions so DD can report avg/p50/p95/max per
      // request — the right shape for "how much room does no-hook
      // typically have" rather than total routes/sec.
      ctx.metrics.dist(
        buildMetricKey('RouteCap.NoHookRoutesRetained.dist'),
        routeCapResult.noAggHookRoutesRetained,
        {tags: [...routeCapBaseTags, capModeTag]}
      ),
      ctx.metrics.dist(
        buildMetricKey('RouteCap.AggHookRoutesRetained.dist'),
        routeCapResult.aggHookRoutesRetained,
        {tags: [...routeCapBaseTags, capModeTag]}
      ),
      // Count of cap decisions split by mode — lets us answer "how
      // often does the partition branch actually fire" in DD without
      // having to dig debug logs.
      ctx.metrics.count(buildMetricKey('RouteCap.Decision'), 1, {
        tags: [...routeCapBaseTags, capModeTag],
      }),
      ...Object.entries(beforeRouteCounts.routesByProtocol).map(
        ([protocol, count]) =>
          ctx.metrics.count(
            buildMetricKey('RouteCap.RoutesBeforeSlice.ByProtocol'),
            count,
            {
              tags: [
                routeCapChainTag,
                routeCapTestAggHooksTag,
                `protocol:${protocol.toLowerCase()}`,
              ],
            }
          )
      ),
      ...Object.entries(afterRouteCounts.routesByProtocol).map(
        ([protocol, count]) =>
          ctx.metrics.count(
            buildMetricKey('RouteCap.RoutesAfterSlice.ByProtocol'),
            count,
            {
              tags: [
                routeCapChainTag,
                routeCapTestAggHooksTag,
                `protocol:${protocol.toLowerCase()}`,
              ],
            }
          )
      ),
      ...Object.entries(beforeRouteCounts.routesByHopCount).map(
        ([hopCount, count]) =>
          ctx.metrics.count(
            buildMetricKey('RouteCap.RoutesBeforeSlice.ByHopCount'),
            count,
            {
              tags: [
                routeCapChainTag,
                routeCapTestAggHooksTag,
                `hopCount:${hopCount}`,
              ],
            }
          )
      ),
      ...Object.entries(afterRouteCounts.routesByHopCount).map(
        ([hopCount, count]) =>
          ctx.metrics.count(
            buildMetricKey('RouteCap.RoutesAfterSlice.ByHopCount'),
            count,
            {
              tags: [
                routeCapChainTag,
                routeCapTestAggHooksTag,
                `hopCount:${hopCount}`,
              ],
            }
          )
      ),
    ]);
    return {routes: cappedRoutes, appendedCachedPoolPathKeys};
  }

  /**
   * The block a request whose candidates are checked for under-delivery
   * quotes and simulates at, undefined when the check does not apply. A
   * request's own block wins; otherwise the resolved block is pinned, since
   * an unpinned quote and simulation each read 'latest' and price movement
   * between them would read as under-delivery.
   */
  private underDeliveryCheckBlock(
    ctx: Context,
    chainId: ChainId,
    request: QuoteRequest,
    requestBlockNumber: number | undefined,
    resolvedBlockNumber: number
  ): number | undefined {
    if (
      !this.serviceConfig.Simulation.Enabled ||
      !request.simulateFromAddress ||
      !isChainSelected(
        this.serviceConfig.Simulation.UnderDeliveryChains,
        chainId
      )
    ) {
      return undefined;
    }
    if (requestBlockNumber !== undefined) {
      return requestBlockNumber;
    }
    if (resolvedBlockNumber > 0) {
      return resolvedBlockNumber;
    }
    this.countUnderDeliveryCheck(
      ctx,
      chainId,
      TAG_STATUS_FAILURE,
      'reason:no_quote_block'
    );
    return undefined;
  }

  private countUnderDeliveryResearch(
    ctx: Context,
    chainId: ChainId,
    ...statusTags: string[]
  ): void {
    void ctx.metrics
      .count(buildMetricKey('Simulation.UnderDeliveryResearch'), 1, {
        tags: [`chain:${ChainId[chainId]}`, ...statusTags],
      })
      .catch(() => undefined);
  }

  /**
   * Reports what a candidate that passed the under-delivery check actually
   * delivered against its quote: a bounded headroom band on
   * `Simulation.UnderDeliveryHeadroom` and the exact amounts in a log. A
   * rejected candidate reverts on the probe's limit and delivers nothing to
   * measure.
   */
  private reportSimulatedDelivery(
    ctx: Context,
    chainId: ChainId,
    tradeType: TradeType,
    simulatedQuote: QuoteSplit,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tokensInfo: Map<string, Erc20Token | null>,
    quoteBlock: number | undefined
  ): void {
    const chainTag = `chain:${ChainId[chainId]}`;
    const count = (tags: string[]) =>
      void ctx.metrics
        .count(buildMetricKey('Simulation.UnderDeliveryHeadroom'), 1, {
          tags: [chainTag, ...tags],
        })
        .catch(() => undefined);
    const delivery = simulatedQuote.simulationResult?.delivery;
    // eth_estimateGas (the approved-ERC20 fast path) reads no balances.
    if (delivery === undefined) {
      count([TAG_STATUS_FAILURE, 'reason:not_measured']);
      return;
    }
    if (delivery.kind === 'unmeasured') {
      count([TAG_STATUS_FAILURE, `reason:${delivery.reason}`]);
      return;
    }
    // A taxed endpoint delivers less than an untaxed quote by design.
    if (
      isFeeOnTransferToken(
        tokensInfo.get(tokenInCurrencyInfo.wrappedAddress.toString())
      ) ||
      isFeeOnTransferToken(
        tokensInfo.get(tokenOutCurrencyInfo.wrappedAddress.toString())
      )
    ) {
      count([TAG_STATUS_FAILURE, 'reason:fee_on_transfer_endpoint']);
      return;
    }
    const quotedAmount = totalQuoteAmountForQuoteSplit(simulatedQuote);
    const shortfallBps = deliveryShortfallBps(
      tradeType,
      quotedAmount,
      delivery.amount
    );
    if (shortfallBps === undefined) {
      count([TAG_STATUS_FAILURE, 'reason:no_quoted_amount']);
      return;
    }
    count([TAG_STATUS_SUCCESS, `band:${deliveryHeadroomBand(shortfallBps)}`]);
    ctx.logger.info('Simulated delivery against quote', {
      chainId,
      tradeType,
      quoteBlock,
      quoteSplit: simulatedQuote.quotes.map(q => q.route.toString()),
      quotedAmount: quotedAmount.toString(),
      deliveredAmount: delivery.amount.toString(),
      shortfallBps: shortfallBps.toString(),
    });
  }

  /**
   * One leg probe, and the simulations it ran (`.Sims`, same tags), so the
   * probe's share of a request's simulations is visible apart from the
   * candidate search's.
   */
  private countUnderDeliveryLegProbe(
    ctx: Context,
    chainId: ChainId,
    simulations: number,
    ...statusTags: string[]
  ): void {
    const tags = [`chain:${ChainId[chainId]}`, ...statusTags];
    void ctx.metrics
      .count(buildMetricKey('Simulation.UnderDeliveryLegProbe'), 1, {tags})
      .catch(() => undefined);
    if (simulations > 0) {
      void ctx.metrics
        .count(
          buildMetricKey('Simulation.UnderDeliveryLegProbe.Sims'),
          simulations,
          {tags}
        )
        .catch(() => undefined);
    }
  }

  private countUnderDeliveryCheck(
    ctx: Context,
    chainId: ChainId,
    ...statusTags: string[]
  ): void {
    void ctx.metrics
      .count(buildMetricKey('Simulation.UnderDeliveryCheck'), 1, {
        tags: [`chain:${ChainId[chainId]}`, ...statusTags],
      })
      .catch(() => undefined);
  }

  /**
   * Whether a FAST cache hit on `chainId` runs fresh discovery alongside the
   * cached routes. Both the deployment-wide boolean and the per-chain
   * allowlist must admit the chain; otherwise the hit takes the cached-only
   * path.
   */
  private isHitDiscoveryEnabledForChain(chainId: ChainId): boolean {
    return (
      this.serviceConfig.CachedRoutes.HitDiscoveryEnabled &&
      isChainSelected(
        this.serviceConfig.CachedRoutes.HitDiscoveryChains,
        chainId
      )
    );
  }

  /**
   * Fetches fresh routes beside every FAST cache read when hit discovery is
   * enabled, and on a miss or when the flag is off. Hook-filtered requests
   * retain the old bypass until variant cache keys are enabled, so a rollout
   * can be reversed without stale data.
   */
  private async fetchFreshRoutes(
    ctx: Context,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    protocols: Protocol[],
    tradeType: TradeType,
    fotInDirectSwap: boolean,
    hooksOptions: HooksOptions,
    nsCtx: RouteNamespaceContext,
    testAggHooks: boolean | undefined,
    metricTags: string[]
  ): Promise<RouteDiscoveryResult> {
    // Only NO_HOOKS is safe to cache under a variant key: it resolves to the
    // empty namespace context, so its pool lists are namespace-independent.
    // HOOKS_ONLY keeps the bypass — experiment namespaces force-append pools
    // without marking the entry uncacheable, so a cached HOOKS_ONLY list
    // would leak between experiment-on and experiment-off requests.
    const skipPoolsForTokensCache =
      hooksOptions !== HooksOptions.HOOKS_INCLUSIVE &&
      !(
        this.serviceConfig.PoolDiscovery
          .PoolsForTokensHooksVariantCacheEnabled &&
        hooksOptions === HooksOptions.NO_HOOKS
      );
    const getRoutesStartTime = Date.now();
    ctx.logger.debug('Starting getRoutes');
    const routes = await this.routeRepository.getRoutes(
      chain,
      tokenInCurrencyInfo,
      tokenOutCurrencyInfo,
      protocols,
      tradeType,
      fotInDirectSwap,
      hooksOptions,
      skipPoolsForTokensCache,
      nsCtx,
      ctx,
      testAggHooks
    );
    await logElapsedTime('GetRoutes', getRoutesStartTime, ctx, metricTags);
    return routes;
  }

  /**
   * Upper bound on cached routes appended to a hit's candidate set: each of
   * the two cache keys serves at most the configured count, so the cache can
   * never widen the candidate set past it. The one place the bound lives.
   */
  private maxAppendedCachedRoutesPerHit(): number {
    return this.serviceConfig.CachedRoutes.CachedRoutesToKeepAfterScoring * 2;
  }

  /**
   * True when every route in a quote split resolves to a pool-path key
   * present in the given cached-route key set. Shared by the quote-degraded
   * fail-closed check (against `appendedCachedPoolPathKeys`) and
   * `countFreshContribution`'s provenance measurement (against
   * `allCachedPoolPathKeys`) so the two never drift apart.
   */
  private isAllCachedQuoteSplit(
    candidate: QuoteSplit,
    cachedPoolPathKeys: ReadonlySet<string>
  ): boolean {
    return (
      candidate.quotes.length > 0 &&
      candidate.quotes.every(quote =>
        cachedPoolPathKeys.has(quote.route.poolPathKey())
      )
    );
  }

  private countFreshContribution(
    ctx: Context,
    chainId: ChainId,
    tradeType: TradeType,
    candidates: QuoteSplit[],
    winner: QuoteSplit | undefined,
    allCachedPoolPathKeys: ReadonlySet<string>
  ): void {
    const metric = buildMetricKey('CachedRoutes.FreshContribution');
    const chainTag = `chain:${ChainId[chainId]}`;
    const countBand = (band: string) => {
      // `unavailable` means the comparison itself could not be made (no
      // winner, or no all-cached contender to measure against) — that is a
      // failure to observe, not a successful measurement of "no uplift".
      const tags =
        band === 'unavailable'
          ? [chainTag, TAG_STATUS_FAILURE, 'reason:unavailable', `band:${band}`]
          : [chainTag, 'status:success', `band:${band}`];
      try {
        void ctx.metrics.count(metric, 1, {tags}).catch(() => undefined);
      } catch {
        // A synchronous metrics failure must not change the quote response.
      }
    };
    try {
      if (!winner) {
        countBand('unavailable');
        return;
      }
      const cachedOnly = candidates.filter(candidate =>
        this.isAllCachedQuoteSplit(candidate, allCachedPoolPathKeys)
      );
      if (cachedOnly.length === 0) {
        countBand('unavailable');
        return;
      }
      if (this.isAllCachedQuoteSplit(winner, allCachedPoolPathKeys)) {
        countBand('none');
        return;
      }
      const useGasAdjusted = candidates.every(candidate =>
        candidate.quotes.every(
          quote => quote.gasDetails?.gasCostInQuoteToken !== undefined
        )
      );
      const amount = (candidate: QuoteSplit): bigint => {
        const raw = totalQuoteAmountForQuoteSplit(candidate);
        if (!useGasAdjusted) return raw;
        const gas = candidate.quotes.reduce(
          (sum, quote) => sum + (quote.gasDetails?.gasCostInQuoteToken ?? 0n),
          0n
        );
        return tradeType === TradeType.ExactIn ? raw - gas : raw + gas;
      };
      const bestCachedAmount = cachedOnly
        .map(amount)
        .reduce((best, current) =>
          tradeType === TradeType.ExactIn
            ? current > best
              ? current
              : best
            : current < best
              ? current
              : best
        );
      if (bestCachedAmount <= 0n) {
        countBand('unavailable');
        return;
      }
      const winnerAmount = amount(winner);
      const improvementBps =
        ((tradeType === TradeType.ExactIn
          ? winnerAmount - bestCachedAmount
          : bestCachedAmount - winnerAmount) *
          10000n) /
        bestCachedAmount;
      countBand(
        improvementBps < FRESH_CONTRIBUTION_LOW_BPS
          ? 'lt50'
          : improvementBps <= FRESH_CONTRIBUTION_HIGH_BPS
            ? '50_500'
            : 'gt500'
      );
    } catch (error) {
      countBand('unavailable');
      ctx.logger.debug('Fresh contribution unavailable', {
        errorName: error instanceof Error ? error.name : 'Unknown',
      });
    }
  }

  /**
   * Returns the reduced RouteFinder config for a sync request whose protocol
   * set is incomplete (missing one of v2/v3/v4/mixed, or external-only); such
   * a request never reads the route cache, so this applies to misses only.
   */
  private selectEffectiveConfig(protocols: Protocol[]): IUniRouteServiceConfig {
    if (
      this.serviceConfig.Lambda.Type === LambdaType.Sync &&
      this.serviceConfig.QuoteService === QuoteService.UniRoute &&
      !allUniswapNativeProtocolsIncludedAndMixed(protocols)
    ) {
      return {
        ...this.serviceConfig,
        RouteFinder: {
          ...this.serviceConfig.RouteFinder,
          ...getUniRouteSyncCacheMissRouteFinderOverrides(),
        },
      };
    }
    return this.serviceConfig;
  }

  /**
   * Caps the RouteFinder split-search budget at the caller-supplied
   * maxRoutingTimeMs. Cap-only, like RouteSplitTimeoutMsCapByChain: it can
   * lower the budget, never raise it.
   *
   * Sync-only (same gating as selectEffectiveConfig) so one caller's budget
   * can't degrade the shared route cache the async deep search populates.
   * Budgets below MIN_REQUEST_ROUTING_TIME_BUDGET_MS are ignored, so a
   * near-zero config entry can't collapse the split search to nothing.
   */
  private applyRequestRoutingTimeBudget(
    config: IUniRouteServiceConfig,
    maxRoutingTimeMs: number | undefined
  ): IUniRouteServiceConfig {
    if (
      !maxRoutingTimeMs ||
      maxRoutingTimeMs < MIN_REQUEST_ROUTING_TIME_BUDGET_MS ||
      this.serviceConfig.Lambda.Type !== LambdaType.Sync ||
      this.serviceConfig.QuoteService !== QuoteService.UniRoute ||
      maxRoutingTimeMs >= config.RouteFinder.RouteSplitTimeoutMs
    ) {
      return config;
    }
    return {
      ...config,
      RouteFinder: {
        ...config.RouteFinder,
        RouteSplitTimeoutMs: maxRoutingTimeMs,
      },
    };
  }

  /**
   * A split quote pays its output from the Universal Router's balance (final
   * sweep), which a transfer-locked token rejects; a single route pays
   * straight from the PoolManager. So quotes into a canonical-pools token
   * stop at `LOCKED_OUTPUT_MAX_SPLITS`.
   */
  private applySingleRouteForLockedOutput(
    config: IUniRouteServiceConfig,
    chainId: ChainId,
    tokenOutCurrencyInfo: CurrencyInfo
  ): IUniRouteServiceConfig {
    if (
      config.RouteFinder.MaxSplits <= LOCKED_OUTPUT_MAX_SPLITS ||
      !CanonicalPools.hasEntry(
        chainId,
        tokenOutCurrencyInfo.wrappedAddress.address
      )
    ) {
      return config;
    }
    return {
      ...config,
      RouteFinder: {
        ...config.RouteFinder,
        MaxSplits: LOCKED_OUTPUT_MAX_SPLITS,
      },
    };
  }

  /**
   * Drops routes that fail structural validity (wrong chain, native-token
   * misuse, etc.) and, for EXACT_OUT, routes through a settle-before-swap
   * hook. Always emits the `InvalidRoutesFiltered` count metric; also emits a
   * debug log when any routes were dropped. Runs before the cached-route
   * fresh-discovery fallback, so a cache whose routes are all dropped here
   * falls back to fresh discovery.
   */
  private async filterInvalidRoutes(
    ctx: Context,
    routes: RouteBasic<Pool>[],
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    metricTags: string[]
  ): Promise<{
    routes: RouteBasic<Pool>[];
    settleBeforeSwapDropped: number;
  }> {
    const unfilteredRoutesLength = routes.length;
    const invalidRoutes: string[] = [];
    const filteredRoutes = routes.filter(r => {
      const isValid = isValidRoute(
        r,
        chain.chainId,
        tokenInCurrencyInfo.isNative,
        tokenOutCurrencyInfo.isNative
      );
      if (!isValid) {
        invalidRoutes.push(r.toString());
      }
      return isValid;
    });

    await ctx.metrics.count(
      buildMetricKey('InvalidRoutesFiltered'),
      invalidRoutes.length,
      {tags: metricTags}
    );
    if (unfilteredRoutesLength !== filteredRoutes.length) {
      ctx.logger.debug('Filtered out invalid routes', {
        unfilteredRoutesLength,
        filteredRoutesLength: filteredRoutes.length,
        invalidRoutes,
      });
    }

    if (tradeType !== TradeType.ExactOut) {
      return {routes: filteredRoutes, settleBeforeSwapDropped: 0};
    }
    // universal-router-sdk only encodes settle-before-swap hooks for
    // EXACT_INPUT, so these routes cannot get calldata for EXACT_OUT.
    // `settleBeforeSwapExactIn` hooks are kept: their exact-out calldata is
    // the ordinary SWAP then SETTLE.
    const exactOutRoutes = filteredRoutes.filter(
      route => !routeUsesSettleBeforeSwapHook(route, chain.chainId)
    );
    const settleBeforeSwapDropped =
      filteredRoutes.length - exactOutRoutes.length;
    if (settleBeforeSwapDropped > 0) {
      await ctx.metrics.count(
        buildMetricKey('SettleBeforeSwapHooks.exactOutRouteDropped'),
        settleBeforeSwapDropped,
        {tags: ['status:success', `chain:${ChainId[chain.chainId]}`]}
      );
    }
    return {routes: exactOutRoutes, settleBeforeSwapDropped};
  }

  /**
   * Drops routes whose intermediary pools contain FOT tokens, for both trade
   * types. EXACT_OUT cannot guarantee output through any FOT hop, and EXACT_IN
   * quotes only price the fees of tokenIn/tokenOut (see adjustV2QuotesForFOT),
   * so an intermediary fee would make the served minimum unreachable on-chain.
   * Direct-swap FOT tokens are handled upstream. Then drops routes through a
   * Blockaid Malicious or Spam intermediary, and last, routes through a pool
   * that taxes or refuses an intermediary's transfer.
   */
  private async filterUnsafeIntermediaryRoutes(
    ctx: Context,
    chain: Chain,
    routes: RouteBasic<Pool>[],
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    tokensInfo: Map<string, Erc20Token | null>
  ): Promise<{
    routes: RouteBasic<Pool>[];
    blockaidFlaggedRoutes: RouteBasic<Pool>[];
  }> {
    const preFilterCount = routes.length;
    const {filteredRoutes, fotIntermediaryTokens} =
      await filterRoutesWithFotIntermediaryTokens(
        routes,
        tokenInCurrencyInfo.wrappedAddress.toString(),
        tokenOutCurrencyInfo.wrappedAddress.toString(),
        tokensInfo,
        this.tokenHandler,
        chain,
        ctx
      );
    if (fotIntermediaryTokens.size > 0) {
      ctx.logger.debug('Filtered routes with intermediary FOT tokens', {
        tradeType,
        preFilterCount,
        postFilterCount: filteredRoutes.length,
        fotIntermediaryTokens: Array.from(fotIntermediaryTokens),
      });
      await ctx.metrics.count(
        buildMetricKey('FotIntermediaryRoutesFiltered'),
        preFilterCount - filteredRoutes.length,
        {
          tags: [
            `chain:${ChainId[chain.chainId]}`,
            `tradeType:${tradeType}`,
            'status:success',
          ],
        }
      );
    }
    const blockaidFiltered =
      this.dropRoutesThroughBlockaidFlaggedIntermediaries(
        ctx,
        chain,
        filteredRoutes,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        tokensInfo
      );
    return {
      routes: await this.dropRoutesThroughRefusedFotPools(
        ctx,
        chain,
        blockaidFiltered.routes,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType
      ),
      blockaidFlaggedRoutes: blockaidFiltered.droppedRoutes,
    };
  }

  /**
   * Drops routes that pass through a token Blockaid labels Malicious or Spam
   * anywhere but their two ends: wrapper traps that reprice the next pool for
   * every caller but a trusted quoter are relaunched faster than a static
   * blocklist can follow, and Blockaid labels them at launch. An intermediary
   * that cannot be judged is kept and counted (see
   * `dropRoutesThroughBarredIntermediaries` for why it fails open).
   */
  private dropRoutesThroughBlockaidFlaggedIntermediaries(
    ctx: Context,
    chain: Chain,
    routes: RouteBasic<Pool>[],
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    tokensInfo: ReadonlyMap<string, Erc20Token | null>
  ): {routes: RouteBasic<Pool>[]; droppedRoutes: RouteBasic<Pool>[]} {
    if (
      routes.length === 0 ||
      !isChainSelected(
        this.serviceConfig.IntermediaryTokens.BlockaidFlaggedChains,
        chain.chainId
      )
    ) {
      return {routes, droppedRoutes: []};
    }
    const chainTag = `chain:${ChainId[chain.chainId]}`;
    const {
      routes: kept,
      droppedRoutes,
      barredTokens,
      unverifiedTokens,
    } = dropRoutesThroughBarredIntermediaries(
      chain.chainId,
      routes,
      tokenInCurrencyInfo.wrappedAddress.toString(),
      tokenOutCurrencyInfo.wrappedAddress.toString(),
      tokensInfo
    );
    const unverifiedByReason = new Map<UnverifiedIntermediaryReason, number>();
    for (const reason of unverifiedTokens.values()) {
      unverifiedByReason.set(reason, (unverifiedByReason.get(reason) ?? 0) + 1);
    }
    for (const [reason, tokenCount] of unverifiedByReason) {
      // Fire-and-forget, like the counter below.
      void ctx.metrics
        .count(
          buildMetricKey('BlockaidFlaggedIntermediary.Unverified'),
          tokenCount,
          {tags: [chainTag, TAG_STATUS_FAILURE, `reason:${reason}`]}
        )
        .catch(() => undefined);
    }
    if (droppedRoutes.length === 0) return {routes, droppedRoutes};

    // One per request, so `outcome:no_route_left` counts requests the filter
    // left without a route; the route counts are in the log.
    void ctx.metrics
      .count(buildMetricKey('BlockaidFlaggedIntermediaryRoutesFiltered'), 1, {
        tags: [
          chainTag,
          `tradeType:${tradeType}`,
          `outcome:${kept.length === 0 ? 'no_route_left' : 'routes_left'}`,
          TAG_STATUS_SUCCESS,
        ],
      })
      .catch(() => undefined);
    const newlyBarredTokens = Array.from(barredTokens).filter(
      addr => !RECENT_BLOCKAID_BARRED_TOKENS.has(`${chain.chainId}:${addr}`)
    );
    if (
      newlyBarredTokens.length > 0 &&
      BLOCKAID_BARRED_LOG_BUDGET.take(chain.chainId)
    ) {
      for (const addr of newlyBarredTokens) {
        RECENT_BLOCKAID_BARRED_TOKENS.add(`${chain.chainId}:${addr}`);
      }
      ctx.logger.info(
        'Dropped routes through Blockaid-flagged intermediaries',
        {
          chainId: chain.chainId,
          tradeType,
          routesBefore: routes.length,
          routesAfter: kept.length,
          barredTokens: newlyBarredTokens.map(addr => ({
            address: addr,
            safetyVerdict: tokensInfo.get(addr)?.safetyVerdict,
          })),
        }
      );
    }
    return {routes: kept, droppedRoutes};
  }

  /**
   * Drops routes that move an intermediary token through a pool which taxes
   * or refuses that transfer — a tax or gate keyed on one pool's address,
   * which the per-token fee above cannot see. Only the direction the route
   * moves the token is checked: out of the pool that produces it, into the
   * pool that consumes it. On a timeout or an RPC failure every route
   * survives.
   */
  private async dropRoutesThroughRefusedFotPools(
    ctx: Context,
    chain: Chain,
    routes: RouteBasic<Pool>[],
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType
  ): Promise<RouteBasic<Pool>[]> {
    const probe = this.poolTransferProbe;
    if (!probe || routes.length === 0 || !probe.appliesTo(chain.chainId, ctx)) {
      return routes;
    }
    const ends: RouteEnds = {
      tokenIn: tokenInCurrencyInfo.wrappedAddress,
      tokenOut: tokenOutCurrencyInfo.wrappedAddress,
      wrappedNative: chain.wrappedNativeToken,
      v4PoolManager: v4PoolManagerAddressOf(chain),
    };
    const unwalkable = routes.filter(
      route => intermediaryTransfersOfRoute(route, ends) === undefined
    ).length;
    if (unwalkable > 0) {
      // Such a route is kept unprobed; it means a path that does not chain
      // from tokenIn, which nothing upstream should produce.
      void ctx.metrics
        .count(buildMetricKey('FotPoolProbeUnwalkableRoute'), unwalkable, {
          tags: [
            `chain:${ChainId[chain.chainId]}`,
            'status:failure',
            'reason:unchained_path',
          ],
        })
        .catch(() => undefined);
    }
    const targets = poolProbeTargetsForRoutes(routes, ends);
    if (targets.length === 0) return routes;

    const measurements = await probe.measurements(chain, targets, ctx);
    const kept = dropRoutesThroughRefusedPools(routes, ends, measurements);
    if (kept.length < routes.length) {
      // Fire-and-forget: the routes are already filtered, and a metrics
      // failure must not fail the quote.
      void ctx.metrics
        .count(
          buildMetricKey('FotPoolRoutesFiltered'),
          routes.length - kept.length,
          {
            tags: [
              `chain:${ChainId[chain.chainId]}`,
              `tradeType:${tradeType}`,
              'status:success',
            ],
          }
        )
        .catch(() => undefined);
    }
    return kept;
  }

  /**
   * Restricts routes to MIXED-protocol only when `forceMixed` is set. If
   * no mixed routes survive, returns a 404 response for the caller to
   * propagate (after emitting call metrics).
   */
  /**
   * The route filters a request's shape applies after the validity filter:
   * ERC-4626 wrapper invariants, fee-on-transfer intermediaries, and (exact
   * out) wrapper hooks. Shared by the first search and the fresh search that
   * replaces an all-cached route set that under-delivered.
   */
  private async applyRequestShapeRouteFilters(
    ctx: Context,
    chain: Chain,
    routes: RouteBasic<Pool>[],
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    tokensInfo: Map<string, Erc20Token | null>,
    erc4626Snapshot: Erc4626RegistrySnapshot | undefined
  ): Promise<{
    routes: RouteBasic<Pool>[];
    routesAfterErc4626Filter: number;
    routesAfterFotIntermediaryFilter: number;
    /** Routes dropped for a Blockaid Malicious or Spam intermediary */
    blockaidFlaggedRoutes: RouteBasic<Pool>[];
  }> {
    let filteredRoutes = routes;
    if (erc4626Snapshot?.assets.length) {
      const before = filteredRoutes.length;
      filteredRoutes = filteredRoutes.filter(
        route => !routeViolatesErc4626Invariants(route, erc4626Snapshot)
      );
      if (before !== filteredRoutes.length) {
        await ctx.metrics.count(
          buildMetricKey('Erc4626WrapperHooks.routeInvariantDropped'),
          before - filteredRoutes.length,
          {tags: ['status:success']}
        );
      }
    }
    const routesAfterErc4626Filter = filteredRoutes.length;

    let blockaidFlaggedRoutes: RouteBasic<Pool>[] = [];
    if (filteredRoutes.length > 0) {
      const intermediaryFiltered = await this.filterUnsafeIntermediaryRoutes(
        ctx,
        chain,
        filteredRoutes,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        tokensInfo
      );
      filteredRoutes = intermediaryFiltered.routes;
      blockaidFlaggedRoutes = intermediaryFiltered.blockaidFlaggedRoutes;
    }
    const routesAfterFotIntermediaryFilter = filteredRoutes.length;

    if (tradeType === TradeType.ExactOut && filteredRoutes.length > 0) {
      filteredRoutes = filteredRoutes.filter(
        route =>
          !route.path.some(
            pool =>
              pool instanceof V4Pool &&
              erc4626Snapshot?.isWrapperHook(pool.hooks)
          )
      );
    }
    return {
      routes: filteredRoutes,
      routesAfterErc4626Filter,
      routesAfterFotIntermediaryFilter,
      blockaidFlaggedRoutes,
    };
  }

  private enforceForceMixed(
    ctx: Context,
    request: QuoteRequest,
    routes: RouteBasic<Pool>[],
    debugLogs: boolean,
    usedCachedRoutes: boolean,
    usdBucket: UsdBucket
  ): {
    routes: RouteBasic<Pool>[];
    forceMixedNoRouteResponse?: QuoteResponse;
  } {
    ctx.logger.debug('Forcing mixed routes');
    const filteredRoutes = routes.filter(r => r.protocol === Protocol.MIXED);
    if (filteredRoutes.length === 0) {
      ctx.logger.debug('No routes found');
      return {
        routes: filteredRoutes,
        forceMixedNoRouteResponse: create(QuoteResponseSchema, {
          error: {
            code: 404,
            message: `No mixed valid routes found for pair ${request.tokenInAddress} -> ${request.tokenOutAddress}`,
            data: quoteErrorData(QuoteErrorReason.NO_MIXED_ROUTE),
          },
          hitsCachedRoutes: usedCachedRoutes,
          usdBucket: usdBucket.toString(),
          debugInfo: debugLogs
            ? this.constructDebugInfo(filteredRoutes, [])
            : undefined,
        }),
      };
    }
    return {routes: filteredRoutes};
  }

  /**
   * Whether the selector may keep gas-adjusted ordering for this candidate
   * set even when every route spends more than its guard threshold on gas
   * (tiny trades). Uses the token prices GasConverter converted with and the
   * candidates' own exchange rate to confirm them.
   */
  private isCandidateGasConversionTrusted(
    chainId: ChainId,
    tradeType: TradeType,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    amountIn: bigint,
    candidates: QuoteSplit[],
    tokensInfo: Map<string, Erc20Token | null>
  ): boolean {
    if (tradeType !== TradeType.ExactIn) {
      return false;
    }
    const quoteTokenAddress = tokenOutCurrencyInfo.wrappedAddress.toString();
    const gasTokenAddress = getGasToken(chainId).address;
    const quoteToken = tokensInfo.get(quoteTokenAddress);
    const nativeToken = tokensInfo.get(gasTokenAddress);
    const tokenIn = tokensInfo.get(
      tokenInCurrencyInfo.wrappedAddress.toString()
    );
    if (!quoteToken || !nativeToken || !tokenIn) {
      return false;
    }
    const bestGrossOutput = candidates.reduce((best, candidate) => {
      const output = candidate.quotes.reduce(
        (sum, quote) => sum + quote.amount,
        0n
      );
      return output > best ? output : best;
    }, 0n);
    return isGasConversionTrustworthy({
      tradeType,
      quoteTokenIsWrappedNative:
        quoteTokenAddress.toLowerCase() === gasTokenAddress.toLowerCase(),
      nativePriceUSD: nativeToken.priceUSD,
      quoteTokenPriceUSD: quoteToken.priceUSD,
      tokenInPriceUSD: tokenIn.priceUSD,
      amountInDecimal: Number(amountIn) / 10 ** tokenIn.decimals,
      bestGrossOutputDecimal:
        Number(bestGrossOutput) / 10 ** quoteToken.decimals,
    });
  }

  /**
   * Runs the four-stage quote pipeline against the prepared routes:
   *   1. Strategy: enumerate quote candidates from the route set.
   *   2. Gas adjustment: compute USD-denominated gas costs per candidate
   *      (skipped when GasEstimation is disabled).
   *   3. Selector: pick the top N candidates worth simulating.
   *   4. Simulation: simulate each top candidate in order until one
   *      succeeds, returning the chosen `bestQuote` (or `undefined` if
   *      none simulated successfully or no candidates existed).
   *
   * Returns both the full candidate list (needed downstream for debug
   * info) and the simulated best quote.
   */
  private async runQuotePipeline(
    ctx: Context,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    amountIn: bigint,
    tradeType: TradeType,
    protocols: Protocol[],
    effectiveConfig: IUniRouteServiceConfig,
    routes: RouteBasic<Pool>[],
    tokensInfo: Map<string, Erc20Token | null>,
    request: QuoteRequest,
    options: QuoteOptions | undefined,
    metricTags: string[],
    requestBlockNumber: number | undefined,
    gasPrice: bigint | undefined,
    resolvedStateOverrides: ResolvedStateOverride[] | undefined,
    priorityFeePerGasWei: bigint | undefined,
    underDeliveryCheckBlock: number | undefined,
    // Epoch ms the caller stops waiting, undefined off the request path
    routingDeadlineMs: number | undefined,
    supplementalHookCodeOverrides?: Readonly<Record<string, string>>
  ): Promise<{
    bestQuoteCandidates: QuoteSplit[];
    bestQuote: QuoteSplit | undefined;
    unviableRouteStrings: string[];
    underDeliveredRoutePoolPathKeys: string[];
    underDeliveryRejected: boolean;
    incompleteSearch: boolean;
    searchAbandoned: boolean;
    droppedRoutes: number;
    droppedRoutePoolPathKeys: string[];
    quotedRoutePoolPathKeys: string[];
  }> {
    const fetchReport: QuoteFetchReport = {droppedRoutes: 0, batchErrors: []};
    // The quotes and the simulation read one block, so the under-delivery
    // check compares a candidate's simulated output with its own quote.
    const quoteBlockNumber = underDeliveryCheckBlock ?? requestBlockNumber;
    const rankCandidates = async (
      candidates: QuoteSplit[],
      topN: number
    ): Promise<QuoteSplit[]> => {
      const getBestQuotesStartTime = Date.now();
      const rankedCandidates = await this.quoteSelector.getBestQuotes(
        candidates,
        tradeType,
        topN,
        metricTags,
        ctx,
        {
          gasConversionTrusted:
            this.serviceConfig.GasEstimation.Enabled &&
            this.isCandidateGasConversionTrusted(
              chain.chainId,
              tradeType,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              amountIn,
              candidates,
              tokensInfo
            ),
        }
      );
      await logElapsedTime(
        'SelectorGetBestQuotes',
        getBestQuotesStartTime,
        ctx,
        metricTags
      );
      return rankedCandidates;
    };
    const searchCandidates = async (
      searchRoutes: RouteBasic<Pool>[],
      report: QuoteFetchReport
    ): Promise<{
      candidates: QuoteSplit[];
      topNQuotes: QuoteSplit[];
      incomplete: boolean;
      abandoned: boolean;
    }> => {
      let candidates: QuoteSplit[];
      let incomplete = false;
      try {
        candidates = await this.quoteStrategy.findBestQuoteCandidates(
          ctx,
          chain,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          amountIn,
          tradeType,
          protocols,
          effectiveConfig,
          searchRoutes,
          tokensInfo,
          metricTags,
          quoteBlockNumber,
          options?.testAggHooks,
          supplementalHookCodeOverrides,
          priorityFeePerGasWei,
          report,
          options?.abortSignal,
          requestBlockNumber
        );
      } catch (error) {
        if (
          !(error instanceof OnChainQuoteFetchError) ||
          (error.kind !== 'incomplete' && error.kind !== 'caller_aborted')
        ) {
          throw error;
        }
        // The quote fetch dropped routes (or the caller stopped waiting before
        // any came back) and no split came out of the rest. Served as no route,
        // since the caller's contract is a 200 no-route and the dropped routes
        // are gone for this request, but not cached as one: the next request
        // searches them again.
        incomplete = true;
        candidates = [];
        await ctx.metrics.count(buildMetricKey('IncompleteSearch'), 1, {
          tags: [
            ...metricTags,
            TAG_STATUS_FAILURE,
            error.kind === 'caller_aborted'
              ? `reason:${MetricFailureReason.CALLER_ABORTED}`
              : 'reason:dropped_routes',
          ],
        });
        ctx.logger.warn(
          'Quote search was incomplete, serving no route without caching it',
          {
            chainId: chain.chainId,
            routes: searchRoutes.length,
            ...error.toLogFields(),
          }
        );
      }

      // Only the quote fetch drops routes when the caller stops waiting, and
      // it has finished by now: a search that completed before an abort is
      // whole.
      const abandoned = options?.abortSignal?.aborted === true;

      ctx.logger.debug(`Best Quote Candidates (${candidates.length}):`, {
        candidates: candidates.map(candidate => ({
          route: candidate.quotes.map(q => ({
            routeString: q.route.toString(),
            amount: q.amount.toString(),
          })),
        })),
      });

      if (this.serviceConfig.GasEstimation.Enabled) {
        const startGasUpdateTime = Date.now();
        await this.gasConverter.updateQuotesGasDetails(
          chain.chainId,
          tradeType === TradeType.ExactIn
            ? tokenOutCurrencyInfo.wrappedAddress.toString()
            : tokenInCurrencyInfo.wrappedAddress.toString(),
          tokensInfo,
          candidates,
          ctx,
          quoteBlockNumber
        );
        await logElapsedTime(
          'UpdateQuotesGasDetails',
          startGasUpdateTime,
          ctx,
          metricTags
        );
      }

      const topNQuotes =
        candidates.length > 0
          ? await rankCandidates(
              candidates,
              this.serviceConfig.Simulation.TopNQuotes
            )
          : [];
      return {candidates, topNQuotes, incomplete, abandoned};
    };
    // Ids of the candidates a simulation rejected for under-delivery, kept
    // across searches: a split re-found by a later search is neither
    // simulated again nor kept as that search's fallback.
    const rejectedCandidateIds = new Set<string>();
    // Ids of the candidates a search already handed to simulation, which the
    // leg probe does not simulate again.
    const triedCandidateIds = new Set<string>();
    let legProbeSimsQueued = 0;
    const simulate = (topNQuotes: QuoteSplit[]) =>
      this.simulateAndPopulateBestQuote(
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        amountIn,
        tradeType,
        topNQuotes,
        tokensInfo,
        request,
        ctx,
        metricTags,
        gasPrice,
        quoteBlockNumber,
        options?.permit2Disabled ?? false,
        options?.universalRouterVersion,
        options?.universalRouterSwapsteps === true,
        resolvedStateOverrides,
        underDeliveryCheckBlock === undefined
          ? undefined
          : this.serviceConfig.Simulation.UnderDeliveryToleranceBps,
        rejectedCandidateIds
      ).then(simulated => {
        for (const candidateId of simulated.underDeliveredCandidateIds) {
          rejectedCandidateIds.add(candidateId);
        }
        return simulated;
      });
    // A rejected split blames none of its legs, so a search whose rejections
    // are all splits leaves a re-search nothing to drop, and a healthy single
    // path ranked below the shortlist would never run. Each rejected split's
    // legs are simulated as their own 100% candidates instead, best-ranked
    // first, within UNDER_DELIVERY_LEG_PROBE_MAX_SIMS for the request: a leg
    // that under-delivers alone is blamed like any single path, and the first
    // that passes is served.
    const probeRejectedSplitLegs = async (
      searchSimulation: SimulatedCandidates,
      topNQuotes: QuoteSplit[],
      candidates: QuoteSplit[]
    ): Promise<SimulatedCandidates> => {
      const splitIdsRejected = new Set(
        searchSimulation.underDeliveredCandidateIds
      );
      const legPoolPathKeys = new Set(
        topNQuotes
          .filter(candidate =>
            splitIdsRejected.has(routeStringForQuoteSplit(candidate))
          )
          .flatMap(split =>
            split.quotes.map(quote => quote.route.poolPathKey())
          )
      );
      const legCandidates = candidates.filter(
        candidate =>
          candidate.quotes.length === 1 &&
          candidate.quotes[0].route.percentage === 100 &&
          legPoolPathKeys.has(candidate.quotes[0].route.poolPathKey()) &&
          !triedCandidateIds.has(routeStringForQuoteSplit(candidate))
      );
      const remainingSims =
        UNDER_DELIVERY_LEG_PROBE_MAX_SIMS - legProbeSimsQueued;
      const skipReason =
        options?.abortSignal?.aborted === true
          ? `reason:${MetricFailureReason.CALLER_ABORTED}`
          : legCandidates.length === 0
            ? 'reason:no_single_path'
            : remainingSims <= 0
              ? 'reason:budget_exhausted'
              : undefined;
      if (skipReason !== undefined) {
        this.countUnderDeliveryLegProbe(
          ctx,
          chain.chainId,
          0,
          TAG_STATUS_FAILURE,
          skipReason
        );
        return searchSimulation;
      }
      const rankedLegCandidates = await rankCandidates(
        legCandidates,
        remainingSims
      );
      legProbeSimsQueued += rankedLegCandidates.length;
      for (const candidate of rankedLegCandidates) {
        triedCandidateIds.add(routeStringForQuoteSplit(candidate));
      }
      const legSimulation = await simulate(rankedLegCandidates);
      this.countUnderDeliveryLegProbe(
        ctx,
        chain.chainId,
        legSimulation.simulationAttempts,
        ...(legSimulation.simulationPassed
          ? [TAG_STATUS_SUCCESS]
          : [TAG_STATUS_FAILURE, 'reason:no_passing_leg'])
      );
      const blamedLegKeys = new Set(legSimulation.underDeliveredPoolPathKeys);
      const searchFallback = searchSimulation.bestQuote?.quotes.some(quote =>
        blamedLegKeys.has(quote.route.poolPathKey())
      )
        ? undefined
        : searchSimulation.bestQuote;
      return {
        bestQuote: legSimulation.simulationPassed
          ? legSimulation.bestQuote
          : (searchFallback ?? legSimulation.bestQuote),
        simulationPassed: legSimulation.simulationPassed,
        unviableRouteStrings: [
          ...searchSimulation.unviableRouteStrings,
          ...legSimulation.unviableRouteStrings,
        ],
        underDeliveredPoolPathKeys: legSimulation.underDeliveredPoolPathKeys,
        underDeliveredCandidateIds: [
          ...searchSimulation.underDeliveredCandidateIds,
          ...legSimulation.underDeliveredCandidateIds,
        ],
        underDeliveryRejected: true,
        simulationAttempts:
          searchSimulation.simulationAttempts +
          legSimulation.simulationAttempts,
      };
    };
    const simulateSearch = async (
      topNQuotes: QuoteSplit[],
      candidates: QuoteSplit[]
    ): Promise<SimulatedCandidates> => {
      for (const candidate of topNQuotes) {
        triedCandidateIds.add(routeStringForQuoteSplit(candidate));
      }
      const searchSimulation = await simulate(topNQuotes);
      const rejectedOnlySplits =
        !searchSimulation.simulationPassed &&
        searchSimulation.underDeliveredPoolPathKeys.length === 0 &&
        searchSimulation.underDeliveredCandidateIds.length > 0;
      return rejectedOnlySplits
        ? probeRejectedSplitLegs(searchSimulation, topNQuotes, candidates)
        : searchSimulation;
    };

    const firstSearchStartMs = Date.now();
    const search = await searchCandidates(routes, fetchReport);
    let bestQuoteCandidates = search.candidates;
    const incompleteSearch = search.incomplete;
    const searchAbandoned = search.abandoned;

    let simulation = await simulateSearch(search.topNQuotes, search.candidates);
    // What a re-search costs: another quote fetch, split search and
    // simulations, measured on the first one.
    const searchRoundMs = Date.now() - firstSearchStartMs;
    const unviableRouteStrings = [...simulation.unviableRouteStrings];
    const underDeliveredPoolPathKeys = new Set(
      simulation.underDeliveredPoolPathKeys
    );
    let {underDeliveryRejected} = simulation;
    // A fallback kept from an earlier search is dropped once a later one
    // blames one of its legs as a single path, or rejects the candidate
    // itself.
    const isRejectedFallback = (candidate: QuoteSplit | undefined) =>
      candidate !== undefined &&
      (rejectedCandidateIds.has(routeStringForQuoteSplit(candidate)) ||
        candidate.quotes.some(quote =>
          underDeliveredPoolPathKeys.has(quote.route.poolPathKey())
        ));
    // Every candidate of a round can carry the same failing path (split
    // variants of one route), so the split search runs again without it
    // rather than only moving on to the next candidate.
    let pendingPoolPathKeys = simulation.underDeliveredPoolPathKeys;
    for (
      let round = 0;
      round < UNDER_DELIVERY_RESEARCH_ROUNDS &&
      !simulation.simulationPassed &&
      pendingPoolPathKeys.length > 0 &&
      options?.abortSignal?.aborted !== true;
      round++
    ) {
      if (
        routingDeadlineMs !== undefined &&
        Date.now() + searchRoundMs >= routingDeadlineMs
      ) {
        this.countUnderDeliveryResearch(
          ctx,
          chain.chainId,
          TAG_STATUS_FAILURE,
          'reason:insufficient_time'
        );
        ctx.logger.warn(
          'Skipping an under-delivery re-search: less than one search is left',
          {chainId: chain.chainId, searchRoundMs, round}
        );
        break;
      }
      const remainingRoutes = routes.filter(
        route => !underDeliveredPoolPathKeys.has(route.poolPathKey())
      );
      if (remainingRoutes.length === 0) {
        this.countUnderDeliveryResearch(
          ctx,
          chain.chainId,
          TAG_STATUS_FAILURE,
          'reason:no_routes'
        );
        break;
      }
      const research = await searchCandidates(remainingRoutes, {
        droppedRoutes: 0,
        batchErrors: [],
      });
      if (research.topNQuotes.length === 0) {
        this.countUnderDeliveryResearch(
          ctx,
          chain.chainId,
          TAG_STATUS_FAILURE,
          research.incomplete ? 'reason:incomplete_search' : 'reason:no_quote'
        );
        break;
      }
      const resimulation = await simulateSearch(
        research.topNQuotes,
        research.candidates
      );
      unviableRouteStrings.push(...resimulation.unviableRouteStrings);
      underDeliveryRejected ||= resimulation.underDeliveryRejected;
      pendingPoolPathKeys = resimulation.underDeliveredPoolPathKeys.filter(
        poolPathKey => !underDeliveredPoolPathKeys.has(poolPathKey)
      );
      for (const poolPathKey of pendingPoolPathKeys) {
        underDeliveredPoolPathKeys.add(poolPathKey);
      }
      this.countUnderDeliveryResearch(
        ctx,
        chain.chainId,
        ...(resimulation.simulationPassed
          ? [TAG_STATUS_SUCCESS]
          : [TAG_STATUS_FAILURE, 'reason:no_passing_candidate'])
      );
      const keptFallbackRejected = isRejectedFallback(simulation.bestQuote);
      if (
        resimulation.simulationPassed ||
        (resimulation.bestQuote !== undefined &&
          (simulation.bestQuote === undefined || keptFallbackRejected))
      ) {
        simulation = resimulation;
        bestQuoteCandidates = research.candidates;
      } else if (keptFallbackRejected) {
        simulation = {...simulation, bestQuote: undefined};
      }
    }
    const {bestQuote} = simulation;
    const servedPoolPathKeys = new Set(
      bestQuote?.quotes.map(quote => quote.route.poolPathKey()) ?? []
    );

    return {
      bestQuoteCandidates,
      bestQuote,
      unviableRouteStrings,
      underDeliveredRoutePoolPathKeys: [...underDeliveredPoolPathKeys].filter(
        poolPathKey => !servedPoolPathKeys.has(poolPathKey)
      ),
      underDeliveryRejected,
      incompleteSearch,
      searchAbandoned,
      droppedRoutes: fetchReport.droppedRoutes,
      droppedRoutePoolPathKeys: fetchReport.droppedRoutePoolPathKeys ?? [],
      quotedRoutePoolPathKeys: fetchReport.quotedRoutePoolPathKeys ?? [],
    };
  }

  /**
   * Emits the experiment metric when the request is running an experiment
   * (i.e. the ExperimentalHooks namespace is active, which requires the
   * experiment to have registered hooks), tagging whether the chosen route
   * actually traversed one of that experiment's hook pools.
   */
  private async emitExperimentHookMatchMetric(
    ctx: Context,
    chain: Chain,
    bestQuote: QuoteSplit,
    experiment: Experiment | undefined,
    metricTags: string[]
  ): Promise<void> {
    if (experiment === undefined) {
      return;
    }
    const experimentHookAddresses = getExperimentHookAddresses(experiment);
    const matched = bestQuote.quotes.some(quote =>
      routeUsesHook(quote.route, experimentHookAddresses)
    );
    await ctx.metrics.count(
      buildMetricKey('BestQuote.ExperimentHookMatch'),
      1,
      {
        tags: [
          ...metricTags,
          `chainId:${chain.chainId}`,
          `experiment:${experiment}`,
          `matched:${matched}`,
        ],
      }
    );
  }

  /**
   * Walks the best quote's pools looking for agg-hook pools. For each one
   * found, emits either `BestQuote.AggHookPoolLeak` (unexpected: pool is in
   * the route but the request didn't authorise external protocols / test
   * agg hooks) or `BestQuote.AggHookPoolExpected` (expected: agg hooks are
   * being exercised intentionally).
   */
  private async emitAggHookLeakMetrics(
    ctx: Context,
    chain: Chain,
    bestQuote: QuoteSplit,
    protocols: Protocol[],
    usedCachedRoutes: boolean,
    options: QuoteOptions | undefined,
    metricTags: string[]
  ): Promise<void> {
    for (const quote of bestQuote.quotes) {
      const aggHookPool = quote.route.path.find(
        pool =>
          pool instanceof V4Pool &&
          pool.hooks &&
          getProtocolForAggHookAddress(pool.hooks, chain.chainId) !== undefined
      ) as V4Pool | undefined;
      if (!aggHookPool) {
        continue;
      }
      if (!isExternalProtocol(protocols) || !options?.testAggHooks) {
        ctx.logger.warn('Best quote route contains unexpected agg hook pool', {
          chainId: chain.chainId,
          hooksAddress: aggHookPool.hooks,
          hitsCachedRoutes: usedCachedRoutes,
          protocols,
          ...metricTags,
          testAggHooks: options?.testAggHooks,
        });
        await ctx.metrics.count(
          buildMetricKey('BestQuote.AggHookPoolLeak'),
          1,
          {
            tags: [
              ...metricTags,
              `hitsCachedRoutes:${usedCachedRoutes}`,
              `testAggHooks:${options?.testAggHooks}`,
            ],
          }
        );
      } else {
        await ctx.metrics.count(
          buildMetricKey('BestQuote.AggHookPoolExpected'),
          1,
          {
            tags: [
              ...metricTags,
              `hitsCachedRoutes:${usedCachedRoutes}`,
              `testAggHooks:${options?.testAggHooks}`,
            ],
          }
        );
      }
    }
  }

  /**
   * Refreshes the best quote's pool details when the response contract
   * requires up-to-date pools AND simulation didn't already refresh them.
   * Any simulation status other than UNATTEMPTED comes from the simulation
   * loop, which calls `updateQuoteSplitWithFreshPoolDetails` before
   * simulating each candidate, so a second refresh here would be redundant.
   */
  private async refreshBestQuotePoolDetailsIfNeeded(
    ctx: Context,
    chain: Chain,
    bestQuote: QuoteSplit,
    metricTags: string[],
    requestBlockNumber: number | undefined
  ): Promise<void> {
    const poolsAlreadyFresh =
      bestQuote.simulationResult?.status !== undefined &&
      bestQuote.simulationResult?.status !== SimulationStatus.UNATTEMPTED;
    if (
      !this.serviceConfig.ResponseRequirements.NeedsUpToDatePoolsInfo ||
      poolsAlreadyFresh
    ) {
      return;
    }
    const startUpdatePoolsTime = Date.now();
    await updateQuoteSplitWithFreshPoolDetails(
      this.freshPoolDetailsWrapper,
      bestQuote,
      chain,
      ctx,
      metricTags,
      requestBlockNumber
    );
    await logElapsedTime(
      'MainUpdateBestQuotePoolsWithFreshDetails',
      startUpdatePoolsTime,
      ctx,
      metricTags
    );
  }

  /**
   * Async-mode dispatcher for cache writes. Centralises the
   * `Lambda.Type === Async` gate so the inner helpers focus on their own
   * conditions. Picks the writer based on `status`: a NoRoute outcome
   * persists the negative cache, a successful outcome persists the route
   * cache. No-op when running in sync mode.
   */
  private async writeCachesIfAsync(
    status: QuoteStatus,
    bestQuote: QuoteSplit | undefined,
    ctx: Context,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    amountIn: bigint,
    usdBucket: UsdBucket,
    usdAmount: number | undefined,
    quoteType: QuoteType,
    hooksOptions: HooksOptions,
    protocols: Protocol[],
    nsCtx: RouteNamespaceContext,
    namespaceLogFields: ReturnType<typeof namespaceFieldsForLogging>,
    usedCachedRoutes: boolean,
    shouldCheckCache: boolean,
    incompleteSearch: boolean,
    searchAbandoned: boolean,
    degradedDiscovery: boolean,
    underDeliveryRejected: boolean,
    underDeliveryChecked: boolean,
    options: QuoteOptions | undefined,
    metricTags: string[]
  ): Promise<void> {
    if (this.serviceConfig.Lambda.Type !== LambdaType.Async) {
      return;
    }
    // A search the caller abandoned skipped routes it never quoted, so its
    // best quote (or its no-route) is not the answer a full search would
    // give. Sync requests serve these caches, so neither is written.
    if (searchAbandoned) {
      await ctx.metrics.count(buildMetricKey('QuoteCache.WriteSkipped'), 1, {
        tags: [
          ...metricTags,
          TAG_STATUS_FAILURE,
          `reason:${MetricFailureReason.CALLER_ABORTED}`,
        ],
      });
      return;
    }
    if (status === QuoteStatus.NoRoute) {
      await this.maybeWriteNoRouteCache(
        ctx,
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        amountIn,
        usdBucket,
        protocols,
        nsCtx,
        usedCachedRoutes,
        shouldCheckCache,
        incompleteSearch,
        degradedDiscovery,
        underDeliveryRejected,
        metricTags
      );
    } else {
      await this.maybeWriteRouteCache(
        ctx,
        chain,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        tradeType,
        amountIn,
        usdBucket,
        usdAmount,
        quoteType,
        hooksOptions,
        protocols,
        nsCtx,
        namespaceLogFields,
        usedCachedRoutes,
        underDeliveryChecked,
        options,
        bestQuote
      );
    }
  }

  /**
   * No-route negative cache write. Called from the async dispatcher only.
   * When a deep search confirms no route exists at this amount and the
   * cache key wasn't already responsible for the hit, set the amount cliff
   * so future sync requests at this amount or higher can short-circuit
   * without re-running the search. Also clears the pending refresh marker
   * so the next sync request at a *lower* amount can trigger a fresh
   * refresh and ratchet the cliff down, and sets the key's no-route
   * cooldown so a request overriding the cliff with the key's still-cached
   * routes does not re-enqueue the same refresh. An incomplete search or
   * degraded discovery says nothing about whether a route exists, so it
   * writes nothing and leaves the pending refresh marker to expire.
   */
  private async maybeWriteNoRouteCache(
    ctx: Context,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    amountIn: bigint,
    usdBucket: UsdBucket,
    protocols: Protocol[],
    nsCtx: RouteNamespaceContext,
    usedCachedRoutes: boolean,
    shouldCheckCache: boolean,
    incompleteSearch: boolean,
    degradedDiscovery: boolean,
    underDeliveryRejected: boolean,
    metricTags: string[]
  ): Promise<void> {
    if (usedCachedRoutes || !shouldCheckCache) {
      return;
    }
    // Candidates rejected for under-delivery prove the pair has routes, just
    // none that deliver at this block.
    if (incompleteSearch || degradedDiscovery || underDeliveryRejected) {
      await ctx.metrics.count(buildMetricKey('NoRouteCache.WriteSkipped'), 1, {
        tags: [
          ...metricTags,
          degradedDiscovery
            ? 'reason:degraded_discovery'
            : incompleteSearch
              ? 'reason:incomplete_search'
              : 'reason:under_delivery',
        ],
      });
      return;
    }
    const wrote = await this.noRouteCacheRepository.setAmountCliff(
      nsCtx,
      protocols,
      chain.chainId,
      tokenInCurrencyInfo.wrappedAddress,
      tokenOutCurrencyInfo.wrappedAddress,
      tradeType,
      amountIn,
      ctx
    );
    if (wrote) {
      await ctx.metrics.count(buildMetricKey('NoRouteCache.Set'), 1, {
        tags: metricTags,
      });
    }
    const tokenIn = routeCacheKeyAddress(tokenInCurrencyInfo);
    const tokenOut = routeCacheKeyAddress(tokenOutCurrencyInfo);
    // The cooldown goes in before the marker is cleared. The gate reads both
    // keys in parallel, so a read racing these two writes can still see
    // neither and enqueue: at most one duplicate refresh per no-route, not a
    // loop.
    await this.cachedRoutesRepository.setNoRouteRefreshCooldown(
      nsCtx,
      protocols,
      chain.chainId,
      tokenIn,
      tokenOut,
      tradeType,
      amountIn,
      usdBucket,
      ctx
    );
    // Clear pending refresh so the next sync request at a lower amount
    // can trigger a new async refresh to ratchet down the amountCliff.
    await this.cachedRoutesRepository.deletePendingRefresh(
      nsCtx,
      protocols,
      chain.chainId,
      tokenIn,
      tokenOut,
      tradeType,
      amountIn,
      usdBucket
    );
  }

  /**
   * Best-quote route cache write. Called from the async dispatcher only.
   * When the deep search produced a non-failed simulation result, persist
   * each constituent route into the bucketed cache so future sync requests
   * for this token-pair / amount bucket can use them. No-op when caching
   * is disabled, when the request used cached routes (avoid double-write),
   * when external protocols are present without `AggHooksWriteEnabled`,
   * or when simulation explicitly failed.
   *
   * Emits a `Cached route write observability` debug log + a
   * `CachedRoutes.WriteBestQuote` count metric tagged with simulation
   * status and a coarse route-count bucket.
   */
  private async maybeWriteRouteCache(
    ctx: Context,
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    tradeType: TradeType,
    amountIn: bigint,
    usdBucket: UsdBucket,
    usdAmount: number | undefined,
    quoteType: QuoteType,
    hooksOptions: HooksOptions,
    protocols: Protocol[],
    nsCtx: RouteNamespaceContext,
    namespaceLogFields: ReturnType<typeof namespaceFieldsForLogging>,
    usedCachedRoutes: boolean,
    underDeliveryChecked: boolean,
    options: QuoteOptions | undefined,
    bestQuote: QuoteSplit | undefined
  ): Promise<void> {
    if (
      usedCachedRoutes ||
      // TODO: replace with requestedProtocolsToHitCache once we have enabled agg hooks caching write
      !(
        onlyUniswapProtocolsIncludedAndMixed(protocols) ||
        (allUniswapAndSomeExternalProtocolsAndMixed(protocols) &&
          this.serviceConfig.CachedRoutes.AggHooksWriteEnabled)
      ) ||
      bestQuote?.simulationResult?.status === SimulationStatus.FAILED ||
      (isNamespaceActive(nsCtx, CacheNamespaceName.Erc4626WrapperHooks) &&
        !this.serviceConfig.CachedRoutes.Erc4626WrapperHooksWriteEnabled) ||
      !this.serviceConfig.CachedRoutes.Enabled
    ) {
      return;
    }
    // A checked request's winner passed the check only if its simulation ran
    // the swap. One whose simulation did not (a refused seed, an unfunded
    // sender, the backend down) is unchecked, and the cache feeds callers
    // that never run the check.
    if (underDeliveryChecked && !swapExecuted(bestQuote?.simulationResult)) {
      void ctx.metrics
        .count(buildMetricKey('CachedRoutes.WriteSkipped'), 1, {
          tags: [
            `chain:${ChainId[chain.chainId]}`,
            TAG_STATUS_FAILURE,
            'reason:unchecked_winner',
          ],
        })
        .catch(() => undefined);
      ctx.logger.warn('Skipping the route-cache write of an unchecked winner', {
        chainId: chain.chainId,
        simulationStatus: bestQuote?.simulationResult?.status,
      });
      return;
    }
    const bestQuoteRouteCount = bestQuote!.quotes.length;
    const simulationStatusForTag =
      bestQuote?.simulationResult?.status !== undefined
        ? SimulationStatus[bestQuote.simulationResult.status]
        : 'none';
    const routeCountBucket =
      bestQuoteRouteCount === 0
        ? '0'
        : bestQuoteRouteCount === 1
          ? '1'
          : bestQuoteRouteCount <= 3
            ? '2-3'
            : bestQuoteRouteCount <= 5
              ? '4-5'
              : bestQuoteRouteCount <= 10
                ? '6-10'
                : '>10';
    ctx.logger.debug('Cached route write observability', {
      chainId: chain.chainId,
      tradeType,
      quoteType,
      hooksOptions,
      protocols: protocols.join(',').toLowerCase(),
      amountIn: amountIn.toString(),
      usdBucket,
      ...namespaceLogFields,
      bestQuoteRouteCount,
      simulationStatus: bestQuote?.simulationResult?.status,
      routeSummaries: bestQuote!.quotes.map(quote => {
        const routeSummary = summarizeRouteForLogging(
          quote.route,
          chain.chainId
        );
        return {
          routeHash: routeSummary.routeHash,
          routeString: routeSummary.routeString,
          protocol: routeSummary.protocol,
          percentage: routeSummary.percentage,
          hopCount: routeSummary.hopCount,
          poolIds: routeSummary.poolIds,
          hasAggHookPool: routeSummary.hasAggHookPool,
          aggHookPoolCount: routeSummary.aggHookPoolCount,
          quoteAmount: quote.amount.toString(),
          gasCostInQuoteToken:
            quote.gasDetails?.gasCostInQuoteToken?.toString(),
          gasUse: quote.gasDetails?.gasUse.toString(),
        };
      }),
    });
    await ctx.metrics.count(buildMetricKey('CachedRoutes.WriteBestQuote'), 1, {
      tags: [
        `chain:${ChainId[chain.chainId]}`,
        `tradeType:${tradeType}`,
        `simulationStatus:${simulationStatusForTag}`,
        `routeCountBucket:${routeCountBucket}`,
        `testAggHooks:${options?.testAggHooks}`,
      ],
    });
    await Promise.all(
      bestQuote!.quotes.map(quote =>
        this.cachedRoutesRepository.saveCachedRoutes(
          nsCtx,
          protocols,
          quote.route,
          chain.chainId,
          routeCacheKeyAddress(tokenInCurrencyInfo),
          routeCacheKeyAddress(tokenOutCurrencyInfo),
          tradeType,
          amountIn,
          usdBucket,
          ctx,
          options?.testAggHooks,
          usdAmount
        )
      )
    );
    await this.cachedRoutesRepository.deletePendingRefresh(
      nsCtx,
      protocols,
      chain.chainId,
      routeCacheKeyAddress(tokenInCurrencyInfo),
      routeCacheKeyAddress(tokenOutCurrencyInfo),
      tradeType,
      amountIn,
      usdBucket
    );
  }

  async getCachedRoutes(
    ctx: Context,
    request: GetCachedRoutesRequest
  ): Promise<GetCachedRoutesResponse> {
    try {
      // Parse inputs
      const chain = await this.chainRepository.getChain(request.chainId);
      const tokenInCurrencyInfo = await this.tokenProvider.searchForToken(
        chain,
        request.tokenInAddress,
        ctx
      );
      const tokenOutCurrencyInfo = await this.tokenProvider.searchForToken(
        chain,
        request.tokenOutAddress,
        ctx
      );
      const tradeType = EnumUtils.stringToEnum(TradeType, request.tradeType);
      // For getting cached routes, we always use amountIn = 0 as it's not really used.
      const amountIn = BigInt(0);

      // Get all USD buckets to check for cached routes
      const allUsdBuckets = Object.values(UsdBucket);
      const bucketResponses: GetCachedRoutesBucketResponse[] = [];

      // Check each USD bucket for cached routes
      for (const usdBucket of allUsdBuckets) {
        try {
          // Admin inspection — read + process only, no refresh enqueue, and
          // the LITERAL bucket contents: the serving read may fall through
          // from an empty fine bucket to a higher one, which would list the
          // same routes under several buckets and hide whether this one
          // repopulated.
          // Admin endpoint operates on the base (pure-Uniswap) keyspace —
          // specialised namespaces aren't surfaced here. See ROUTE-1103
          // (payload will accept nsCtx when we expand).
          // TODO: https://linear.app/uniswap/issue/ROUTE-1103/tech-debt-admin-getcachedroutes-request-payload-to-modify-to-accept
          const adminProtocols = [...UNISWAP_NATIVE_PROTOCOLS]; // All protocols
          const adminQuoteRequest = create(QuoteRequestSchema); // Empty — we're not doing a full quote
          const readResult =
            await this.cachedRoutesRepository.readCachedRoutesAtBucket(
              EMPTY_NAMESPACE_CONTEXT,
              chain.chainId,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              tradeType,
              amountIn,
              usdBucket,
              adminProtocols,
              ctx
            );
          const routes =
            await this.cachedRoutesRepository.processCachedRoutesResult(
              readResult,
              EMPTY_NAMESPACE_CONTEXT,
              chain.chainId,
              tradeType,
              amountIn,
              usdBucket,
              QuoteType.Fresh,
              adminProtocols,
              adminQuoteRequest,
              ctx
            );

          if (routes.length > 0) {
            // Convert routes to proto format
            const protoRoutes = await this.convertRoutesToProto(
              routes,
              chain,
              ctx
            );

            bucketResponses.push(
              create(GetCachedRoutesBucketResponseSchema, {
                usdBucket: usdBucket,
                routes: protoRoutes,
                found: true,
                message: `Found ${routes.length} cached routes in bucket ${usdBucket}`,
              })
            );
          }
        } catch (bucketError) {
          ctx.logger.warn(
            `Error getting cached routes for bucket ${usdBucket}:`,
            bucketError
          );
          // Continue with other buckets even if one fails
        }
      }

      if (bucketResponses.length === 0) {
        return create(GetCachedRoutesResponseSchema, {
          buckets: [],
        });
      }

      return create(GetCachedRoutesResponseSchema, {
        buckets: bucketResponses,
      });
    } catch (error) {
      ctx.logger.error('Error getting cached routes:', error);
      return create(GetCachedRoutesResponseSchema, {
        buckets: [],
      });
    }
  }

  async deleteCachedRoutes(
    ctx: Context,
    request: DeleteCachedRoutesRequest
  ): Promise<DeleteCachedRoutesResponse> {
    try {
      // Parse inputs
      const chain = await this.chainRepository.getChain(request.chainId);
      const tokenInCurrencyInfo = await this.tokenProvider.searchForToken(
        chain,
        request.tokenInAddress,
        ctx
      );
      const tokenOutCurrencyInfo = await this.tokenProvider.searchForToken(
        chain,
        request.tokenOutAddress,
        ctx
      );
      const tradeType = EnumUtils.stringToEnum(TradeType, request.tradeType);
      // For deleting cached routes, we always use amountIn = 0 as it's not really used.
      const amountIn = BigInt(0);
      const usdBucket = request.usdBucket as UsdBucket;

      // Delete cached routes (default: standard Uniswap+V4+MIXED set used for bucketed cache keys)
      const success = await this.cachedRoutesRepository.deleteCachedRoutes(
        ctx,
        EMPTY_NAMESPACE_CONTEXT,
        // TODO: https://linear.app/uniswap/issue/ROUTE-1102/tech-debt-deletecachedroutes-admin-endpoint-request-payload-needs-to
        [Protocol.V2, Protocol.V3, Protocol.V4, Protocol.MIXED],
        chain.chainId,
        routeCacheKeyAddress(tokenInCurrencyInfo),
        routeCacheKeyAddress(tokenOutCurrencyInfo),
        tradeType,
        amountIn,
        usdBucket
      );

      if (success) {
        return create(DeleteCachedRoutesResponseSchema, {
          success: true,
          message: 'Cached routes deleted successfully',
        });
      } else {
        return create(DeleteCachedRoutesResponseSchema, {
          success: false,
          message: 'Failed to delete cached routes',
        });
      }
    } catch (error) {
      ctx.logger.error('Error deleting cached routes:', error);
      return create(DeleteCachedRoutesResponseSchema, {
        success: false,
        message: 'Error deleting cached routes',
        error: {
          code: 500,
          message: error instanceof Error ? error.message : 'Unknown error',
        },
      });
    }
  }

  // Helper endpoint to inspect/debug raw keys in redis cache
  // In general, keys in redis are encoded as: {Namespace}\"key\" (if namespace is not undefined).
  // Namespaces for redis per service are defined in config.ts
  // Note: Uniroute config has no namespace.
  // Examples:
  // Uniroute key: "\"CACHEDROUTE#1#EXACT_IN#0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984#0x514910771AF9Ca656af840dff83E8264EcF986CA#USD_1_000\""
  // Quickroute key: "quickroute-\"CACHEDROUTE#1#EXACT_IN#0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984#0x514910771AF9Ca656af840dff83E8264EcF986CA#USD_1_000\""
  async inspectCacheKey(
    request: InspectCacheKeyRequest
  ): Promise<InspectCacheKeyResponse> {
    const client = (this.redisCache as RedisCache<string, string>).client;
    const response = {
      key: request.key,
      type: 'any' as 'normal' | 'list' | 'sorted_set' | 'any',
      value: undefined as string | undefined,
      status: 'pending' as 'pending' | 'success' | 'not_found',
    };
    try {
      const val = await client.get(request.key);
      if (val !== null) {
        response.value = val;
        response.status = 'success';
        response.type = 'normal';
      }
    } catch {
      // That's fine, we'll check other types of keys.
    }

    if (response.status === 'pending') {
      try {
        // check if lrange
        const lrange = await client.lrange(request.key, 0, -1);
        if (lrange.length > 0) {
          response.value = lrange.join(',');
          response.status = 'success';
          response.type = 'list';
        }
      } catch {
        // That's fine, we'll check other types of keys.
      }
    }

    if (response.status === 'pending') {
      // check if zrange
      const zrange = await client.zrange(request.key, 0, -1, 'WITHSCORES');
      if (zrange.length > 0) {
        const result: [string, number][] = [];
        // Redis returns [value1, score1, value2, score2, ...] when using WITHSCORES
        for (let i = 0; i < zrange.length; i += 2) {
          result.push([zrange[i], parseFloat(zrange[i + 1])]);
        }
        response.value = result.join(', ');
        response.status = 'success';
        response.type = 'sorted_set';
      }
    }

    if (response.status === 'pending') {
      response.status = 'not_found';
    }

    return create(InspectCacheKeyResponseSchema, {
      key: response.key,
      type: response.type,
      value: response.value,
      status: response.status,
    });
  }

  private async hookMinSwapGasLimit(
    ctx: Context,
    chain: Chain,
    quoteSplit: QuoteSplit
  ): Promise<number | undefined> {
    const summedFloor = getHookMinSwapGasLimit(
      chain.chainId,
      quoteSplit.quotes.flatMap(quote =>
        quote.route.path.flatMap(pool =>
          pool instanceof V4Pool ? [pool.hooks] : []
        )
      )
    );
    if (summedFloor === undefined) return undefined;
    if (summedFloor <= MAX_HOOK_MIN_SWAP_GAS_LIMIT) {
      await ctx.metrics.count(
        buildMetricKey('QuoteResponse.HookMinGasLimit'),
        1,
        {tags: [`chain:${ChainId[chain.chainId]}`, 'status:success']}
      );
      return summedFloor;
    }
    // The capped floor may still be short of what the route needs.
    ctx.logger.warn('Hook swap gas floor above cap; capping minGasLimit', {
      chainId: chain.chainId,
      summedFloor,
      cap: MAX_HOOK_MIN_SWAP_GAS_LIMIT,
    });
    await ctx.metrics.count(
      buildMetricKey('QuoteResponse.HookMinGasLimit'),
      1,
      {
        tags: [
          `chain:${ChainId[chain.chainId]}`,
          'status:failure',
          'reason:above_cap',
        ],
      }
    );
    return MAX_HOOK_MIN_SWAP_GAS_LIMIT;
  }

  async populateQuoteResponse(
    ctx: Context,
    blockNumber: number,
    amountIn: bigint,
    originalAmountIn: bigint,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    slippageTolerance: number | undefined,
    tradeType: TradeType,
    quoteSplit: QuoteSplit,
    chain: Chain,
    usedCachedRoutes: boolean,
    fotInDirectSwap: boolean,
    externalTransferFailedInDirectSwap: boolean,
    usdBucket: UsdBucket,
    portionBips?: number,
    portionRecipient?: string,
    debugInfo?: DebugInfo,
    // In swapsteps mode Trading owns fee math, so UniRoute returns raw
    // amounts and does not populate any portion-related fields. Caller is
    // responsible for *not* having called `getPortionAmount` against
    // `amountIn` upstream.
    universalRouterSwapsteps: boolean = false,
    universalRouterVersion?: UniversalRouterVersion,
    routeCandidates?: RouteCandidate[]
  ): Promise<QuoteResponse> {
    const tokenIn = erc20TokenToSdkToken(
      chain.chainId,
      quoteSplit.tokensInfo!.get(tokenInCurrencyInfo.wrappedAddress.toString())!
    );
    const tokenOut = erc20TokenToSdkToken(
      chain.chainId,
      quoteSplit.tokensInfo!.get(
        tokenOutCurrencyInfo.wrappedAddress.toString()
      )!
    );

    // Calculate total quote amount by summing up all quote amounts
    const totalQuoteAmount = totalQuoteAmountForQuoteSplit(quoteSplit);

    // Calculate amountIn distribution for each quote using original route percentages
    const quoteAmountsIn = allocateAmounts(quoteSplit, amountIn);

    const gasCostInQuoteToken = quoteSplit.quotes.reduce(
      (sum, quote) => sum + (quote.gasDetails?.gasCostInQuoteToken ?? 0n),
      0n
    );

    const gasCostInUSD = quoteSplit.quotes.reduce(
      (sum, quote) => sum + (quote.gasDetails?.gasCostInUSD ?? 0),
      0
    );

    const quoteGasAdjusted =
      tradeType === TradeType.ExactIn
        ? totalQuoteAmount - gasCostInQuoteToken // For EXACT_INPUT, subtract gas from output
        : totalQuoteAmount + gasCostInQuoteToken; // For EXACT_OUTPUT, add gas to input

    // Aggregate gas details from all quotes
    const totalGasUse = quoteSplit.quotes.reduce(
      (sum, quote) => sum + (quote.gasDetails?.gasUse ?? 0n),
      0n
    );
    // Use gas price from first quote since it should be the same for all quotes
    const gasPriceWei = quoteSplit.quotes[0]?.gasDetails?.gasPriceInWei;

    // Create route string by joining all quote routes
    const routeString = routeStringForQuoteSplit(quoteSplit);

    // A simulation that executed the swap replaces the heuristic gas estimates whether the sender was funded or seeded
    let finalQuoteGasAdjusted = quoteGasAdjusted;
    let finalGasUseEstimate = totalGasUse;
    let finalGasUseEstimateQuote = gasCostInQuoteToken;
    let finalGasUseEstimateUSD = gasCostInUSD;
    if (hasSimulatedGasEstimate(quoteSplit.simulationResult)) {
      // TODO: estimatedGasUsedInQuoteToken might go negative (https://linear.app/uniswap/issue/ROUTE-453)
      if (tradeType === TradeType.ExactIn) {
        finalQuoteGasAdjusted =
          totalQuoteAmount -
          quoteSplit.simulationResult.estimatedGasUsedInQuoteToken;
      } else {
        finalQuoteGasAdjusted =
          totalQuoteAmount +
          quoteSplit.simulationResult.estimatedGasUsedInQuoteToken;
      }
      finalGasUseEstimate = quoteSplit.simulationResult.estimatedGasUsed;
      finalGasUseEstimateQuote =
        quoteSplit.simulationResult.estimatedGasUsedInQuoteToken;
      finalGasUseEstimateUSD =
        quoteSplit.simulationResult.estimatedGasUsedInUSD;

      ctx.logger.debug(
        'Simulation gas applied - updating quoteGasAdjusted amount',
        {
          quoteGasAdjusted: quoteGasAdjusted.toString(),
          finalQuoteGasAdjusted: finalQuoteGasAdjusted.toString(),
        }
      );
    }

    // TODO: ROUTE-1003 -fix uniroute to port gas estimate heurisitcs from routing
    if (quoteSplit.simulationResult?.status === SimulationStatus.FAILED) {
      finalGasUseEstimate = simulationFailedGasUse(
        chain.chainId,
        gasRegimeForChain(chain.chainId, this.chainFeatures),
        totalGasUse
      );

      // Scale gas quote token and USD estimates proportionally based on the fallback gas use
      if (totalGasUse > 0n) {
        finalGasUseEstimateQuote =
          (gasCostInQuoteToken * finalGasUseEstimate) / totalGasUse;
        finalGasUseEstimateUSD =
          (gasCostInUSD * Number(finalGasUseEstimate)) / Number(totalGasUse);
      }

      // TODO: estimatedGasUsedInQuoteToken might go negative (https://linear.app/uniswap/issue/ROUTE-453)
      if (tradeType === TradeType.ExactIn) {
        finalQuoteGasAdjusted = totalQuoteAmount - finalGasUseEstimateQuote;
      } else {
        finalQuoteGasAdjusted = totalQuoteAmount + finalGasUseEstimateQuote;
      }

      ctx.logger.debug('Simulation failed - updating quoteGasAdjusted amount', {
        quoteGasAdjusted: quoteGasAdjusted.toString(),
        finalQuoteGasAdjusted: finalQuoteGasAdjusted.toString(),
      });
    }

    // In swapsteps mode Trading owns fee math; UniRoute returns raw amounts
    // and no portion fields. Treating the portion inputs as undefined here
    // makes every downstream helper (`getPortionAmount`,
    // `getPortionQuoteAmount`, the route-portion-adjusted poolAmountOut)
    // collapse to a fee-neutral path without per-call branches.
    const effectivePortionBips = universalRouterSwapsteps
      ? undefined
      : portionBips;
    const effectivePortionRecipient = universalRouterSwapsteps
      ? undefined
      : portionRecipient;

    // Do portion amount calculations
    const tokenOutAmountIn =
      tradeType === TradeType.ExactOut ? originalAmountIn : totalQuoteAmount;
    const portionAmount = getPortionAmount(
      fotInDirectSwap,
      externalTransferFailedInDirectSwap,
      tokenOutAmountIn,
      effectivePortionBips,
      effectivePortionRecipient
    );
    const portionAmountDecimals = CurrencyAmount.fromRawAmount(
      tokenOut,
      portionAmount.toString()
    );

    // Calculate portion quote amount for ExactOut trades (needed for correction)
    const portionQuoteAmount = getPortionQuoteAmount(
      tradeType,
      totalQuoteAmount,
      originalAmountIn,
      portionAmount
    );

    // Apply corrections for ExactOut trades
    const correctedQuote = getCorrectedQuote(
      tradeType,
      totalQuoteAmount,
      portionQuoteAmount
    );
    const correctedQuoteGasAdjusted = getCorrectedQuoteGasAdjusted(
      tradeType,
      finalQuoteGasAdjusted,
      portionQuoteAmount
    );

    const quoteGasAndPortionAdjusted = getQuoteGasAndPortionAdjusted(
      tradeType,
      finalQuoteGasAdjusted,
      portionAmount
    );

    // Log portion correction details
    if (tradeType === TradeType.ExactOut && portionAmount > 0n) {
      ctx.logger.debug('Portion correction applied for ExactOut trade', {
        originalAmountIn: originalAmountIn.toString(),
        portionAmount: portionAmount.toString(),
        totalQuoteAmount: totalQuoteAmount.toString(),
        portionQuoteAmount: portionQuoteAmount.toString(),
        correctedQuote: correctedQuote.toString(),
        correctedQuoteGasAdjusted: correctedQuoteGasAdjusted.toString(),
        finalGasUseEstimateQuote: finalGasUseEstimateQuote.toString(),
      });
    }

    // Convert corrected amounts to CurrencyAmount for decimals
    const finalGasUseEstimateQuoteDecimals = CurrencyAmount.fromRawAmount(
      tradeType === TradeType.ExactIn ? tokenOut : tokenIn,
      finalGasUseEstimateQuote.toString()
    );

    // Convert corrected amounts to CurrencyAmount for decimals
    const correctedQuoteDecimals = CurrencyAmount.fromRawAmount(
      tradeType === TradeType.ExactIn ? tokenOut : tokenIn,
      correctedQuote.toString()
    );
    const correctedQuoteGasAdjustedDecimals = CurrencyAmount.fromRawAmount(
      tradeType === TradeType.ExactIn ? tokenOut : tokenIn,
      correctedQuoteGasAdjusted.toString()
    );

    const quoteGasAndPortionAdjustedDecimals = quoteGasAndPortionAdjusted
      ? CurrencyAmount.fromRawAmount(
          tradeType === TradeType.ExactIn ? tokenOut : tokenIn,
          quoteGasAndPortionAdjusted.toString()
        )
      : undefined;

    // Create an array of arrays where each inner array represents pools from one quote
    const allPools = quoteSplit.quotes.map((quote, quoteIndex) => {
      return quote.route.path.map((p, index) => {
        // Determine if we need to swap token0/token1 for this pool
        let isTokenOrderSwapped = false;

        if (index === 0) {
          // First pool: token0 must be tokenInAddress
          // 1. if input token is not native, then just assume input token is tokenInCurrencyInfo.wrappedAddress
          // 2. if input token is native
          //    a. if we only have one pool, then tokenIn is either native/wrappedAddress, whatever is present in the first pool
          //    b. if we have multiple pools, then we can figure out tokenIn to be the token0/1 of first pool that is not present in the second pool
          // after figuring out tokenIn, we can figure out isTokenOrderSwapped by checking p.token0.address !== tokenIn.address
          let inferredTokenIn: Address;

          if (!tokenInCurrencyInfo.isNative) {
            // Case 1: Input token is not native, use wrapped address
            inferredTokenIn = tokenInCurrencyInfo.wrappedAddress;
          } else {
            // Case 2: Input token is native
            if (quote.route.path.length === 1) {
              // Case 2a: Single pool - use whichever token (native/wrapped) is present in the pool
              const zeroAddress = new Address(ADDRESS_ZERO);
              inferredTokenIn =
                p.token0.equals(zeroAddress) ||
                p.token0.equals(tokenInCurrencyInfo.wrappedAddress)
                  ? p.token0
                  : p.token1;
            } else {
              // Case 2b: Multiple pools - find token in first pool that's not in second pool
              const nextPool = quote.route.path[1];
              if (
                nextPool.token0.equals(p.token0) ||
                nextPool.token1.equals(p.token0)
              ) {
                inferredTokenIn = p.token1;
              } else {
                inferredTokenIn = p.token0;
              }
            }
          }

          isTokenOrderSwapped = !p.token0.equals(inferredTokenIn);
        } else {
          // Other pools: token0 must match previous pool's token1
          const prevPool = quote.route.path[index - 1];
          // For subsequent pools, we need to track which token was the output of the previous pool
          // If the previous pool had swapped order, then token0 was the output
          // If not swapped, then token1 was the output
          const prevTokenOut =
            prevPool.token0.equals(p.token0) || prevPool.token0.equals(p.token1)
              ? prevPool.token0
              : prevPool.token1;
          isTokenOrderSwapped = !p.token0.equals(prevTokenOut);
        }

        // Get tokens in correct order
        const tokenIn = quoteSplit.tokensInfo!.get(
          isTokenOrderSwapped ? p.token1.address : p.token0.address
        )!;
        const tokenOut = quoteSplit.tokensInfo!.get(
          isTokenOrderSwapped ? p.token0.address : p.token1.address
        )!;

        const tokenInInRoute = create(TokenInRouteSchema, {
          address: tokenIn.address.address,
          decimals: tokenIn.decimals,
          symbol: tokenIn.symbol,
          chainId: chain.chainId,
          buyFeeBps: tokenIn.feeOnTransfer?.buyFeeBps?.toString(),
          sellFeeBps: tokenIn.feeOnTransfer?.sellFeeBps?.toString(),
        });

        const tokenOutInRoute = create(TokenInRouteSchema, {
          address: tokenOut.address.address,
          decimals: tokenOut.decimals,
          symbol: tokenOut.symbol,
          chainId: chain.chainId,
          buyFeeBps: tokenOut.feeOnTransfer?.buyFeeBps?.toString(),
          sellFeeBps: tokenOut.feeOnTransfer?.sellFeeBps?.toString(),
        });

        let extraPoolInfo = {};
        if (p.protocol === Protocol.V2) {
          const v2Pool = p as V2Pool;
          extraPoolInfo = {
            reserve0: {
              token: tokenInInRoute,
              quotient: isTokenOrderSwapped
                ? v2Pool.reserve1.toString()
                : v2Pool.reserve0.toString(),
            },
            reserve1: {
              token: tokenOutInRoute,
              quotient: isTokenOrderSwapped
                ? v2Pool.reserve0.toString()
                : v2Pool.reserve1.toString(),
            },
          };
        } else if (p.protocol === Protocol.V3) {
          const v3Pool = p as V3Pool;
          extraPoolInfo = {
            liquidity: v3Pool.liquidity.toString(),
            fee: v3Pool.fee.toString(),
            tickCurrent: v3Pool.tickCurrent.toString(),
            // populate both sqrtPriceX96 and sqrtRatioX96 for backward compatibility
            sqrtPriceX96: v3Pool.sqrtPriceX96.toString(),
            sqrtRatioX96: v3Pool.sqrtPriceX96.toString(),
          };
        } else if (p.protocol === Protocol.V4) {
          const v4Pool = p as V4Pool;
          extraPoolInfo = {
            liquidity: v4Pool.liquidity.toString(),
            fee: v4Pool.fee.toString(),
            tickCurrent: v4Pool.tickCurrent.toString(),
            tickSpacing: v4Pool.tickSpacing.toString(),
            // populate both sqrtPriceX96 and sqrtRatioX96 for backward compatibility
            sqrtPriceX96: v4Pool.sqrtPriceX96.toString(),
            sqrtRatioX96: v4Pool.sqrtPriceX96.toString(),
            hooks: v4Pool.hooks,
            ...(isZlcaHookSettleBeforeSwapForTrade(
              chain.chainId,
              v4Pool.hooks,
              tradeType === TradeType.ExactIn
            ) && {
              settleBeforeSwap: true,
            }),
          };
        }

        // Calculate pool's amountIn/Out using pre-calculated amounts
        let poolAmountIn: string | undefined;
        let poolAmountOut: string | undefined;
        if (index === 0) {
          poolAmountIn =
            tradeType === TradeType.ExactIn
              ? quoteAmountsIn[quoteIndex].toString()
              : quote.amount.toString();
        }
        if (index === quote.route.path.length - 1) {
          // Calculate the portion amount for this specific route's quote
          const routePortionAmount = getPortionAmount(
            fotInDirectSwap,
            externalTransferFailedInDirectSwap,
            quote.amount,
            effectivePortionBips,
            effectivePortionRecipient
          );
          assert(
            tradeType === TradeType.ExactIn
              ? quote.amount >= routePortionAmount
              : true,
            'Quote amount must be greater than route portion amount'
          );
          poolAmountOut =
            tradeType === TradeType.ExactIn
              ? // For ExactIn, we need to adjust last pool's amountOut to account for portion
                // This is to be on parity with RoutinApi, which deducts portion from the final output amount on ExactIn trades
                // UI reads this value to show user the final expected output amount after portion deduction
                // See https://github.com/Uniswap/smart-order-router/blob/main/src/routers/alpha-router/functions/best-swap-route.ts#L810
                (quote.amount - routePortionAmount).toString()
              : quoteAmountsIn[quoteIndex].toString();
        }

        return create(PoolInRouteSchema, {
          type: protocolToPoolTypeString(p.protocol),
          address: p.address.address,
          tokenIn: tokenInInRoute,
          tokenOut: tokenOutInRoute,
          amountIn: poolAmountIn?.toString(),
          amountOut: poolAmountOut?.toString(),
          ...extraPoolInfo,
        });
      });
    });

    // Filter out V4 pools with fake tick spacing after constructing allPools
    // This is temporary until we remove fake eth/weth connector (once eth/weth hooks are enabled on all chains)
    // TODO: https://linear.app/uniswap/issue/ROUTE-741
    const filteredAllPools = allPools.map((pools, quoteIndex) => {
      const filtered = pools.filter(pool => {
        // Skip fake eth/weth V4 pools with fake tick spacing
        if (
          pool.type === protocolToPoolTypeString(Protocol.V4) &&
          pool.tickSpacing === FAKE_TICK_SPACING.toString()
        ) {
          return false;
        }
        return true; // Keep this pool
      });

      if (filtered.length === 0) return filtered;

      const quote = quoteSplit.quotes[quoteIndex];

      // If the original first pool was a fake pool (filtered out), the new first
      // pool won't have amountIn populated — re-assign it here.
      const firstPool = filtered[0];
      if (!firstPool.amountIn) {
        firstPool.amountIn =
          tradeType === TradeType.ExactIn
            ? quoteAmountsIn[quoteIndex].toString()
            : quote.amount.toString();
      }

      // If the original last pool was a fake pool (filtered out), the new last
      // pool won't have amountOut populated — re-assign it here.
      const lastPool = filtered[filtered.length - 1];
      if (!lastPool.amountOut) {
        const routePortionAmount = getPortionAmount(
          fotInDirectSwap,
          externalTransferFailedInDirectSwap,
          quote.amount,
          effectivePortionBips,
          effectivePortionRecipient
        );
        assert(
          tradeType === TradeType.ExactIn
            ? quote.amount >= routePortionAmount
            : true,
          'Quote amount must be greater than route portion amount'
        );
        lastPool.amountOut =
          tradeType === TradeType.ExactIn
            ? (quote.amount - routePortionAmount).toString()
            : quoteAmountsIn[quoteIndex].toString();
      }

      return filtered;
    });

    // Build swapSteps when in swapsteps mode. Trading owns fee math here, so
    // the factory output is fee-neutral by construction. Errors (unsupported
    // protocol/tradeType combos like MIXED EXACT_OUT) are logged and we fall
    // back to an empty swapSteps array — the legacy `methodParameters` and
    // route remain authoritative for those cases.
    let internalSwapSteps: SwapStep[] = [];
    if (universalRouterSwapsteps) {
      try {
        internalSwapSteps = buildSwapSteps(
          quoteSplit,
          tradeType,
          amountIn,
          tokenInCurrencyInfo,
          tokenOutCurrencyInfo,
          universalRouterVersion
        );
      } catch (err) {
        await ctx.metrics.count(
          buildMetricKey('buildSwapStepsResponseFailed'),
          1,
          {tags: [`chain:${chain.chainId}`]}
        );
        ctx.logger.warn('Failed to build swapSteps; returning empty list', {
          error: err instanceof Error ? err.message : String(err),
          tradeType,
          chain: chain.chainId,
        });
      }
    }
    // Emit the SDK SwapStep[] shape verbatim ({type,...}/{action,...}) as
    // google.protobuf.Struct, rather than the proto oneof wrapper. protobuf-es
    // v2 represents a Struct field as a plain JsonObject, so round-trip through
    // JSON to strip class instances / bigints before assigning.
    const swapStepStructs = internalSwapSteps.map(
      step => JSON.parse(JSON.stringify(step)) as JsonObject
    );

    // In swapsteps mode Trading owns fee math and exposes portion fields itself,
    // so UniRoute omits them; otherwise populate the legacy fields.
    const portionFields = universalRouterSwapsteps
      ? {}
      : {
          portionBips,
          portionRecipient,
          portionAmount: portionAmount.toString(),
          portionAmountDecimals: portionAmountDecimals.toExact(),
        };

    const hookMinGasLimit = await this.hookMinSwapGasLimit(
      ctx,
      chain,
      quoteSplit
    );

    // Finally construct and return the QuoteResponse
    const quoteResponse = create(QuoteResponseSchema, {
      blockNumber: blockNumber.toString(),
      quoteAmount: correctedQuote.toString(),
      quoteAmountDecimals: correctedQuoteDecimals.toExact(),
      quoteGasAdjusted: correctedQuoteGasAdjusted.toString(),
      quoteGasAdjustedDecimals: correctedQuoteGasAdjustedDecimals.toExact(),
      quoteGasAndPortionAdjusted: quoteGasAndPortionAdjusted?.toString(),
      quoteGasAndPortionAdjustedDecimals:
        quoteGasAndPortionAdjustedDecimals?.toExact(),
      gasPriceWei: gasPriceWei?.toString(),
      gasUseEstimate: finalGasUseEstimate.toString(),
      gasUseEstimateQuote: finalGasUseEstimateQuote.toString(),
      gasUseEstimateQuoteDecimals: finalGasUseEstimateQuoteDecimals.toExact(),
      gasUseEstimateUSD: finalGasUseEstimateUSD.toString(),
      routeString,
      route: filteredAllPools.map(pools => create(RouteSchema, {pools})),
      perHopSlippage: PerHopSlippage.OFF,
      hitsCachedRoutes: usedCachedRoutes,
      debugInfo: debugInfo,
      routeCandidates,
      simulationStatus: quoteSplit.simulationResult?.status.toString(),
      simulationError: isSimulationError(quoteSplit.simulationResult?.status),
      simulationDescription: quoteSplit.simulationResult?.description,
      methodParameters: create(MethodParametersSchema, {
        to: quoteSplit.swapInfo?.methodParameters?.to,
        calldata: quoteSplit.swapInfo?.methodParameters?.calldata,
        value: quoteSplit.swapInfo?.methodParameters?.value,
      }),
      ...portionFields,
      swapSteps: swapStepStructs,
      priceImpact: this.formatPriceImpact(quoteSplit.swapInfo?.priceImpact),
      quoteId: ctx.requestId,
      usdBucket: usdBucket.toString(),
      minGasLimit: hookMinGasLimit?.toString(),
    });

    // Log detailed error if simulation failed
    if (quoteSplit.simulationResult?.status === SimulationStatus.FAILED) {
      ctx.logger.error(
        'Quote with Simulation failed - Request/QuoteResponse details',
        {
          tokenIn: tokenInCurrencyInfo.wrappedAddress.address,
          tokenInIsNative: tokenInCurrencyInfo.isNative,
          tokenOut: tokenOutCurrencyInfo.wrappedAddress.address,
          tokenOutIsNative: tokenOutCurrencyInfo.isNative,
          tradeType: tradeType,
          amountIn: amountIn.toString(),
          slippageTolerance: slippageTolerance,
          chainId: chain.chainId,
          blockNumber: quoteResponse.blockNumber,
          quoteAmount: quoteResponse.quoteAmount,
          quoteAmountDecimals: quoteResponse.quoteAmountDecimals,
          quoteGasAdjusted: quoteResponse.quoteGasAdjusted,
          quoteGasAdjustedDecimals: quoteResponse.quoteGasAdjustedDecimals,
          quoteGasAndPortionAdjusted: quoteResponse.quoteGasAndPortionAdjusted,
          quoteGasAndPortionAdjustedDecimals:
            quoteResponse.quoteGasAndPortionAdjustedDecimals,
          gasPriceWei: quoteResponse.gasPriceWei,
          gasUseEstimate: quoteResponse.gasUseEstimate,
          gasUseEstimateQuote: quoteResponse.gasUseEstimateQuote,
          gasUseEstimateQuoteDecimals:
            quoteResponse.gasUseEstimateQuoteDecimals,
          gasUseEstimateUSD: quoteResponse.gasUseEstimateUSD,
          routeString: quoteResponse.routeString,
          hitsCachedRoutes: quoteResponse.hitsCachedRoutes,
          simulationStatus: quoteResponse.simulationStatus,
          simulationError: quoteResponse.simulationError,
          simulationDescription: quoteResponse.simulationDescription,
          portionBips: quoteResponse.portionBips,
          portionRecipient: quoteResponse.portionRecipient,
          portionAmount: quoteResponse.portionAmount,
          portionAmountDecimals: quoteResponse.portionAmountDecimals,
          priceImpact: quoteResponse.priceImpact,
          quoteId: quoteResponse.quoteId,
          usdBucket: quoteResponse.usdBucket,
          methodParameters: quoteResponse.methodParameters
            ? {
                to: quoteResponse.methodParameters.to,
                calldata: quoteResponse.methodParameters.calldata,
                value: quoteResponse.methodParameters.value,
              }
            : undefined,
        }
      );
    }

    return quoteResponse;
  }

  /**
   * Builds the routeCandidates response entries: quoted alternatives the
   * router considered but did NOT serve. The served split and any split
   * proven unviable (failed simulation, or failed trade build/encoding) are
   * excluded. Ranked best-first by each candidate's own quoteGasAdjusted
   * when every candidate has gas details, otherwise by raw quoteAmount for
   * ALL candidates — a single scale, never mixed (per-candidate fallback
   * would rank gas-details-missing candidates artificially high). Highest
   * output first for EXACT_IN, lowest required input first for EXACT_OUT.
   * The gas-adjusted math mirrors the response's quoteGasAdjusted semantics
   * (EXACT_OUT adds gas), NOT SimpleQuoteSelector's internal ordering —
   * candidate order is consistent with the displayed amounts rather than a
   * replay of the selection pass. Amounts are quoter estimates — not the
   * simulation/portion-corrected values the served quote carries.
   */
  private constructRouteCandidates(
    bestQuoteCandidates: QuoteSplit[],
    tradeType: TradeType,
    servedQuote: QuoteSplit,
    unviableRouteStrings: string[]
  ): RouteCandidate[] {
    const excludedRouteStrings = new Set([
      routeStringForQuoteSplit(servedQuote),
      ...unviableRouteStrings,
    ]);
    const ascending = tradeType === TradeType.ExactOut;
    const candidates = bestQuoteCandidates
      .map(quoteSplit => ({
        quoteSplit,
        routeString: routeStringForQuoteSplit(quoteSplit),
      }))
      .filter(({routeString}) => !excludedRouteStrings.has(routeString))
      .map(({quoteSplit, routeString}) => {
        const quoteAmount = totalQuoteAmountForQuoteSplit(quoteSplit);
        const hasFullGasDetails = quoteSplit.quotes.every(
          quote => quote.gasDetails?.gasCostInQuoteToken !== undefined
        );
        const gasCostInQuoteToken = quoteSplit.quotes.reduce(
          (sum, quote) => sum + (quote.gasDetails?.gasCostInQuoteToken ?? 0n),
          0n
        );
        return {
          routeString,
          quoteAmount,
          quoteGasAdjusted: hasFullGasDetails
            ? tradeType === TradeType.ExactIn
              ? quoteAmount - gasCostInQuoteToken
              : quoteAmount + gasCostInQuoteToken
            : undefined,
        };
      });
    // Rank on one scale only: gas-adjusted when every candidate has it,
    // otherwise raw for all.
    const rankGasAdjusted = candidates.every(
      candidate => candidate.quoteGasAdjusted !== undefined
    );
    return candidates
      .sort((a, b) => {
        const aKey = rankGasAdjusted ? a.quoteGasAdjusted! : a.quoteAmount;
        const bKey = rankGasAdjusted ? b.quoteGasAdjusted! : b.quoteAmount;
        if (aKey === bKey) return 0;
        const aFirst = ascending ? aKey < bKey : aKey > bKey;
        return aFirst ? -1 : 1;
      })
      .slice(0, MAX_ROUTE_CANDIDATES)
      .map(candidate =>
        create(RouteCandidateSchema, {
          routeString: candidate.routeString,
          quoteAmount: candidate.quoteAmount.toString(),
          quoteGasAdjusted: candidate.quoteGasAdjusted?.toString(),
        })
      );
  }

  private constructDebugInfo(
    routes: RouteBasic<Pool>[],
    bestQuoteCandidates: QuoteSplit[]
  ): DebugInfo {
    // Map and sort route candidates by totalQuoteAmount in descending order
    const sortedRouteCandidates = bestQuoteCandidates
      .map(quoteSplit => {
        const routeString = routeStringForQuoteSplit(quoteSplit);
        const totalQuoteAmount = totalQuoteAmountForQuoteSplit(quoteSplit);
        return {
          routeString,
          totalQuoteAmount,
        };
      })
      .sort((a, b) => {
        // Sort in descending order (highest to lowest)
        return a.totalQuoteAmount > b.totalQuoteAmount
          ? -1
          : a.totalQuoteAmount < b.totalQuoteAmount
            ? 1
            : 0;
      });

    return create(DebugInfoSchema, {
      routesConsidered: routes.map(r => r.toString()),
      routeCandidates: sortedRouteCandidates.map(candidate =>
        create(DebugRouteCandidateSchema, {
          routeString: candidate.routeString,
          quoteAmount: candidate.totalQuoteAmount.toString(),
        })
      ),
    });
  }

  /**
   * The calldata a candidate is simulated with: the encodeSwaps calldata in
   * swapsteps mode, falling back to the legacy encoder when that build fails,
   * and the legacy calldata otherwise.
   */
  private async buildSimulationMethodParameters(
    ctx: Context,
    swapOptions: SwapOptionsUniversalRouter,
    trade: Trade<Currency, Currency, SdkTradeType>,
    quoteSplit: QuoteSplit,
    tradeType: TradeType,
    amountIn: bigint,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    chainId: ChainId,
    metricTags: string[],
    universalRouterVersion: UniversalRouterVersion | undefined,
    universalRouterSwapsteps: boolean
  ): Promise<SDKMethodParameters> {
    if (!universalRouterSwapsteps) {
      return buildSwapMethodParameters(ctx, swapOptions, chainId, trade);
    }
    try {
      // Simulate the encodeSwaps calldata, but opt out of the
      // 0-slippage minHopPriceX36 floor — it reverts on normal
      // quote→sim price drift (spurious sim failures). The response
      // steps keep the floor; Trading re-derives it with slippage.
      const swapSteps = buildSwapSteps(
        quoteSplit,
        tradeType,
        amountIn,
        tokenInCurrencyInfo,
        tokenOutCurrencyInfo,
        universalRouterVersion,
        false // opt out of minHopPriceX36 for simulation
      );
      // The spec's routing.amount funds the router (Permit2 pull /
      // msg.value) and must equal Σ leg amounts: buildSwapSteps
      // allocates the raw amountIn, while trade.inputAmount floors
      // each split route independently (up to nRoutes-1 wei short).
      const spec = buildSwapSpecification({
        swapOptions,
        inputAmount:
          tradeType === TradeType.ExactIn
            ? CurrencyAmount.fromRawAmount(
                trade.inputAmount.currency,
                amountIn.toString()
              )
            : trade.inputAmount,
        outputAmount: trade.outputAmount,
        tradeType:
          tradeType === TradeType.ExactIn
            ? SdkTradeType.EXACT_INPUT
            : SdkTradeType.EXACT_OUTPUT,
        chainId,
      });
      return buildSwapStepsMethodParameters(swapSteps, spec, chainId);
    } catch (swapStepsError) {
      // Factory/encoder error (e.g. MIXED EXACT_OUT): simulate the legacy
      // calldata so the request still yields a quote. Response swapSteps
      // are handled independently in populateQuoteResponse.
      await ctx.metrics.count(
        buildMetricKey('buildSwapStepsCalldataFailed'),
        1,
        {tags: metricTags}
      );
      ctx.logger.warn(
        'swapSteps calldata build failed; simulating legacy calldata instead',
        {
          error:
            swapStepsError instanceof Error
              ? swapStepsError.message
              : String(swapStepsError),
          chain: chainId,
        }
      );
      return buildSwapMethodParameters(ctx, swapOptions, chainId, trade);
    }
  }

  private async simulateAndPopulateBestQuote(
    chain: Chain,
    tokenInCurrencyInfo: CurrencyInfo,
    tokenOutCurrencyInfo: CurrencyInfo,
    amountIn: bigint,
    tradeType: TradeType,
    topNQuotes: QuoteSplit[],
    tokensInfo: Map<string, Erc20Token | null>,
    request: QuoteRequest,
    ctx: Context,
    metricTags: string[],
    gasPrice?: bigint,
    blockNumber?: number,
    permit2Disabled = false,
    universalRouterVersion?: UniversalRouterVersion,
    universalRouterSwapsteps: boolean = false,
    resolvedStateOverrides?: ResolvedStateOverride[],
    underDeliveryToleranceBps?: number,
    // `routeStringForQuoteSplit` ids an earlier search of this request
    // rejected for under-delivery: never simulated again or used as fallback.
    rejectedCandidateIds: ReadonlySet<string> = new Set()
  ): Promise<SimulatedCandidates> {
    if (topNQuotes.length === 0) {
      return {
        bestQuote: undefined,
        simulationPassed: false,
        unviableRouteStrings: [],
        underDeliveredPoolPathKeys: [],
        underDeliveredCandidateIds: [],
        underDeliveryRejected: false,
        simulationAttempts: 0,
      };
    }

    // Simulation metrics carry a bounded swapSteps tag so swapsteps-mode
    // simulation success rate is trackable separately.
    const simulationMetricTags = [
      ...metricTags,
      `swapSteps:${universalRouterSwapsteps}`,
    ];

    let bestQuote: QuoteSplit | undefined;
    let simulationPassed = false;
    let simulationAttempts = 0;
    let simulationSuccesses = 0;
    let simulationFailures = 0;
    let seededFailures = 0;
    const failedRoutes: string[] = [];
    // Splits whose trade could not be built/encoded (logged individually at
    // the failure site) — tracked separately from simulation failures so the
    // sim-failure warn log keeps its exact signature.
    const buildFailedRoutes: string[] = [];
    // The swapInfo each built candidate is served with
    const swapInfoByCandidate = new Map<QuoteSplit, SwapInfo>();
    // A split's shortfall cannot be pinned on one leg (a healthy majority leg
    // fails beside a trap minority one), so only single-path rejections
    // exclude a path; a rejected split excludes only itself.
    const underDeliveredPoolPathKeys = new Set<string>();
    const underDeliveredCandidates = new Set<QuoteSplit>();
    const containsUnderDeliveredPath = (candidate: QuoteSplit) =>
      candidate.quotes.some(quote =>
        underDeliveredPoolPathKeys.has(quote.route.poolPathKey())
      );

    let swapOptions: SwapOptionsUniversalRouter | undefined;

    const swapOptionsInput = {
      chainId: chain.chainId,
      tradeType: tradeType,
      amountIn: request.amount,
      tokenInWrappedAddress: tokenInCurrencyInfo.wrappedAddress.address,
      slippageTolerance: request.slippageTolerance?.toString(),
      portionBips: request.portionBips,
      portionRecipient: request.portionRecipient,
      deadline: request.deadline,
      recipient: request.recipient,
      permitSignature: request.permitSignature,
      permitNonce: request.permitNonce,
      permitExpiration: request.permitExpiration,
      permitAmount: request.permitAmount,
      permitSigDeadline: request.permitSigDeadline,
      simulateFromAddress: request.simulateFromAddress,
      permit2Disabled: permit2Disabled,
      tokenInIsNative: tokenInCurrencyInfo.isNative,
      universalRouterSwapsteps,
    };

    if (
      universalRouterVersion === undefined ||
      universalRouterVersion === UniversalRouterVersion.V2_0
    ) {
      swapOptions =
        SwapOptionsFactory.createUniversalRouterOptions_2_0(swapOptionsInput);
    } else if (universalRouterVersion === UniversalRouterVersion.V2_1_1) {
      swapOptions =
        SwapOptionsFactory.createUniversalRouterOptions_2_1_1(swapOptionsInput);
    } else if (universalRouterVersion === UniversalRouterVersion.V2_1_2) {
      // UR 2.1.2 is a byte-identical redeploy of 2.1.1 at new addresses:
      // same encoding and swap options, only the router address differs.
      swapOptions =
        SwapOptionsFactory.createUniversalRouterOptions_2_1_2(swapOptionsInput);
    } else if (universalRouterVersion === UniversalRouterVersion.V2_2_0) {
      // UR 2.2 (permissioned-pool support) — build swap options so the
      // route is simulated and calldata is produced, rather than skipped.
      // Opted into via the `x-universal-router-version: 2.2.0` request header.
      swapOptions =
        SwapOptionsFactory.createUniversalRouterOptions_2_2_0(swapOptionsInput);
    } else if (request.simulateFromAddress) {
      ctx.logger.warn(
        'Simulation skipped: universalRouterVersion does not support simulation',
        {
          universalRouterVersion,
        }
      );
      await ctx.metrics.count(
        buildMetricKey('SimulationSkippedByRouterVersion'),
        1,
        {
          tags: [
            ...metricTags,
            `routerVersion:${universalRouterVersion ?? 'undefined'}`,
          ],
        }
      );
    }

    // Simulated beside or in place of the served calldata, this puts the
    // swap's amount limit at the tolerance instead of the caller's slippage,
    // so the swap reverts on it when the route misses its quote by more than
    // the tolerance. A balance-checked minimum (a V2 swap's, or the SWEEP
    // floor when the router holds the output) is checked after the output
    // token's buy tax, so the tax is added for the share of the quote that
    // does not already have it taken off (`isQuoteNetOfEndpointFees`). With
    // an exact-in portion fee the SDK checks the gross minimum against the
    // router's balance after PAY_PORTION, so the fee is added too.
    const tokenOutInfo = tokensInfo.get(
      tokenOutCurrencyInfo.wrappedAddress.toString()
    );
    const tokenOutBuyFeeBps = tokenOutInfo?.feeOnTransfer?.buyFeeBps ?? 0;
    const tokenOutTransferFeeUnmeasurable =
      tokenOutInfo?.transferFeeUnmeasurable === true;
    const underDeliveryProbeSwapOptionsFor = (
      candidate: QuoteSplit,
      routerCustodiesOutput: boolean
    ): SwapOptionsUniversalRouter | undefined =>
      swapOptions !== undefined && underDeliveryToleranceBps !== undefined
        ? {
            ...swapOptions,
            slippageTolerance: [
              ...(swapOptions.fee === undefined
                ? []
                : [swapOptions.fee].flat().map(({fee}) => fee)),
              uncountedOutputBuyTax(
                this.serviceConfig,
                candidate.quotes,
                tradeType,
                routerCustodiesOutput,
                tokenOutBuyFeeBps
              ),
            ].reduce(
              (tolerance, fee) => tolerance.add(fee),
              new Percent(underDeliveryToleranceBps, BPS_PER_UNIT)
            ),
          }
        : undefined;

    if (
      this.serviceConfig.Simulation.Enabled &&
      swapOptions?.simulate?.fromAddress
    ) {
      for (const quoteSplit of topNQuotes) {
        if (containsUnderDeliveredPath(quoteSplit)) {
          this.countUnderDeliveryCheck(
            ctx,
            chain.chainId,
            TAG_STATUS_FAILURE,
            'reason:blamed_path'
          );
          continue;
        }
        if (rejectedCandidateIds.has(routeStringForQuoteSplit(quoteSplit))) {
          this.countUnderDeliveryCheck(
            ctx,
            chain.chainId,
            TAG_STATUS_FAILURE,
            'reason:rejected_candidate'
          );
          continue;
        }
        const simulationStartTime = Date.now();
        const allTokensInfo = await fetchAllInvolvedTokens(
          quoteSplit.quotes,
          this.tokenHandler,
          chain,
          ctx,
          tokensInfo
        );

        // Note: We need to update the quote with the latest pool details (needed to create trade properly)
        await updateQuoteSplitWithFreshPoolDetails(
          this.freshPoolDetailsWrapper,
          quoteSplit,
          chain,
          ctx,
          metricTags,
          blockNumber
        );

        // Now build the trade
        const {tokenInCurrency, tokenOutCurrency} =
          convertCurrencyInfoToSdkCurrency(
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            chain.chainId,
            allTokensInfo
          );

        let trade;
        try {
          trade = buildTrade(
            tokenInCurrency,
            tokenOutCurrency,
            amountIn,
            chain.chainId,
            allTokensInfo,
            tradeType === TradeType.ExactIn
              ? SdkTradeType.EXACT_INPUT
              : SdkTradeType.EXACT_OUTPUT,
            quoteSplit,
            true, // percentageSumCheck
            ctx
          );
        } catch (error) {
          await ctx.metrics.count(buildMetricKey('buildTradeFailed'), 1, {
            tags: metricTags,
          });
          ctx.logger.error('Error building trade', {
            error: error.toString(),
            tokenInIsNative: tokenInCurrencyInfo.isNative,
            tokenInWrappedAddress: tokenInCurrencyInfo.wrappedAddress.address,
            tokenOutIsNative: tokenOutCurrencyInfo.isNative,
            tokenOutWrappedAddress: tokenOutCurrencyInfo.wrappedAddress.address,
            amountIn: amountIn.toString(),
            chainId: chain.chainId,
            quoteSplit: quoteSplit.quotes
              .map(q => q.route.toString())
              .join(', '),
            tradeType,
            metricTags,
          });
          // Unbuildable trade — record so it never surfaces as a viable
          // route candidate, then continue with the next candidate quote.
          buildFailedRoutes.push(routeStringForQuoteSplit(quoteSplit));
          continue;
        }

        // Get our method parameters
        let methodParameters: SDKMethodParameters;
        let probeMethodParameters: SDKMethodParameters | undefined;
        let routerCustodiesOutput = false;
        let underDeliveryProbeSwapOptions:
          | SwapOptionsUniversalRouter
          | undefined;
        let simulatesServedCalldata = false;
        try {
          // Only asked when a probe would add a buy tax. Inside the try: the
          // SDK validates the options here as it does when encoding, and a
          // candidate it refuses fails like an unencodable one.
          routerCustodiesOutput =
            underDeliveryToleranceBps !== undefined &&
            tokenOutBuyFeeBps > 0 &&
            tradeType === TradeType.ExactIn &&
            routerCustodiesExactInOutput(trade, swapOptions);
          underDeliveryProbeSwapOptions = underDeliveryProbeSwapOptionsFor(
            quoteSplit,
            routerCustodiesOutput
          );
          // A caller limit tighter than the probe's can revert where the
          // probe passes, so their own calldata is simulated too and its
          // result reported.
          simulatesServedCalldata =
            underDeliveryProbeSwapOptions !== undefined &&
            swapOptions.slippageTolerance.lessThan(
              underDeliveryProbeSwapOptions.slippageTolerance
            );
          const encode = (options: SwapOptionsUniversalRouter) =>
            this.buildSimulationMethodParameters(
              ctx,
              options,
              trade,
              quoteSplit,
              tradeType,
              amountIn,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              chain.chainId,
              metricTags,
              universalRouterVersion,
              universalRouterSwapsteps
            );
          methodParameters = await encode(swapOptions);
          probeMethodParameters =
            underDeliveryProbeSwapOptions === undefined
              ? undefined
              : await encode(underDeliveryProbeSwapOptions);
        } catch (error) {
          // Call to UR might fail if not enough reserves in v2 - continue to next quote
          await ctx.metrics.count(
            buildMetricKey('buildSwapMethodParametersFailed'),
            1,
            {
              tags: metricTags,
            }
          );
          ctx.logger.debug('Error building swap method parameters', {
            error,
            quoteSplitRoutes: quoteSplit.quotes.map(q => q.route.toString()),
            quoteSplitAmounts: quoteSplit.quotes.map(q => q.amount.toString()),
            swapOptions: JSON.stringify(swapOptions),
            tradeInputAmount: trade.inputAmount.toExact(),
            tradeOutputAmount: trade.outputAmount.toExact(),
            tradeRoutes: trade.swaps.map(s =>
              s.route.path
                .map(p => ('address' in p ? p.address : p.symbol))
                .join(' -> ')
            ),
          });
          // Unencodable swap — record so it never surfaces as a viable
          // route candidate.
          buildFailedRoutes.push(routeStringForQuoteSplit(quoteSplit));
          continue;
        }

        // TODO: ROUTE-886 - fix v4 midPrice calculation in SDK
        // Temporary fix to make sure we don't throw an error and return a quote with priceImpact = 0
        let priceImpact = 0.0;
        try {
          priceImpact = Number(trade.priceImpact.toFixed());
        } catch (e) {
          await ctx.metrics.count(
            buildMetricKey('PriceImpactCalculationFailed'),
            1,
            {
              tags: metricTags,
            }
          );
          ctx.logger.error('Error calculating priceImpact for trade', {
            error: String(e),
            tradeType,
            tokenIn: tokenInCurrencyInfo.wrappedAddress.address,
            tokenOut: tokenOutCurrencyInfo.wrappedAddress.address,
            tokenInIsNative: tokenInCurrencyInfo.isNative,
            tokenOutIsNative: tokenOutCurrencyInfo.isNative,
            routes: trade.routes.map((route, idx) => ({
              routeIndex: idx,
              input: route.input.symbol,
              output: route.output.symbol,
              pools: route.pools.map((pool, poolIdx) => ({
                poolIndex: poolIdx,
                token0: pool.token0.symbol,
                token1: pool.token1.symbol,
                token0Address: pool.token0.wrapped.address,
                token1Address: pool.token1.wrapped.address,
                token0decimals: pool.token0.decimals,
                token1decimals: pool.token1.decimals,
                token0isNative: pool.token0.isNative,
                token1isNative: pool.token1.isNative,
                chainId: pool.chainId,
              })),
            })),
            quoteSplitRoutes: quoteSplit.quotes.map(q => q.route.toString()),
          });
        }

        const swapInfo = new SwapInfo(
          tokenInCurrencyInfo.wrappedAddress.address,
          tokenOutCurrencyInfo.wrappedAddress.address,
          tokenInCurrency.isNative,
          tokenOutCurrency.isNative,
          amountIn,
          tradeType,
          priceImpact,
          methodParameters
        );

        swapInfoByCandidate.set(quoteSplit, swapInfo);

        const simulationQuote: QuoteSplit = {
          ...quoteSplit,
          swapInfo:
            probeMethodParameters === undefined
              ? swapInfo
              : new SwapInfo(
                  swapInfo.tokenInWrappedAddress,
                  swapInfo.tokenOutWrappedAddress,
                  swapInfo.tokenInIsNative,
                  swapInfo.tokenOutIsNative,
                  swapInfo.inputAmount,
                  swapInfo.tradeType,
                  swapInfo.priceImpact,
                  probeMethodParameters
                ),
          tokensInfo: allTokensInfo,
        };

        // And let's simulate!
        simulationAttempts++;
        const simulate = (candidate: QuoteSplit, measureDelivery: boolean) =>
          this.simulator.simulate(
            chain.chainId,
            {...swapOptions, measureDelivery},
            candidate,
            tokenInCurrencyInfo,
            tokenOutCurrencyInfo,
            amountIn,
            totalQuoteAmountForQuoteSplit(candidate),
            ctx,
            gasPrice,
            blockNumber,
            resolvedStateOverrides
          );
        const servedQuote: QuoteSplit = {
          ...quoteSplit,
          swapInfo,
          tokensInfo: allTokensInfo,
        };
        // Delivery is measured on the simulation whose result is reported
        // for a passing candidate: the served calldata's when it is simulated
        // beside the probe, the probe's otherwise.
        const measuresDelivery = underDeliveryToleranceBps !== undefined;
        const simulatesServedBesideProbe =
          probeMethodParameters !== undefined && simulatesServedCalldata;
        const [simulated, besideProbeSimulated] = await Promise.all([
          simulate(
            simulationQuote,
            measuresDelivery && !simulatesServedBesideProbe
          ),
          simulatesServedBesideProbe
            ? simulate(servedQuote, measuresDelivery)
            : Promise.resolve(undefined),
        ]);
        const probeReverted =
          underDeliveryToleranceBps !== undefined &&
          revertedOnAmountLimit(simulated.simulationResult);
        // An output token whose tax the detector could not measure may be
        // taxed, so its probe floor carries no tax and a taxed route reverts
        // on it. The reject is skipped for such a token, unless the route
        // passes through an uncommon intermediate, where a wrapper trap
        // would sit: that shortfall is the one this check exists for.
        const skipsForUnknownTax =
          probeReverted &&
          tokenOutTransferFeeUnmeasurable &&
          !routesHaveUncommonIntermediate(
            chain.chainId,
            quoteSplit.quotes.map(quote => quote.route),
            tokenInCurrencyInfo.wrappedAddress,
            tokenOutCurrencyInfo.wrappedAddress
          );
        const underDelivered = probeReverted && !skipsForUnknownTax;
        if (skipsForUnknownTax) {
          this.countUnderDeliveryCheck(
            ctx,
            chain.chainId,
            TAG_STATUS_FAILURE,
            'reason:unknown_token_tax'
          );
        }
        // A skipped probe answers nothing for the candidate, so the served
        // calldata is simulated (unless it already was) and its result
        // reported, as without the check.
        const servedSimulated =
          skipsForUnknownTax && besideProbeSimulated === undefined
            ? await simulate(servedQuote, false)
            : besideProbeSimulated;
        const simulatedQuote: QuoteSplit = {
          ...(underDelivered || servedSimulated === undefined
            ? simulated
            : servedSimulated),
          swapInfo,
        };

        // Log simulation latency and status
        const simulationLatency = Date.now() - simulationStartTime;
        const simulationStatus =
          simulatedQuote.simulationResult?.status ??
          SimulationStatus.UNATTEMPTED;
        await ctx.metrics.dist(
          buildMetricKey('SimulationLatency.dist'),
          simulationLatency,
          {
            tags: [
              ...simulationMetricTags,
              `simulationStatus:${SimulationStatus[simulationStatus]}`,
            ],
          }
        );

        // TODO: Check what other SimulationStatus values we want to handle/try more quotes
        if (
          underDelivered ||
          simulatedQuote.simulationResult?.status === SimulationStatus.FAILED
        ) {
          simulationFailures++;
          failedRoutes.push(routeStringForQuoteSplit(quoteSplit));
          if (underDelivered) {
            underDeliveredCandidates.add(quoteSplit);
            if (quoteSplit.quotes.length === 1) {
              underDeliveredPoolPathKeys.add(
                quoteSplit.quotes[0].route.poolPathKey()
              );
            }
            this.countUnderDeliveryCheck(
              ctx,
              chain.chainId,
              TAG_STATUS_FAILURE,
              'reason:under_delivery'
            );
            ctx.logger.warn(
              'Simulated candidate delivers less than its quote; trying the next candidate',
              {
                simulationStatus: simulatedQuote.simulationResult?.status,
                toleranceBps: underDeliveryToleranceBps,
                // The probe's whole tolerance: the check's, the output
                // token's buy tax and any portion fee.
                probeTolerancePercent:
                  underDeliveryProbeSwapOptions?.slippageTolerance.toFixed(4),
                tokenOutBuyFeeBps,
                routerCustodiesOutput,
                tokenOutTransferFeeUnmeasurable,
                ...probeAmountLimitOf(
                  trade,
                  tradeType,
                  underDeliveryProbeSwapOptions?.slippageTolerance
                ),
                revertError:
                  simulatedQuote.simulationResult?.amountLimitRevert?.errorName,
                revertArgs:
                  simulatedQuote.simulationResult?.amountLimitRevert?.args,
                routerBalanceFloorReverted:
                  simulatedQuote.simulationResult
                    ?.routerBalanceFloorReverted === true,
                quoteBlock: blockNumber,
                quoteSplit: simulatedQuote.quotes.map(q => q.route.toString()),
                quoteAmount:
                  totalQuoteAmountForQuoteSplit(simulatedQuote).toString(),
                chain: chain.chainId,
              }
            );
          } else {
            // Per-quote sim failure during multi-route pass; other routes still try — diagnostic, not server error.
            ctx.logger.warn('Simulation failed for quote:', {
              error: simulatedQuote.simulationResult?.description,
              quoteSplit: simulatedQuote.quotes.map(q => q.route.toString()),
              methodParameters: simulatedQuote.swapInfo?.methodParameters,
              tokenInCurrency,
              tokenOutCurrency,
              tokenInCurrencyInfo,
              tokenOutCurrencyInfo,
              chain: chain.chainId,
              swapSteps: universalRouterSwapsteps,
            });
          }
          // Each seeded attempt is a full bundle for a wallet that cannot trade
          // yet, so FAILED seeded runs stop the search at the cap. An
          // under-delivery says the route is bad, not the wallet, so it is not
          // counted.
          if (
            !underDelivered &&
            simulatedQuote.simulationResult?.seeded === true
          ) {
            seededFailures++;
            if (
              seededFailures >= this.serviceConfig.Simulation.MaxSeededAttempts
            ) {
              ctx.logger.warn('Seeded simulation attempts exhausted', {
                seededFailures,
                chain: chain.chainId,
              });
              break;
            }
          }
        } else {
          if (underDeliveryToleranceBps !== undefined && !skipsForUnknownTax) {
            this.countUnderDeliveryCheck(
              ctx,
              chain.chainId,
              ...(swapExecuted(simulated.simulationResult)
                ? [TAG_STATUS_SUCCESS]
                : [TAG_STATUS_FAILURE, 'reason:not_executed'])
            );
            if (swapExecuted(simulatedQuote.simulationResult)) {
              this.reportSimulatedDelivery(
                ctx,
                chain.chainId,
                tradeType,
                simulatedQuote,
                tokenInCurrencyInfo,
                tokenOutCurrencyInfo,
                allTokensInfo,
                blockNumber
              );
            }
          }
          // SYSTEM_DOWN counts as a failure but still ends the loop: further
          // candidates would hit the same unavailable backend.
          if (simulationStatus === SimulationStatus.SYSTEM_DOWN) {
            simulationFailures++;
          } else {
            simulationSuccesses++;
          }
          bestQuote = simulatedQuote;
          break;
        }
      }

      // If all simulations failed, return the best-priced built candidate
      // with Failed status, never one that under-delivered its quote.
      simulationPassed = bestQuote !== undefined;
      const fallbackCandidate = bestQuote
        ? undefined
        : topNQuotes.find(
            candidate =>
              swapInfoByCandidate.has(candidate) &&
              !underDeliveredCandidates.has(candidate) &&
              !containsUnderDeliveredPath(candidate)
          );
      const fallbackSwapInfo =
        fallbackCandidate && swapInfoByCandidate.get(fallbackCandidate);
      if (fallbackCandidate && fallbackSwapInfo) {
        const allTokensInfo = await fetchAllInvolvedTokens(
          fallbackCandidate.quotes,
          this.tokenHandler,
          chain,
          ctx,
          tokensInfo
        );

        bestQuote = {
          ...fallbackCandidate,
          simulationResult: {
            estimatedGasUsed: 0n,
            estimatedGasUsedInQuoteToken: 0n,
            estimatedGasUsedInUSD: 0,
            status: SimulationStatus.FAILED,
            description: 'All simulation attempts failed',
          },
          swapInfo: fallbackSwapInfo,
          tokensInfo: allTokensInfo,
        };

        ctx.logger.error(
          'All simulation attempts failed, returning failed quote',
          {
            failedRoutes,
            tags: metricTags,
            tokenInIsNative: tokenInCurrencyInfo.isNative,
            tokenInWrappedAddress: tokenInCurrencyInfo.wrappedAddress.address,
            tokenOutIsNative: tokenOutCurrencyInfo.isNative,
            tokenOutWrappedAddress: tokenOutCurrencyInfo.wrappedAddress.address,
            amountIn: amountIn.toString(),
            tradeType,
          }
        );
      }
    } else {
      // If simulation is disabled, just use the best quote
      // TODO: maybe populate swapInfo/methodParameters here is well
      const allTokensInfo = await fetchAllInvolvedTokens(
        topNQuotes[0].quotes,
        this.tokenHandler,
        chain,
        ctx,
        tokensInfo
      );
      bestQuote = {
        ...topNQuotes[0],
        simulationResult: {
          estimatedGasUsed: 0n,
          estimatedGasUsedInQuoteToken: 0n,
          estimatedGasUsedInUSD: 0,
          status: SimulationStatus.UNATTEMPTED,
          description: 'Simulation skipped',
        },
        tokensInfo: allTokensInfo,
      };

      await ctx.metrics.count(buildMetricKey('SimulationSkipped'), 1, {
        tags: simulationMetricTags,
      });
    }

    // Log simulation metrics
    await ctx.metrics.count(
      buildMetricKey('SimulationAttempts'),
      simulationAttempts,
      {
        tags: simulationMetricTags,
      }
    );
    await ctx.metrics.count(
      buildMetricKey('SimulationSuccesses'),
      simulationSuccesses,
      {
        tags: simulationMetricTags,
      }
    );
    await ctx.metrics.count(
      buildMetricKey('SimulationFailures'),
      simulationFailures,
      {
        tags: simulationMetricTags,
      }
    );

    // Multi-route sim regularly produces partial failures (FOT, illiquid) — log at warn to keep signal without paging.
    if (failedRoutes.length > 0) {
      ctx.logger.warn('Routes that failed simulation:', {
        failedRoutes,
        tags: metricTags,
      });
    }

    return {
      bestQuote,
      unviableRouteStrings: [...failedRoutes, ...buildFailedRoutes],
      simulationPassed,
      underDeliveredPoolPathKeys: [...underDeliveredPoolPathKeys],
      underDeliveredCandidateIds: [...underDeliveredCandidates].map(
        routeStringForQuoteSplit
      ),
      underDeliveryRejected: underDeliveredCandidates.size > 0,
      simulationAttempts,
    };
  }

  // Used to generate Routes for getCachedRoutesResponse
  private async convertRoutesToProto(
    routes: RouteBasic<Pool>[],
    chain: Chain,
    ctx: Context
  ): Promise<Route[]> {
    // Collect all unique token addresses from all routes
    const tokenAddresses = new Set<string>();
    for (const route of routes) {
      for (const pool of route.path) {
        tokenAddresses.add(pool.token0.address);
        tokenAddresses.add(pool.token1.address);
      }
    }

    // Fetch all involved tokens using tokenHandler
    const tokensInfo = await this.tokenHandler.getTokens(
      chain,
      Array.from(tokenAddresses).map(address => new Address(address)),
      ctx
    );

    const protoRoutes: Route[] = [];

    for (const route of routes) {
      const pools: PoolInRoute[] = [];

      for (const pool of route.path) {
        // Get token information from the fetched tokens
        const token0Info = tokensInfo.get(pool.token0.address);
        const token1Info = tokensInfo.get(pool.token1.address);

        const tokenInInRoute = create(TokenInRouteSchema, {
          address: pool.token0.address,
          decimals: token0Info?.decimals ?? 0,
          symbol: token0Info?.symbol ?? 'UNKNOWN',
          chainId: chain.chainId,
          buyFeeBps: token0Info?.feeOnTransfer?.buyFeeBps?.toString(),
          sellFeeBps: token0Info?.feeOnTransfer?.sellFeeBps?.toString(),
        });

        const tokenOutInRoute = create(TokenInRouteSchema, {
          address: pool.token1.address,
          decimals: token1Info?.decimals ?? 0,
          symbol: token1Info?.symbol ?? 'UNKNOWN',
          chainId: chain.chainId,
          buyFeeBps: token1Info?.feeOnTransfer?.buyFeeBps?.toString(),
          sellFeeBps: token1Info?.feeOnTransfer?.sellFeeBps?.toString(),
        });

        const poolInRoute = create(PoolInRouteSchema, {
          type: protocolToPoolTypeString(pool.protocol),
          address: pool.address.address,
          tokenIn: tokenInInRoute,
          tokenOut: tokenOutInRoute,
        });

        pools.push(poolInRoute);
      }

      protoRoutes.push(create(RouteSchema, {pools}));
    }

    return protoRoutes;
  }

  private formatPriceImpact(priceImpact: number | undefined): string {
    if (priceImpact === undefined) return '0';
    return Math.max(-100, Math.min(100, priceImpact)).toString();
  }
}
