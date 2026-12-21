import {getEnv} from './otherUtils';
import {
  parseBooleanEnvOrDefault,
  parseBooleanEnvStrict,
  parseBoundedIntEnvOrDefault,
  parseBoundedIntEnvOrThrow,
  parsePositiveIntEnvOrDefault,
  parsePositiveIntRecordEnvOrEmpty,
  parseStringArrayRecordEnvOrEmpty,
} from './envParsing';
import {MAX_REFRESH_JITTER_PERCENT} from './refreshJitter';
import {
  parseChainListStrictOrAll,
  TokenMetadataChainSelection,
} from '../stores/token/storage/tokenMetadataChainSelection';

// Only the S3-backed protocols have a BaseCachingPoolDiscoverer instance to
// prewarm (external-protocol agg-hook pools aren't served from this cache).
const POOL_SNAPSHOT_PREWARM_ALLOWED_PROTOCOLS = new Set(['v2', 'v3', 'v4']);

export const UniRouteServiceName = 'uniroute';

export enum QuoteService {
  UniRoute = 'uniroute',
  QuickRoute = 'quickroute',
}

export enum LambdaType {
  Sync = 'sync',
  Async = 'async',
}

export const DefaultSlippageToleranceForAsync = __PLACEHOLDER__;

const DEFAULT_ALL_POOLS_CACHE_ENTRY_TTL_SECONDS = __PLACEHOLDER__ * __PLACEHOLDER__;
const DEFAULT_TOKEN_IN_OUT_POOLS_CACHE_ENTRY_TTL_SECONDS = __PLACEHOLDER__ * __PLACEHOLDER__;
const DEFAULT_POOL_DISCOVERY_SNAPSHOT_MAX_STALE_SECONDS = __PLACEHOLDER__ * __PLACEHOLDER__;

const getPoolDiscoveryCacheTtls = () => ({
  allPoolsCacheEntryTtlSeconds: parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_ALL_POOLS_CACHE_TTL_SECONDS',
    DEFAULT_ALL_POOLS_CACHE_ENTRY_TTL_SECONDS
  ),
  tokenInOutPoolsCacheEntryTtlSeconds: parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_TOKEN_IN_OUT_POOLS_CACHE_TTL_SECONDS',
    DEFAULT_TOKEN_IN_OUT_POOLS_CACHE_ENTRY_TTL_SECONDS
  ),

  // e.g. '{"__PLACEHOLDER__":__PLACEHOLDER__}'). Lets fast-churn chains (Robinhood launchpad)
  // serve fresh pool snapshots without lowering the global TTLs.
  poolsCacheEntryTtlSecondsByChain: parsePositiveIntRecordEnvOrEmpty(
    'POOL_DISCOVERY_POOLS_CACHE_TTL_SECONDS_BY_CHAIN'
  ),
});

// Per-chain override applied on top of whichever route-cache TTL
// (RouteCacheEntryTtlSeconds or ShortRouteCacheEntryTtlSeconds) was

// fast-churn chains force full route reconvergence on a tight cadence.
const getRouteCacheEntryTtlSecondsByChain = (): Record<number, number> =>
  parsePositiveIntRecordEnvOrEmpty('ROUTE_CACHE_ENTRY_TTL_SECONDS_BY_CHAIN');

const getPoolDiscoverySnapshotMemoEnabled = () =>
  parseBooleanEnvOrDefault('POOL_DISCOVERY_SNAPSHOT_MEMO_ENABLED', false);

const getPoolsForTokensHooksVariantCacheEnabled = () =>
  parseBooleanEnvOrDefault(
    'POOLS_FOR_TOKENS_HOOKS_VARIANT_CACHE_ENABLED',
    false
  );

const getPoolDiscoverySnapshotSwrEnabled = () =>
  parseBooleanEnvOrDefault('POOL_DISCOVERY_SNAPSHOT_SWR_ENABLED', false);

const getPoolDiscoverySnapshotSkipReparseEnabled = () =>
  parseBooleanEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_SKIP_REPARSE_ENABLED',
    false
  );

const getPoolDiscoverySnapshotMaxStaleSeconds = () =>
  parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_MAX_STALE_SECONDS',
    DEFAULT_POOL_DISCOVERY_SNAPSHOT_MAX_STALE_SECONDS
  );

// Offloads the snapshot JSON.parse + pool conversion + TVL filter onto a
// worker_threads pool instead of running it on the request-serving event
// loop. Only the real re-parse path pays this cost — an ETag-unchanged
// reload (SnapshotLoadStatus.UNCHANGED) never reaches it.
const getPoolDiscoverySnapshotParseOffloadEnabled = () =>
  parseBooleanEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_PARSE_OFFLOAD_ENABLED',
    false
  );

// One pool per process (see dependencies.ts's
// getOrCreateSnapshotParseOffloaderOnce), shared across every chain/protocol
// that refreshes a snapshot in it. Defaults to __PLACEHOLDER__: both processes that build
// this pool run with sub-__PLACEHOLDER__-vCPU reservations (fresh-requests-worker's
// sqsWorkerCpu is __PLACEHOLDER__/__PLACEHOLDER__ units — infra/index.ts documents "single-threaded
// Node.js ... __PLACEHOLDER__ vCPU is sufficient"; the serving container is __PLACEHOLDER__ units), so
// main thread + N worker threads already contend for roughly one core's

// throughput, until that's measured. NEEDS MEASUREMENT: raise this only
// after confirming (in dev, under real load) that worker job latency stays
// well under SnapshotParseWorkerJobTimeoutMs with the extra worker.
const DEFAULT_SNAPSHOT_PARSE_WORKER_POOL_SIZE = __PLACEHOLDER__;
const getPoolDiscoverySnapshotParseWorkerPoolSize = () =>
  parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_PARSE_WORKER_POOL_SIZE',
    DEFAULT_SNAPSHOT_PARSE_WORKER_POOL_SIZE
  );

// Milliseconds a single parse+filter job may run on a worker before it is
// abandoned and the worker is recycled. The refresh then keeps the held
// snapshot (or, with none inside the stale-serve bound, parses on the main
// thread), so a timeout delays that refresh by its full duration. NEEDS
// MEASUREMENT: before enabling the offload in any stack, measure actual
// worker job duration in dev under load and set this comfortably above the
// observed p99, not this default.
const DEFAULT_SNAPSHOT_PARSE_WORKER_JOB_TIMEOUT_MS = 10_000;
const getPoolDiscoverySnapshotParseWorkerJobTimeoutMs = () =>
  parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_PARSE_WORKER_JOB_TIMEOUT_MS',
    DEFAULT_SNAPSHOT_PARSE_WORKER_JOB_TIMEOUT_MS
  );

// Milliseconds a parse job may wait for a free worker. Prewarm and request
// refreshes of several chains can queue behind one worker; past this the job
// fails with reason:queue_timeout and the refresh keeps the held snapshot.
const DEFAULT_SNAPSHOT_PARSE_WORKER_QUEUE_TIMEOUT_MS = 10_000;
const SNAPSHOT_PARSE_WORKER_QUEUE_TIMEOUT_MS_BOUNDS = {min: __PLACEHOLDER__, max: 60_000};
const getPoolDiscoverySnapshotParseWorkerQueueTimeoutMs = () =>
  parseBoundedIntEnvOrThrow(
    'POOL_DISCOVERY_SNAPSHOT_PARSE_WORKER_QUEUE_TIMEOUT_MS',
    DEFAULT_SNAPSHOT_PARSE_WORKER_QUEUE_TIMEOUT_MS,
    SNAPSHOT_PARSE_WORKER_QUEUE_TIMEOUT_MS_BOUNDS
  );

// Caps each worker's V8 old-generation heap so main + N workers can't
// together exceed the container's memory budget the way an un-capped worker
// (which otherwise inherits main's own --max-old-space-size ceiling) can.
// A worker's working set is one decoded snapshot string plus its parsed and
// filtered pool array. Measured on a synthetic 300k-pool V4 snapshot (__PLACEHOLDER__ MB
// of JSON, Robinhood's size): a 256MB cap runs out of heap, 512MB completes,
// so the default leaves headroom above that. Still, this has NOT been
// reconciled against every stack's actual headroom (see
// infra/index.ts's NODE_NON_HEAP_OVERHEAD_MB / nodeHeapSizeMB /
// sqsWorkerMemoryMB) — dev's sqsWorkerMemoryMB in particular leaves ~__PLACEHOLDER__
// slack above the main heap already, so this must be re-checked against
// that budget (and the pool size above) before enabling the offload there.
const DEFAULT_SNAPSHOT_PARSE_WORKER_MAX_OLD_GENERATION_SIZE_MB = __PLACEHOLDER__;
const getPoolDiscoverySnapshotParseWorkerMaxOldGenerationSizeMb = () =>
  parsePositiveIntEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_PARSE_WORKER_MAX_OLD_GENERATION_SIZE_MB',
    DEFAULT_SNAPSHOT_PARSE_WORKER_MAX_OLD_GENERATION_SIZE_MB
  );

// Chain ids (JSON keys) mapped to the protocols to proactively prewarm/keep
// warm for that chain (e.g. '{"__PLACEHOLDER__":["v3","v4"]}'). Empty by default — dark
// until a stack config sets it. Unrecognized protocol strings are dropped,
// not fatal.
const getPoolSnapshotPrewarmChainsAndProtocols = (): Record<number, string[]> =>
  parseStringArrayRecordEnvOrEmpty(
    'POOL_SNAPSHOT_PREWARM_CHAINS',
    POOL_SNAPSHOT_PREWARM_ALLOWED_PROTOCOLS
  );

// Interval between proactive prewarm passes. Should stay comfortably under
// SnapshotMaxStaleSeconds so a target's memo is (almost) always within the
// SWR-servable window. __PLACEHOLDER__ (default) means the config is unused unless a
// stack also sets POOL_SNAPSHOT_PREWARM_CHAINS.
const getPoolSnapshotPrewarmIntervalMs = () =>
  parsePositiveIntEnvOrDefault('POOL_SNAPSHOT_PREWARM_INTERVAL_MS', 900_000);

// Percent (__PLACEHOLDER__-__PLACEHOLDER__) by which each pool-snapshot cache TTL and each prewarm
// interval is randomly shortened. __PLACEHOLDER__ (default, or any out-of-range value)
// keeps today's fixed periods.
const getPoolDiscoverySnapshotRefreshJitterPercent = () =>
  parseBoundedIntEnvOrDefault(
    'POOL_DISCOVERY_SNAPSHOT_REFRESH_JITTER_PERCENT',
    __PLACEHOLDER__,
    {min: __PLACEHOLDER__, max: MAX_REFRESH_JITTER_PERCENT}
  );

// __PLACEHOLDER__ (the default for unset/invalid/non-positive values) disables negative
// token caching.
const getTokenNotFoundCacheTtlSeconds = () =>
  parsePositiveIntEnvOrDefault('TOKEN_NOT_FOUND_CACHE_TTL_SECONDS', __PLACEHOLDER__);

// __PLACEHOLDER__ (the default for unset/invalid/non-positive values) disables the cache.
const getBlockNumberCacheTtlMs = () =>
  parsePositiveIntEnvOrDefault('BLOCK_NUMBER_CACHE_TTL_MS', __PLACEHOLDER__);

// Per-chain TTL override (JSON record of POSITIVE ms values, e.g.
// '{"__PLACEHOLDER__":__PLACEHOLDER__}'). QuoteResponse.blockNumber feeds trading's GuideStar
// block-staleness gate and comparison, so fast-block chains need a TTL
// well under one block time (Arbitrum ~250ms) — or an effectively-off __PLACEHOLDER__.
const getBlockNumberCacheTtlMsByChain = () =>
  parsePositiveIntRecordEnvOrEmpty('BLOCK_NUMBER_CACHE_TTL_MS_BY_CHAIN');

// Bps a simulated candidate's output may fall short of its quote, at the
// quote block, before the candidate is rejected as under-delivering.
const DEFAULT_SIMULATION_UNDER_DELIVERY_TOLERANCE_BPS = __PLACEHOLDER__;
const SIMULATION_UNDER_DELIVERY_TOLERANCE_BPS_BOUNDS = {min: __PLACEHOLDER__, max: 5_000};
const getSimulationUnderDeliveryToleranceBps = () =>
  parseBoundedIntEnvOrThrow(
    'SIMULATION_UNDER_DELIVERY_TOLERANCE_BPS',
    DEFAULT_SIMULATION_UNDER_DELIVERY_TOLERANCE_BPS,
    SIMULATION_UNDER_DELIVERY_TOLERANCE_BPS_BOUNDS
  );

// Chains whose routes may not pass through a Blockaid Malicious or Spam token
// between their two ends. Unset or `*` = every chain; "" = none.
const getBlockaidFlaggedIntermediaryChains = () =>
  parseChainListStrictOrAll(
    'BLOCKAID_FLAGGED_INTERMEDIARY_CHAINS',
    process.env.BLOCKAID_FLAGGED_INTERMEDIARY_CHAINS,
    SUPPORTED_CHAIN_IDS
  );

const getSimulationUnderDeliveryChains = () =>
  parseChainListStrictOrAll(
    'SIMULATION_UNDER_DELIVERY_CHAINS',
    process.env.SIMULATION_UNDER_DELIVERY_CHAINS,
    SUPPORTED_CHAIN_IDS
  );

// TODO: use this ChainId enum for now
// Once all monorepo projects switch to PartialChainIdMap<T> from @uniswap/lib-sharedconfig/chainConfig
// we can switch to using ChainId from there.
export enum ChainId {
  MAINNET = __PLACEHOLDER__,
  OPTIMISM = __PLACEHOLDER__,
  POLYGON = __PLACEHOLDER__,
  ARBITRUM = __PLACEHOLDER__,
  BNB = __PLACEHOLDER__,
  BASE = __PLACEHOLDER__,
  AVAX = __PLACEHOLDER__,
  CELO = __PLACEHOLDER__,
  ZORA = __PLACEHOLDER__,
  ZKSYNC = __PLACEHOLDER__,
  SEPOLIA = __PLACEHOLDER__,
  UNICHAIN_SEPOLIA = __PLACEHOLDER__,
  WORLDCHAIN = __PLACEHOLDER__,
  MONAD_TESTNET = __PLACEHOLDER__,
  BASE_SEPOLIA = __PLACEHOLDER__,
  UNICHAIN = __PLACEHOLDER__,
  SONEIUM = __PLACEHOLDER__,
  MONAD = __PLACEHOLDER__,
  XLAYER = __PLACEHOLDER__,
  TEMPO = __PLACEHOLDER__,
  LINEA = __PLACEHOLDER__,
  ARC = __PLACEHOLDER__,
  MEGAETH = __PLACEHOLDER__,
  ROBINHOOD = __PLACEHOLDER__,
  INK = __PLACEHOLDER__,
  ELYSIUM = __PLACEHOLDER__,
}

export interface IUniRouteServiceConfig {
  QuoteService: QuoteService;
  // The timeout for the unirpc lambda route.
  UniRpcTimeoutInMilliseconds: number;
  Lambda: {
    Type: LambdaType;
    ProvisionedConcurrentExecutions: number;
    TimeoutSeconds: number;
    MemorySize: number;
  };
  RedisCache: {
    // The namespace for the redis cache.
    Namespace?: string;
    // The timeout for the redis cache.
    RedisTimeoutInMilliseconds: number;
    // The TTL for the token cache entry.
    TokenCacheEntryTtlSeconds: number;
    // TTL for negative token cache entries ("this address is definitively
    // not an ERC-__PLACEHOLDER__"), written only when BOTH the Aurora and on-chain sources
    // assert nonexistence — never on transient errors. Kept short so a
    // just-deployed token is not blackholed. __PLACEHOLDER__ disables negative caching
    // entirely (status quo). Kill switch: set
    // TOKEN_NOT_FOUND_CACHE_TTL_SECONDS to '__PLACEHOLDER__' and redeploy.
    TokenNotFoundCacheTtlSeconds: number;
    // All pools/Chain/Protocol Ttl (uniRoutes)
    AllPoolsCacheEntryTtlSeconds: number;
    // TokenIn/TokenOut/Chain/Protocol pools Ttl (uniRoutes)
    TokenInOutPoolsCacheEntryTtlSeconds: number;

    PoolsCacheEntryTtlSecondsByChain?: Record<number, number>;
  };
  FeeProbe: {

    // per token, so the on-chain fee detector runs at most once per token
    // per TTL.
    CacheTtlSeconds: number;
    // Milliseconds a cache-miss token fetch waits for one probe before the
    // token is served without a fee.
    DeadlineMs: number;
  };
  PoolTransferProbe: {

    // holder), so a pool is simulated at most once per TTL.
    CacheTtlSeconds: number;
    // Milliseconds a quote waits for the simulation of its uncached
    // intermediary pools before serving their routes unfiltered.
    DeadlineMs: number;
    // Distinct (token, holder) pairs one quote may look up.
    MaxTargetsPerRequest: number;
  };
  PoolDiscovery: {
    // Cache NO_HOOKS pool lists under distinct keys instead of bypassing the
    // pools-for-tokens cache (NO_HOOKS only — HOOKS_ONLY lists are
    // experiment-namespace-dependent and stay uncached). Kill switch: set
    // POOLS_FOR_TOKENS_HOOKS_VARIANT_CACHE_ENABLED to 'false' and redeploy.
    PoolsForTokensHooksVariantCacheEnabled: boolean;
    // Memoize parsed pool snapshots and pair-independent selection views
    // in-process, so a per-pair pool-cache miss costs O(topN) instead of
    // O(all pools on the chain). Pure performance flag — selection output
    // is identical either way. Kill switch: set
    // POOL_DISCOVERY_SNAPSHOT_MEMO_ENABLED to 'false' and redeploy.
    SnapshotMemoEnabled: boolean;
    // Enables single-flight snapshot loading and stale-while-revalidate
    // serving when SnapshotMemoEnabled is also on.
    SnapshotSwrEnabled: boolean;
    // Skips the memo-path JSON round-trip in loadAndCachePools: instead of
    // stringifying and re-parsing the snapshot to normalize undefined-valued
    // keys, strip those keys in place, memoize the filtered array directly
    // and cache a version token in place of the serialized snapshot. Output
    // is JSON-round-trip-equivalent; saves a full JSON.stringify and
    // JSON.parse of a multi-MB snapshot per refresh on the event loop. Only
    // active when SnapshotMemoEnabled is also on. Kill switch: set
    // POOL_DISCOVERY_SNAPSHOT_SKIP_REPARSE_ENABLED to 'false' and redeploy.
    SnapshotSkipReparseEnabled: boolean;
    // Upper bound for serving stale parsed snapshots after the in-memory
    // snapshot cache expires, measured from when THIS process parsed the
    // snapshot — which can already be near the entry's TTL, so worst-case
    // data age is pool-cache TTL + this value.
    SnapshotMaxStaleSeconds: number;
    // Chain ids mapped to the protocols to proactively prewarm/keep warm in
    // this process, so a live request is never the first one paying a cold
    // S3 fetch+parse. Empty = feature inactive (status quo). Kill switch:
    // clear POOL_SNAPSHOT_PREWARM_CHAINS and redeploy.
    PrewarmChainsAndProtocols: Record<number, string[]>;
    // Interval between proactive prewarm passes; should stay comfortably
    // under SnapshotMaxStaleSeconds.
    PrewarmIntervalMs: number;
    // Percent (__PLACEHOLDER__-__PLACEHOLDER__) by which each pool-snapshot cache TTL and each
    // prewarm interval is randomly shortened, so tasks that boot together
    // do not reload snapshots in lockstep. __PLACEHOLDER__ = fixed periods.
    SnapshotRefreshJitterPercent: number;
    // Offloads the snapshot JSON.parse + pool conversion + TVL filter onto a
    // bounded worker_threads pool instead of the request-serving event loop.
    // Only the real re-parse path pays this cost — an ETag-unchanged reload
    // never reaches it. On a worker failure or timeout the refresh keeps the
    // held snapshot while it is inside the stale-serve bound, else parses on
    // the main thread (see BaseS3SubgraphPoolDiscoverer.fetchSnapshot), so
    // this never serves an empty snapshot. Kill switch: set
    // POOL_DISCOVERY_SNAPSHOT_PARSE_OFFLOAD_ENABLED to 'false' and redeploy.
    SnapshotParseOffloadEnabled: boolean;
    // Number of persistent worker threads in the shared snapshot-parse pool.
    SnapshotParseWorkerPoolSize: number;
    // Milliseconds a single parse+filter job may run on a worker before it
    // is abandoned and the worker is recycled.
    SnapshotParseWorkerJobTimeoutMs: number;
    // Milliseconds a parse job may wait for a free worker (__PLACEHOLDER__-__PLACEHOLDER__).
    SnapshotParseWorkerQueueTimeoutMs: number;
    // Caps each worker's V8 old-generation heap (MB) so the worker pool
    // can't by itself exceed the container's memory budget alongside the
    // main thread's own heap.
    SnapshotParseWorkerMaxOldGenerationSizeMb: number;
  };
  CachedRoutes: {
    // Whether to enable cached routes.
    Enabled: boolean;
    // Run fresh discovery on every FAST request and treat cached routes as extra candidates. false restores the cached-only path, which is vulnerable to ROUTE-__PLACEHOLDER__.
    HitDiscoveryEnabled: boolean;
    // Chains hit discovery runs on when HitDiscoveryEnabled is true ('all' or an explicit set). A chain outside the set takes the cached-only hit path.
    HitDiscoveryChains: TokenMetadataChainSelection;
    // Whether to enable getting agg-hook (external protocol) cached routes.
    AggHooksReadEnabled: boolean;
    // Whether to enable writing agg-hook (external protocol) cached routes.
    AggHooksWriteEnabled: boolean;
    /** Cached route gates for xStock ERC-__PLACEHOLDER__ wrapper routes. */
    Erc4626WrapperHooksReadEnabled: boolean;
    Erc4626WrapperHooksWriteEnabled: boolean;
    // The TTL for the route cache entry refresh.
    RouteCacheEntryRefreshSeconds: number;
    // The default TTL for cached routes. Applies to pure-Uniswap routes
    // and Uniswap + all-external-protocol routes (optionally with
    // permissioned-hooks). Experimental-hook or partial-external routes
    // fall through to ShortRouteCacheEntryTtlSeconds instead.
    RouteCacheEntryTtlSeconds: number;
    // The shorter TTL for cached routes whose liquidity is considered
    // more volatile: partial-external (Uniswap + some-but-not-all
    // external protocols) and any experimental-hooks route.
    ShortRouteCacheEntryTtlSeconds: number;
    // Per-chain override applied on top of whichever base TTL above was
    // selected (default or short). Lets fast-churn chains (Robinhood
    // launchpad) force full route reconvergence on a tight cadence instead
    // of relying solely on RouteCacheEntryRefreshSeconds's traffic-based
    // refresh, which only fires on already-cached, already-trafficked keys.
    RouteCacheEntryTtlSecondsByChain?: Record<number, number>;
    // Cached routes to retrieve
    CachedRoutesToRetrieve: number;
    // Cached routes to keep after scoring
    CachedRoutesToKeepAfterScoring: number;
    // Skip async cache update call (to be used only for local debugging purposes)
    SkipAsyncCacheUpdateCall: boolean;
    // The TTL for no-route negative cache entries.
    NoRouteCacheTtlSeconds: number;
  };
  RouteFinder: {
    // The max number of raw routes to consider (before splitting).
    MaxRoutes: number;
    // The max number of hops allowed in a route.
    MaxHops: number;
    // The extended max hops to use when routes found < MinRoutesThreshold.
    MaxHopsExtended: number;
    // Minimum routes threshold - if fewer routes found, extend search to MaxHopsExtended.
    MinRoutesThreshold: number;
    // Maximum number of extended routes (with hops > MaxHops) to add.
    MaxExtendedRoutes: number;
    // The max number of splits allowed.
    MaxSplits: number;
    // The max number of candidate best routes before applying gas estimates.
    MaxSplitRoutes: number;
    // The timeout for the route splitting.
    RouteSplitTimeoutMs: number;

    // getRouteSplitTimeoutMs) — it can only lower the budget, never raise it.
    RouteSplitTimeoutMsCapByChain?: Partial<Record<ChainId, number>>;
    // The percentage increment to try split routing (must divide __PLACEHOLDER__ evenly).
    RouteSplitPercentage: number;
    // Allow mixed pools in the route finder
    AllowMixedPools: boolean;
    // Chains to enable/consider cross-chain liquidity pools. Caution: this increases runtime.
    CrossChainLiquidityPoolsEnabled: Set<ChainId>;
  };
  S3: {
    // The S3 bucket name containing pool data
    poolBucketName: string;
    // The base key for pool data files
    poolBaseKey: string;
    // AWS region where the bucket is located
    region: string;
  };
  Simulation: {
    TopNQuotes: number;
    Enabled: boolean;
    /** Seeded runs ending FAILED allowed per request before the candidate search stops */
    MaxSeededAttempts: number;
    /**
     * Shortfall, in bps of the quoted amount, a candidate may show when it is
     * simulated at its quote block; a larger one rejects the candidate.
     */
    UnderDeliveryToleranceBps: number;
    /** Chains whose simulated candidates are checked for under-delivery */
    UnderDeliveryChains: TokenMetadataChainSelection;
  };
  TopPoolsSelector: {
    PoolSelectionConfig: Record<ChainId, IPoolSelectionConfig>;
    AggHooksPoolSelectionConfig: Record<ChainId, IPoolSelectionConfig>;
  };
  OnChainQuoteFetcher: {
    // Maximum number of retries when encountering "out of gas" errors, while reducing batchSize
    maxRetries: number;
    // Minimum batch size to use when retrying (never go below this value)
    minBatchSize: number;
    // How many times the routes of a batch that failed before a node
    // evaluated it (an RPC timeout surfaces as a CALL_EXCEPTION with no
    // revert data) are sent again, at half the batch size, before they are
    // dropped. Each retry is one more quote round trip, up to the full RPC
    // timeout, with no overall deadline on the fetch. __PLACEHOLDER__ drops them at once.
    transientRetries: number;
    // Per-chain multicall batch-size override (JSON record env
    // MULTICALL_BATCH_SIZE_BY_CHAIN, e.g. '{"__PLACEHOLDER__":__PLACEHOLDER__}'). Overlays the
    // in-code override map in dependencies.ts; unset chains keep their
    // hardcoded/chain-default batch size. Smaller batches shorten the
    // serial EVM execution inside each eth_call (batches run in
    // parallel, so wall time ≈ slowest batch) at the cost of more
    // concurrent RPC calls — tune per chain with provider telemetry.
    multicallBatchSizeByChain: Record<number, number>;
    // Per-chain multicall gas-limit-per-call override (env
    // MULTICALL_GAS_LIMIT_BY_CHAIN, e.g. '{"__PLACEHOLDER__":__PLACEHOLDER__}'). Unset chains
    // keep their chain-default limit. A route that cannot be quoted runs
    // until it exhausts this limit, so on a chain with many unquotable
    // routes most of a batch's gas is spent returning nothing. Lowering it
    // does not touch quotes that succeed; watch SuccessfulRoutesRatio.
    multicallGasLimitByChain: Record<number, number>;
  };
  L1L2GasCostFetcher: {
    // Enable L1 gas cost fetching for Optimism Stack chains (careful, will cause latency increase)
    OpStackEnabled: boolean;
    // Enable L1 gas cost fetching for Arbitrum
    ArbitrumEnabled: boolean;
    // Skips call data generation per candidate quote, and uses approximation for fee calculation (preferred true, lower latency)
    SkipArbitrumCallDataGenerationAndApproximate: boolean;
    // Approximate size of the call data in bytes for Arbitrum (used when SkipArbitrumCallDataGenerationAndApproximate is true)
    ArbitrumCallDataApproximateSize: number;
  };
  GasEstimation: {
    Enabled: boolean;
  };
  ResponseRequirements: {
    // Whether the quote response needs block number
    NeedsBlockNumber: boolean;
    // Whether the quote response needs up to date pool info for routes picked
    NeedsUpToDatePoolsInfo: boolean;
  };
  BlockNumberCache: {
    // TTL for the in-process per-chain eth_blockNumber cache on the quote
    // path, in milliseconds. Bounds staleness of the served block number;
    // requestBlockNumber-pinned quotes bypass the cache. __PLACEHOLDER__ disables it —
    // every quote issues its own eth_blockNumber RPC (status quo). Kill
    // switch: set BLOCK_NUMBER_CACHE_TTL_MS to '__PLACEHOLDER__' and redeploy.
    TtlMs: number;
    // Per-chain TTL override in ms (positive entries only; absent chains
    // use TtlMs). The served value becomes QuoteResponse.blockNumber,
    // which trading's GuideStar staleness gate and comparison consume —
    // keep fast-block chains (Arbitrum ~250ms blocks) well under one
    // block time here before any prod rollout.
    TtlMsByChain: Record<number, number>;
  };
  FeeOnTransfer: {
    // Whether to adjust V2 quote amounts for fee-on-transfer tokens (buyFeeBps/sellFeeBps)
    V2AdjustmentEnabled: boolean;
  };
  IntermediaryTokens: {
    /** Chains whose routes drop any route through a Blockaid Malicious or Spam intermediary */
    BlockaidFlaggedChains: TokenMetadataChainSelection;
  };
}

// Returns the configuration object for uniroute sync service.
export const getUniRouteSyncConfig = (
  s3PoolBucketName?: string
): IUniRouteServiceConfig => {
  const {
    allPoolsCacheEntryTtlSeconds,
    tokenInOutPoolsCacheEntryTtlSeconds,
    poolsCacheEntryTtlSecondsByChain,
  } = getPoolDiscoveryCacheTtls();

  return {
    QuoteService: QuoteService.UniRoute,
    UniRpcTimeoutInMilliseconds: __PLACEHOLDER__,
    Lambda: {
      Type: LambdaType.Sync,
      ProvisionedConcurrentExecutions: __PLACEHOLDER__,
      TimeoutSeconds: __PLACEHOLDER__,
      MemorySize: __PLACEHOLDER__,
    },
    RedisCache: {
      Namespace: undefined,
      RedisTimeoutInMilliseconds: __PLACEHOLDER__,
      TokenCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      TokenNotFoundCacheTtlSeconds: getTokenNotFoundCacheTtlSeconds(),
      AllPoolsCacheEntryTtlSeconds: allPoolsCacheEntryTtlSeconds,
      TokenInOutPoolsCacheEntryTtlSeconds: tokenInOutPoolsCacheEntryTtlSeconds,
      PoolsCacheEntryTtlSecondsByChain: poolsCacheEntryTtlSecondsByChain,
    },
    FeeProbe: {
      CacheTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      DeadlineMs: __PLACEHOLDER__,
    },
    PoolTransferProbe: {
      CacheTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      DeadlineMs: __PLACEHOLDER__,
      MaxTargetsPerRequest: __PLACEHOLDER__,
    },
    PoolDiscovery: {
      PoolsForTokensHooksVariantCacheEnabled:
        getPoolsForTokensHooksVariantCacheEnabled(),
      SnapshotMemoEnabled: getPoolDiscoverySnapshotMemoEnabled(),
      SnapshotSwrEnabled: getPoolDiscoverySnapshotSwrEnabled(),
      SnapshotSkipReparseEnabled: getPoolDiscoverySnapshotSkipReparseEnabled(),
      SnapshotMaxStaleSeconds: getPoolDiscoverySnapshotMaxStaleSeconds(),
      PrewarmChainsAndProtocols: getPoolSnapshotPrewarmChainsAndProtocols(),
      PrewarmIntervalMs: getPoolSnapshotPrewarmIntervalMs(),
      SnapshotRefreshJitterPercent:
        getPoolDiscoverySnapshotRefreshJitterPercent(),
      SnapshotParseOffloadEnabled:
        getPoolDiscoverySnapshotParseOffloadEnabled(),
      SnapshotParseWorkerPoolSize:
        getPoolDiscoverySnapshotParseWorkerPoolSize(),
      SnapshotParseWorkerJobTimeoutMs:
        getPoolDiscoverySnapshotParseWorkerJobTimeoutMs(),
      SnapshotParseWorkerQueueTimeoutMs:
        getPoolDiscoverySnapshotParseWorkerQueueTimeoutMs(),
      SnapshotParseWorkerMaxOldGenerationSizeMb:
        getPoolDiscoverySnapshotParseWorkerMaxOldGenerationSizeMb(),
    },
    CachedRoutes: {
      Enabled: parseBooleanEnvStrict('ROUTE_CACHE_ENABLED', true),
      HitDiscoveryEnabled: parseBooleanEnvStrict(
        'ROUTE_CACHE_HIT_DISCOVERY_ENABLED',
        true
      ),
      HitDiscoveryChains: parseChainListStrictOrAll(
        'ROUTE_CACHE_HIT_DISCOVERY_CHAINS',
        process.env.ROUTE_CACHE_HIT_DISCOVERY_CHAINS,
        SUPPORTED_CHAIN_IDS
      ),
      AggHooksReadEnabled: true,
      AggHooksWriteEnabled: true,
      Erc4626WrapperHooksReadEnabled: true,
      Erc4626WrapperHooksWriteEnabled: true,
      RouteCacheEntryRefreshSeconds: __PLACEHOLDER__,
      RouteCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__, // __PLACEHOLDER__ days
      ShortRouteCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__,
      RouteCacheEntryTtlSecondsByChain: getRouteCacheEntryTtlSecondsByChain(),
      CachedRoutesToRetrieve: __PLACEHOLDER__,
      CachedRoutesToKeepAfterScoring: __PLACEHOLDER__,
      SkipAsyncCacheUpdateCall: false, // always false in prod
      NoRouteCacheTtlSeconds: __PLACEHOLDER__,
    },
    RouteFinder: {
      MaxHops: __PLACEHOLDER__,
      MaxHopsExtended: __PLACEHOLDER__, // Disabled for sync (same as MaxHops)
      MinRoutesThreshold: __PLACEHOLDER__, // Disabled for sync
      MaxExtendedRoutes: __PLACEHOLDER__, // Disabled for sync
      MaxRoutes: 100,
      MaxSplits: __PLACEHOLDER__,
      MaxSplitRoutes: __PLACEHOLDER__,
      RouteSplitPercentage: __PLACEHOLDER__,
      // Must stay below trading's 5s UniRoute client cutoff (RoutingHybridQuoter
      // raceWithTimeout / pulumi axios timeout) so a timeout early-exit still
      // delivers the best-so-far splits to the client instead of a client-side
      // abandonment surfacing as no-quote (SWAP-__PLACEHOLDER__).
      RouteSplitTimeoutMs: __PLACEHOLDER__,
      AllowMixedPools: true,
      CrossChainLiquidityPoolsEnabled: new Set<ChainId>(MIXED_SUPPORTED),
    },
    S3: {
      poolBucketName: s3PoolBucketName || getEnv('S3_POOL_BUCKET_NAME', 'N/A'),
      poolBaseKey: 'poolCacheGzip.json',
      region: 'us-east-__PLACEHOLDER__',
    },
    Simulation: {
      TopNQuotes: __PLACEHOLDER__,
      Enabled: true,
      MaxSeededAttempts: __PLACEHOLDER__,
      UnderDeliveryToleranceBps: getSimulationUnderDeliveryToleranceBps(),
      UnderDeliveryChains: getSimulationUnderDeliveryChains(),
    },
    TopPoolsSelector: {
      PoolSelectionConfig: poolSelectionConfig,
      AggHooksPoolSelectionConfig: aggHooksPoolSelectionPerChainConfig,
    },
    OnChainQuoteFetcher: {
      maxRetries: __PLACEHOLDER__,
      minBatchSize: __PLACEHOLDER__,
      transientRetries: __PLACEHOLDER__,
      multicallBatchSizeByChain: parsePositiveIntRecordEnvOrEmpty(
        'MULTICALL_BATCH_SIZE_BY_CHAIN'
      ),
      multicallGasLimitByChain: parsePositiveIntRecordEnvOrEmpty(
        'MULTICALL_GAS_LIMIT_BY_CHAIN'
      ),
    },
    L1L2GasCostFetcher: {
      // Note: Enabling this will increase latency, use caution. We need some better mechanism for calldata generation - it's too costly (rpc calls, fresh pool details per candidate).
      OpStackEnabled: false,
      // This is fine as long as SkipArbitrumCallDataGenerationAndApproximate = true.
      ArbitrumEnabled: true,
      // Note: Disabling this will increase latency, use caution. We need some better mechanism for calldata generation - it's too costly (rpc calls, fresh pool details per candidate).
      SkipArbitrumCallDataGenerationAndApproximate: true,
      // Checked on a sample calldata for a __PLACEHOLDER__ way split quote, ith multiple hops, and it's __PLACEHOLDER__ chars. Let's be conservative and use __PLACEHOLDER__.
      ArbitrumCallDataApproximateSize: __PLACEHOLDER__,
    },
    GasEstimation: {
      Enabled: true,
    },
    ResponseRequirements: {
      NeedsBlockNumber: true,
      NeedsUpToDatePoolsInfo: true,
    },
    BlockNumberCache: {
      TtlMs: getBlockNumberCacheTtlMs(),
      TtlMsByChain: getBlockNumberCacheTtlMsByChain(),
    },
    FeeOnTransfer: {
      V2AdjustmentEnabled: true,
    },
    IntermediaryTokens: {
      BlockaidFlaggedChains: getBlockaidFlaggedIntermediaryChains(),
    },
  };
};

// Returns the configuration object for quickroute sync service.
export const getQuickRouteSyncConfig = (
  s3PoolBucketName?: string
): IUniRouteServiceConfig => {
  const {
    allPoolsCacheEntryTtlSeconds,
    tokenInOutPoolsCacheEntryTtlSeconds,
    poolsCacheEntryTtlSecondsByChain,
  } = getPoolDiscoveryCacheTtls();

  return {
    QuoteService: QuoteService.QuickRoute,
    UniRpcTimeoutInMilliseconds: __PLACEHOLDER__,
    Lambda: {
      Type: LambdaType.Sync,
      ProvisionedConcurrentExecutions: __PLACEHOLDER__,
      TimeoutSeconds: __PLACEHOLDER__,
      MemorySize: __PLACEHOLDER__,
    },
    RedisCache: {
      Namespace: 'quickroute-',
      RedisTimeoutInMilliseconds: __PLACEHOLDER__,
      TokenCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      TokenNotFoundCacheTtlSeconds: getTokenNotFoundCacheTtlSeconds(),
      AllPoolsCacheEntryTtlSeconds: allPoolsCacheEntryTtlSeconds,
      TokenInOutPoolsCacheEntryTtlSeconds: tokenInOutPoolsCacheEntryTtlSeconds,
      PoolsCacheEntryTtlSecondsByChain: poolsCacheEntryTtlSecondsByChain,
    },
    FeeProbe: {
      CacheTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      DeadlineMs: __PLACEHOLDER__,
    },
    PoolTransferProbe: {
      CacheTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      DeadlineMs: __PLACEHOLDER__,
      MaxTargetsPerRequest: __PLACEHOLDER__,
    },
    PoolDiscovery: {
      PoolsForTokensHooksVariantCacheEnabled:
        getPoolsForTokensHooksVariantCacheEnabled(),
      SnapshotMemoEnabled: getPoolDiscoverySnapshotMemoEnabled(),
      SnapshotSwrEnabled: getPoolDiscoverySnapshotSwrEnabled(),
      SnapshotSkipReparseEnabled: getPoolDiscoverySnapshotSkipReparseEnabled(),
      SnapshotMaxStaleSeconds: getPoolDiscoverySnapshotMaxStaleSeconds(),
      PrewarmChainsAndProtocols: getPoolSnapshotPrewarmChainsAndProtocols(),
      PrewarmIntervalMs: getPoolSnapshotPrewarmIntervalMs(),
      SnapshotRefreshJitterPercent:
        getPoolDiscoverySnapshotRefreshJitterPercent(),
      SnapshotParseOffloadEnabled:
        getPoolDiscoverySnapshotParseOffloadEnabled(),
      SnapshotParseWorkerPoolSize:
        getPoolDiscoverySnapshotParseWorkerPoolSize(),
      SnapshotParseWorkerJobTimeoutMs:
        getPoolDiscoverySnapshotParseWorkerJobTimeoutMs(),
      SnapshotParseWorkerQueueTimeoutMs:
        getPoolDiscoverySnapshotParseWorkerQueueTimeoutMs(),
      SnapshotParseWorkerMaxOldGenerationSizeMb:
        getPoolDiscoverySnapshotParseWorkerMaxOldGenerationSizeMb(),
    },
    CachedRoutes: {
      Enabled: parseBooleanEnvStrict('ROUTE_CACHE_ENABLED', true),
      HitDiscoveryEnabled: parseBooleanEnvStrict(
        'ROUTE_CACHE_HIT_DISCOVERY_ENABLED',
        true
      ),
      HitDiscoveryChains: parseChainListStrictOrAll(
        'ROUTE_CACHE_HIT_DISCOVERY_CHAINS',
        process.env.ROUTE_CACHE_HIT_DISCOVERY_CHAINS,
        SUPPORTED_CHAIN_IDS
      ),
      AggHooksReadEnabled: true,
      AggHooksWriteEnabled: false,
      Erc4626WrapperHooksReadEnabled: true,
      Erc4626WrapperHooksWriteEnabled: false,
      RouteCacheEntryRefreshSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__,
      RouteCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__ * __PLACEHOLDER__, // __PLACEHOLDER__ days
      ShortRouteCacheEntryTtlSeconds: __PLACEHOLDER__ * __PLACEHOLDER__,
      RouteCacheEntryTtlSecondsByChain: getRouteCacheEntryTtlSecondsByChain(),
      CachedRoutesToRetrieve: __PLACEHOLDER__,
      CachedRoutesToKeepAfterScoring: __PLACEHOLDER__,
      SkipAsyncCacheUpdateCall: false, // always false in prod
      NoRouteCacheTtlSeconds: __PLACEHOLDER__,
    },
    RouteFinder: {
      MaxHops: __PLACEHOLDER__,
      MaxHopsExtended: __PLACEHOLDER__, // Disabled for sync (same as MaxHops)
      MinRoutesThreshold: __PLACEHOLDER__, // Disabled for sync
      MaxExtendedRoutes: __PLACEHOLDER__, // Disabled for sync
      MaxRoutes: 100,
      MaxSplits: __PLACEHOLDER__,
      MaxSplitRoutes: __PLACEHOLDER__,
      RouteSplitPercentage: __PLACEHOLDER__,
      RouteSplitTimeoutMs: __PLACEHOLDER__,
      AllowMixedPools: false,
      CrossChainLiquidityPoolsEnabled: new Set<ChainId>(),
    },
    S3: {
      poolBucketName: s3PoolBucketName || getEnv('S3_POOL_BUCKET_NAME', 'N/A'),
      poolBaseKey: 'poolCacheGzip.json',
      region: 'us-east-__PLACEHOLDER__',
    },
    Simulation: {
      TopNQuotes: __PLACEHOLDER__,
      Enabled: false,
      MaxSeededAttempts: __PLACEHOLDER__,
      UnderDeliveryToleranceBps: getSimulationUnderDeliveryToleranceBps(),
      UnderDeliveryChains: getSimulationUnderDeliveryChains(),
    },
    TopPoolsSelector: {
      PoolSelectionConfig: poolSelectionConfig,
      AggHooksPoolSelectionConfig: aggHooksPoolSelectionPerChainConfig,
    },
    OnChainQuoteFetcher: {
      maxRetries: __PLACEHOLDER__,
      minBatchSize: __PLACEHOLDER__,
      transientRetries: __PLACEHOLDER__,
      multicallBatchSizeByChain: parsePositiveIntRecordEnvOrEmpty(
        'MULTICALL_BATCH_SIZE_BY_CHAIN'
      ),
      multicallGasLimitByChain: parsePositiveIntRecordEnvOrEmpty(
        'MULTICALL_GAS_LIMIT_BY_CHAIN'
      ),
    },
    L1L2GasCostFetcher: {
      // Note: Enabling this will increase latency, use caution. We need some better mechanism for calldata generation - it's too costly (rpc calls, fresh pool details per candidate).
      OpStackEnabled: false,
      // This is fine as long as SkipArbitrumCallDataGenerationAndApproximate = true.
      ArbitrumEnabled: false,
      // Note: Disabling this will increase latency, use caution. We need some better mechanism for calldata generation - it's too costly (rpc calls, fresh pool details per candidate).
      SkipArbitrumCallDataGenerationAndApproximate: true,
      // Checked on a sample calldata for a __PLACEHOLDER__ way split quote, ith multiple hops, and it's __PLACEHOLDER__ chars. Let's be conservative and use __PLACEHOLDER__.
      ArbitrumCallDataApproximateSize: __PLACEHOLDER__,
    },
    GasEstimation: {
      Enabled: false,
    },
    ResponseRequirements: {
      NeedsBlockNumber: false,
      NeedsUpToDatePoolsInfo: true,
    },
    BlockNumberCache: {
      TtlMs: getBlockNumberCacheTtlMs(),
      TtlMsByChain: getBlockNumberCacheTtlMsByChain(),
    },
    FeeOnTransfer: {
      V2AdjustmentEnabled: true,
    },
    IntermediaryTokens: {
      BlockaidFlaggedChains: getBlockaidFlaggedIntermediaryChains(),
    },
  };
};

// Returns the configuration object for uniroute async service.
export const getUniRouteAsyncConfig = (
  s3PoolBucketName?: string
): IUniRouteServiceConfig => {
  // Use the sync config as a base and override the async specific fields
  const syncConfig = getUniRouteSyncConfig(s3PoolBucketName);

  return {
    ...syncConfig,
    Lambda: {
      ...syncConfig.Lambda,
      Type: LambdaType.Async,
      // Gates the /quoteLong HTTP route only (the SQS worker path is
      // unbounded). Sized for pre-split p99 (~__PLACEHOLDER__.5s worst bucket) + the 30s
      // split budget + post-split work, with margin.
      TimeoutSeconds: __PLACEHOLDER__,
    },
    RouteFinder: {
      ...syncConfig.RouteFinder,
      MaxHopsExtended: __PLACEHOLDER__,
      MinRoutesThreshold: __PLACEHOLDER__,
      MaxExtendedRoutes: __PLACEHOLDER__,
      MaxRoutes: 600,
      MaxSplitRoutes: __PLACEHOLDER__,
      // Async populates the route cache. Large-notional deep searches
      // saturate the budget (usd_massive p95 was PINNED at the previous 20s
      // cap with a __PLACEHOLDER__% timeout rate; usd_1M p95 = __PLACEHOLDER__.2s) and each split
      // level deeper costs ~__PLACEHOLDER__-13x the last — 30s un-pins usd_1M and buys
      // usd_massive roughly one more level. Worst-case processing time
      // feeds the SQS VisibilityTimeout sizing in freshRequestsQueue.ts —
      // raise that too if this grows.
      RouteSplitTimeoutMs: __PLACEHOLDER__,
      // Keep the full deep-search budget on every chain.
      RouteSplitTimeoutMsCapByChain: undefined,
    },
    OnChainQuoteFetcher: {
      ...syncConfig.OnChainQuoteFetcher,
      // One more quote round trip fits the async budget, and only async
      // writes the no-route cache a dropped route would block.
      transientRetries: __PLACEHOLDER__,
    },
  };
};

export const getQuickRouteAsyncConfig = (
  s3PoolBucketName?: string
): IUniRouteServiceConfig => {
  const syncConfig = getQuickRouteSyncConfig(s3PoolBucketName);
  return {
    ...syncConfig,
    Lambda: {
      ...syncConfig.Lambda,
      Type: LambdaType.Async,
    },
    OnChainQuoteFetcher: {
      ...syncConfig.OnChainQuoteFetcher,
      transientRetries: __PLACEHOLDER__,
    },
  };
};

/** Floor on the caller-supplied maxRoutingTimeMs budget: anything lower is
 * ignored, so a misconfigured near-zero value upstream can't collapse the
 * split search. Mirrors trading's MIN_INTEGRATOR_MAX_ROUTING_TIME_MS. */
export const MIN_REQUEST_ROUTING_TIME_BUDGET_MS = __PLACEHOLDER__;

/** Effective split-search budget for a chain: the configured timeout, lowered
 * (never raised) by the chain's entry in RouteSplitTimeoutMsCapByChain. */
export const getRouteSplitTimeoutMs = (
  routeFinderConfig: IUniRouteServiceConfig['RouteFinder'],
  chainId: ChainId
): number => {
  const cap = routeFinderConfig.RouteSplitTimeoutMsCapByChain?.[chainId];
  return cap === undefined
    ? routeFinderConfig.RouteSplitTimeoutMs
    : Math.min(routeFinderConfig.RouteSplitTimeoutMs, cap);
};

/** Reduced RouteFinder overrides for sync cache-miss path (lower latency, smaller search space). */
export const getUniRouteSyncCacheMissRouteFinderOverrides = (): Partial<
  IUniRouteServiceConfig['RouteFinder']
> => ({
  MaxRoutes: 50,
  MaxSplits: __PLACEHOLDER__,
  RouteSplitPercentage: __PLACEHOLDER__,
  RouteSplitTimeoutMs: __PLACEHOLDER__,
  MaxSplitRoutes: __PLACEHOLDER__,
});

export const getUniRouteTestConfig = (
  lambdaType: LambdaType = LambdaType.Sync,
  s3PoolBucketName?: string
): IUniRouteServiceConfig => {
  if (lambdaType === LambdaType.Async) {
    return getUniRouteAsyncConfig(s3PoolBucketName);
  } else if (lambdaType === LambdaType.Sync) {
    return getUniRouteSyncConfig(s3PoolBucketName);
  }
  throw new Error(`Unknown lambda type: ${lambdaType}`);
};

export const buildMetricKey = (metric: string) => {
  return `UniRouteService.Metric.${metric}`;
};

export const TAG_STATUS_SUCCESS = 'status:success';
export const TAG_STATUS_FAILURE = 'status:failure';

export enum MetricFailureReason {
  RPC_ERROR = 'rpc_error',
  /** A resent transient quote batch still left routes unquoted. */
  TRANSIENT_RETRY_EXHAUSTED = 'exhausted',
  /** The attempt resending transient quote batches threw before it settled. */
  TRANSIENT_RETRY_FAILED = 'resend_failed',
  /** Transient quote batches the upstream refused for rate were not resent. */
  TRANSIENT_RETRY_RATE_LIMITED = 'rate_limited',
  /** The quote's caller stopped waiting (route timeout, disconnect, deadline). */
  CALLER_ABORTED = 'caller_aborted',
  /** A periodic pass was skipped because the previous one is still running. */
  IN_FLIGHT = 'in_flight',
  REDIS_READ_ERROR = 'redis_read_error',
  REDIS_WRITE_ERROR = 'redis_write_error',
  SQS_SEND_ERROR = 'sqs_send_error',
  ZLCA_QUOTER_PRICE_UNAVAILABLE = 'zlca_quoter_price_unavailable',
  /** The larger ZLCA price probe reverted; the first answer was kept. */
  ZLCA_QUOTER_RETRY_REVERTED_KEPT_FIRST = 'retry_reverted_kept_first',
  /** The larger ZLCA price probe reverted after a too-coarse first answer. */
  ZLCA_QUOTER_RETRY_REVERTED = 'retry_reverted',
  /**
   * A permissioned hook's quote shims could not be built, so the ZLCA price
   * probe was not sent.
   */
  PERMISSIONED_OVERRIDES_UNAVAILABLE = 'permissioned_overrides_unavailable',
  /**
   * A quote calldata template whose splice does not reproduce the direct
   * encode of its route shape, so every call of that shape encodes directly.
   */
  SPLICE_MISMATCH = 'splice_mismatch',
  /** A quote amount wider than a calldata template's sentinel can vouch for, so it encodes directly. */
  AMOUNT_OUT_OF_RANGE = 'amount_out_of_range',
  /**
   * A canonical pool (`CanonicalPools`) is absent from the loaded snapshot
   * of its protocol: the registry id is wrong or the snapshot lacks the
   * pool. Either leaves the token unroutable.
   */
  NO_CANONICAL_POOL_PRESENT = 'no_canonical_pool_present',
  /** Building a TopPoolsSelector selection view from a snapshot threw. */
  SELECTION_VIEW_BUILD_ERROR = 'selection_view_build_error',
  /**
   * eth_feeHistory failed or returned no base fee, so a request's priority
   * fee was dropped and the gas price fell back to eth_gasPrice.
   */
  BASE_FEE_UNAVAILABLE = 'base_fee_unavailable',
}

/** `status:` tag, plus the hardcoded `reason:` tag on failure. */
export const buildStatusTags = (
  succeeded: boolean,
  failureReason: MetricFailureReason
): string[] =>
  succeeded
    ? [TAG_STATUS_SUCCESS]
    : [TAG_STATUS_FAILURE, `reason:${failureReason}`];

export const SUPPORTED_CHAINS: ChainId[] = [
  ChainId.MAINNET,
  ChainId.OPTIMISM,
  ChainId.ARBITRUM,
  ChainId.POLYGON,
  ChainId.SEPOLIA,
  ChainId.CELO,
  ChainId.BNB,
  ChainId.AVAX,
  ChainId.BASE,
  ChainId.ZORA,
  ChainId.ZKSYNC,
  ChainId.WORLDCHAIN,
  ChainId.UNICHAIN_SEPOLIA,
  ChainId.MONAD_TESTNET,
  ChainId.MONAD,
  ChainId.BASE_SEPOLIA,
  ChainId.UNICHAIN,
  ChainId.SONEIUM,
  ChainId.XLAYER,
  ChainId.TEMPO,
  ChainId.LINEA,
  ChainId.ARC,
  ChainId.MEGAETH,
  ChainId.ROBINHOOD,
  ChainId.INK,
  ChainId.ELYSIUM,
];

/** `SUPPORTED_CHAINS` as a set, for validating chain-list env vars. */
export const SUPPORTED_CHAIN_IDS: ReadonlySet<number> = new Set<number>(
  SUPPORTED_CHAINS
);

export const V2_SUPPORTED = [
  ChainId.MAINNET,
  ChainId.SEPOLIA,
  ChainId.ARBITRUM,
  ChainId.OPTIMISM,
  ChainId.POLYGON,
  ChainId.BASE,
  ChainId.BNB,
  ChainId.AVAX,
  ChainId.MONAD_TESTNET,
  ChainId.MONAD,
  ChainId.UNICHAIN_SEPOLIA,
  ChainId.UNICHAIN,
  ChainId.SONEIUM,
  ChainId.WORLDCHAIN,
  ChainId.XLAYER,
  ChainId.TEMPO,
  ChainId.LINEA,
  ChainId.ARC,
  ChainId.MEGAETH,
  ChainId.ROBINHOOD,
  ChainId.INK,
  ChainId.ELYSIUM,
];

export const V4_SUPPORTED = [
  ChainId.MAINNET,
  ChainId.SEPOLIA,
  ChainId.ARBITRUM,
  ChainId.OPTIMISM,
  ChainId.POLYGON,
  ChainId.BASE,
  ChainId.BNB,
  ChainId.AVAX,
  ChainId.MONAD_TESTNET,
  ChainId.MONAD,
  ChainId.UNICHAIN_SEPOLIA,
  ChainId.UNICHAIN,
  ChainId.SONEIUM,
  ChainId.CELO,
  ChainId.WORLDCHAIN,
  ChainId.ZORA,
  ChainId.XLAYER,
  ChainId.TEMPO,
  ChainId.LINEA,
  ChainId.ARC,
  ChainId.MEGAETH,
  ChainId.ROBINHOOD,
  ChainId.INK,
  ChainId.ELYSIUM,
];

export const MIXED_SUPPORTED = [
  ChainId.MAINNET,
  ChainId.SEPOLIA,
  ChainId.BASE,
  ChainId.UNICHAIN,
  ChainId.ARBITRUM,
  ChainId.POLYGON,
  ChainId.OPTIMISM,
  ChainId.AVAX,
  ChainId.BNB,
  ChainId.WORLDCHAIN,
  ChainId.ZORA,
  ChainId.SONEIUM,
  ChainId.XLAYER,
  ChainId.TEMPO,
  ChainId.LINEA,
  ChainId.MEGAETH,
  ChainId.ROBINHOOD,
  ChainId.INK,
  ChainId.ELYSIUM,
];

// Arbitrum One + Arbitrum Orbit chains that share the same L1-cost gas model
// (gas info precompile at 0x6c, calldata-byte L1 fee). Each entry needs a
// matching ArbitrumGasDataProvider wired in dependencies.ts.
export const ARBITRUM_ORBIT_CHAINS = [ChainId.ARBITRUM, ChainId.ROBINHOOD];

export const OPTIMISM_STACK_CHAINS = [
  ChainId.OPTIMISM,
  ChainId.BASE,
  ChainId.ZORA,
  ChainId.WORLDCHAIN,
  ChainId.UNICHAIN_SEPOLIA,
  ChainId.UNICHAIN,
  ChainId.SONEIUM,
  ChainId.XLAYER,
  ChainId.INK,
];

export interface IPoolSelectionConfig {
  topNDirectPairs: number; // Pools with both tokenIn and tokenOut
  topNOneHopPairs: number; // Pools with either tokenIn or tokenOut

  // We do this because some platform tokens (e.g. connected to zora) have top TVL pools that are non ETH/WETH pools, so we need to include them
  // for better connectivity with other long tail tokens.
  // For more details, see ROUTE-__PLACEHOLDER__ and |TopPoolsSelector.getTopNPoolsForIntermediaryToken| method.
  topNSecondHopPairs: number;
  topNPairs: number; // Top N pools with highest liquidity
  topNWithBaseTokenEach: number; // Top N pools with each base token + tokenIn or tokenOut
  topNWithBaseToken: number;
}

// Default pool selection config for all chains
export const defaultPoolSelectionConfig: IPoolSelectionConfig = {
  topNDirectPairs: __PLACEHOLDER__,
  topNOneHopPairs: __PLACEHOLDER__,
  topNSecondHopPairs: __PLACEHOLDER__,
  topNPairs: __PLACEHOLDER__,
  topNWithBaseTokenEach: __PLACEHOLDER__,
  topNWithBaseToken: __PLACEHOLDER__,
};

// Pool selection config for agg hook pools.
// AggHooksTopPoolsSelector only selects direct pairs, so only topNDirectPairs
// is meaningful here. The other fields are set to __PLACEHOLDER__ since agg hook pools are
// always direct-swap pools (tokenIn ↔ tokenOut) and don't need multi-hop heuristics.
export const aggHooksPoolSelectionConfig: IPoolSelectionConfig = {
  topNDirectPairs: __PLACEHOLDER__,
  topNOneHopPairs: __PLACEHOLDER__,
  topNSecondHopPairs: __PLACEHOLDER__,
  topNPairs: __PLACEHOLDER__,
  topNWithBaseTokenEach: __PLACEHOLDER__,
  topNWithBaseToken: __PLACEHOLDER__,
};

export const poolSelectionConfig: Record<ChainId, IPoolSelectionConfig> = {
  [ChainId.MAINNET]: {...defaultPoolSelectionConfig},
  [ChainId.OPTIMISM]: {...defaultPoolSelectionConfig},
  [ChainId.ARBITRUM]: {...defaultPoolSelectionConfig},
  [ChainId.POLYGON]: {...defaultPoolSelectionConfig},
  [ChainId.SEPOLIA]: {...defaultPoolSelectionConfig},
  [ChainId.CELO]: {...defaultPoolSelectionConfig},
  [ChainId.BNB]: {...defaultPoolSelectionConfig},
  [ChainId.AVAX]: {...defaultPoolSelectionConfig},
  [ChainId.BASE]: {...defaultPoolSelectionConfig},
  [ChainId.ZORA]: {...defaultPoolSelectionConfig},
  [ChainId.ZKSYNC]: {...defaultPoolSelectionConfig},
  [ChainId.WORLDCHAIN]: {...defaultPoolSelectionConfig},
  [ChainId.UNICHAIN_SEPOLIA]: {...defaultPoolSelectionConfig},
  [ChainId.MONAD_TESTNET]: {...defaultPoolSelectionConfig},
  [ChainId.MONAD]: {...defaultPoolSelectionConfig},
  [ChainId.BASE_SEPOLIA]: {...defaultPoolSelectionConfig},
  [ChainId.UNICHAIN]: {...defaultPoolSelectionConfig},
  [ChainId.SONEIUM]: {...defaultPoolSelectionConfig},
  [ChainId.XLAYER]: {...defaultPoolSelectionConfig},
  [ChainId.TEMPO]: {...defaultPoolSelectionConfig},
  [ChainId.LINEA]: {...defaultPoolSelectionConfig},
  [ChainId.ARC]: {...defaultPoolSelectionConfig},
  [ChainId.MEGAETH]: {...defaultPoolSelectionConfig},
  [ChainId.ROBINHOOD]: {...defaultPoolSelectionConfig},
  [ChainId.INK]: {...defaultPoolSelectionConfig},
  [ChainId.ELYSIUM]: {...defaultPoolSelectionConfig},
};

export const aggHooksPoolSelectionPerChainConfig: Record<
  ChainId,
  IPoolSelectionConfig
> = {
  [ChainId.MAINNET]: {...aggHooksPoolSelectionConfig},
  [ChainId.OPTIMISM]: {...aggHooksPoolSelectionConfig},
  [ChainId.ARBITRUM]: {...aggHooksPoolSelectionConfig},
  [ChainId.POLYGON]: {...aggHooksPoolSelectionConfig},
  [ChainId.SEPOLIA]: {...aggHooksPoolSelectionConfig},
  [ChainId.CELO]: {...aggHooksPoolSelectionConfig},
  [ChainId.BNB]: {...aggHooksPoolSelectionConfig},
  [ChainId.AVAX]: {...aggHooksPoolSelectionConfig},
  [ChainId.BASE]: {...aggHooksPoolSelectionConfig},
  [ChainId.ZORA]: {...aggHooksPoolSelectionConfig},
  [ChainId.ZKSYNC]: {...aggHooksPoolSelectionConfig},
  [ChainId.WORLDCHAIN]: {...aggHooksPoolSelectionConfig},
  [ChainId.UNICHAIN_SEPOLIA]: {...aggHooksPoolSelectionConfig},
  [ChainId.MONAD_TESTNET]: {...aggHooksPoolSelectionConfig},
  [ChainId.MONAD]: {...aggHooksPoolSelectionConfig},
  [ChainId.BASE_SEPOLIA]: {...aggHooksPoolSelectionConfig},
  [ChainId.UNICHAIN]: {...aggHooksPoolSelectionConfig},
  [ChainId.SONEIUM]: {...aggHooksPoolSelectionConfig},
  [ChainId.XLAYER]: {...aggHooksPoolSelectionConfig},
  [ChainId.TEMPO]: {...aggHooksPoolSelectionConfig},
  [ChainId.LINEA]: {...aggHooksPoolSelectionConfig},
  [ChainId.ARC]: {...aggHooksPoolSelectionConfig},
  [ChainId.MEGAETH]: {...aggHooksPoolSelectionConfig},
  [ChainId.ROBINHOOD]: {...aggHooksPoolSelectionConfig},
  [ChainId.INK]: {...aggHooksPoolSelectionConfig},
  [ChainId.ELYSIUM]: {...aggHooksPoolSelectionConfig},
};

// Mapping of chainId to Set of token addresses that require gasPrice to be passed to simulation
// Token addresses should be in lowercase for comparison
export const needsGasPriceFetchingMapping: Record<ChainId, Set<string>> = {
  [ChainId.MAINNET]: new Set<string>(),
  [ChainId.OPTIMISM]: new Set<string>(),
  [ChainId.ARBITRUM]: new Set<string>(),
  [ChainId.POLYGON]: new Set<string>(),
  [ChainId.SEPOLIA]: new Set<string>(),
  [ChainId.CELO]: new Set<string>(),
  [ChainId.BNB]: new Set<string>(),
  [ChainId.AVAX]: new Set<string>(),
  [ChainId.BASE]: new Set<string>([
    '0x086d596d7062b3cdddaaa3714d656508668028fd', // DEEPR
  ]),
  [ChainId.ZORA]: new Set<string>(),
  [ChainId.ZKSYNC]: new Set<string>(),
  [ChainId.WORLDCHAIN]: new Set<string>(),
  [ChainId.UNICHAIN_SEPOLIA]: new Set<string>(),
  [ChainId.MONAD_TESTNET]: new Set<string>(),
  [ChainId.MONAD]: new Set<string>(),
  [ChainId.BASE_SEPOLIA]: new Set<string>(),
  [ChainId.UNICHAIN]: new Set<string>(),
  [ChainId.SONEIUM]: new Set<string>(),
  [ChainId.XLAYER]: new Set<string>(),
  [ChainId.TEMPO]: new Set<string>(),
  [ChainId.LINEA]: new Set<string>(),
  [ChainId.ARC]: new Set<string>(),
  [ChainId.MEGAETH]: new Set<string>(),
  [ChainId.ROBINHOOD]: new Set<string>(),
  [ChainId.INK]: new Set<string>(),
  [ChainId.ELYSIUM]: new Set<string>(),
};

export const needsGasPriceFetching = (
  chainId: ChainId,
  tokenInAddress: string,
  tokenOutAddress: string
): boolean => {
  const tokenSet = needsGasPriceFetchingMapping[chainId];
  if (!tokenSet || tokenSet.size === __PLACEHOLDER__) {
    return false;
  }
  return (
    tokenSet.has(tokenInAddress.toLowerCase()) ||
    tokenSet.has(tokenOutAddress.toLowerCase())
  );
};
