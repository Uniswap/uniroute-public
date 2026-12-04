import {ethers} from 'ethers';
import type {JsonRpcProvider} from '@ethersproject/providers';
import {S3Client} from '@aws-sdk/client-s3';

import type {Logger} from '../sor-providers/util/log';
import {IMetric, MetricLoggerUnit} from '../sor-providers/util/metric';
import {withTimeout} from './withTimeout';
import {
  DynamicErc4626WrapperRegistry,
  dynamicErc4626WrapperRegistryConfigFromEnv,
} from '../../../core/registry/DynamicErc4626WrapperRegistry';
import {
  allowlistedFactoryReaders,
  erc4626VaultInspector,
  FactoryHookEnumerator,
  IFactoryHookEnumerator,
} from './factoryHookEnumerator';
import {setDynamicZlcaHooks} from './dynamicZlcaHooks';
import {
  KnownAssetsForChain,
  KnownXStockAssets,
  STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN,
} from './knownXStockAssets';
import {
  TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN,
  TrustedZlcaHookFactory,
} from './trustedZlcaHookFactories';

export type ProviderFactory = (chainId: number) => JsonRpcProvider | undefined;

export type EnumeratorFactory = (
  chainId: number,
  provider: JsonRpcProvider,
  factories: TrustedZlcaHookFactory[],
  logger: Logger,
  metric?: IMetric,
  knownAssets?: () => Promise<ReadonlySet<string>>
) => IFactoryHookEnumerator;

const defaultEnumeratorFactory: EnumeratorFactory = (
  chainId,
  provider,
  factories,
  logger,
  metric,
  knownAssets
) =>
  new FactoryHookEnumerator(
    chainId,
    factories,
    allowlistedFactoryReaders(provider),
    logger,
    {metric, vaultInspector: erc4626VaultInspector(provider), knownAssets}
  );

/**
 * Keeps the process-wide dynamic ZLCA hook store (`dynamicZlcaHooks.ts`) in
 * sync with on-chain state by enumerating the trusted factories for every
 * chain in `TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN`.
 *
 * Both containers run one of these: the serving/SQS processes via `start()`
 * (immediate refresh + interval, see dependencies.ts), the pool-caching
 * cron via a `refreshOnce()` await at the top of each run (see
 * cachePools.ts). Fail-open per chain: a failed refresh keeps that chain's
 * last-known-good set (empty at boot = today's behavior) and never throws.
 */
export interface DynamicZlcaHooksRefresherOptions {
  metric?: IMetric;
  intervalMs?: number;
  perChainTimeoutMs?: number;
  enumeratorFactory?: EnumeratorFactory;
  /**
   * Resolves the known xStock assets of a vault-gated factory's chain
   * (`KnownXStockAssets`). Without it a gated factory admits nothing
   * (fail-closed).
   */
  knownAssetsForChain?: KnownAssetsForChain;
}

export class DynamicZlcaHooksRefresher {
  private readonly enumerators = new Map<number, IFactoryHookEnumerator>();
  private readonly metric: IMetric | undefined;
  private readonly intervalMs: number;
  private readonly perChainTimeoutMs: number;
  private readonly enumeratorFactory: EnumeratorFactory;
  private readonly knownAssetsForChain: KnownAssetsForChain | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly providerFactory: ProviderFactory,
    private readonly logger: Logger,
    options: DynamicZlcaHooksRefresherOptions = {}
  ) {
    this.metric = options.metric;
    this.intervalMs = options.intervalMs ?? 60_000;
    this.perChainTimeoutMs = options.perChainTimeoutMs ?? 15_000;
    this.enumeratorFactory =
      options.enumeratorFactory ?? defaultEnumeratorFactory;
    this.knownAssetsForChain = options.knownAssetsForChain;
  }

  private inFlight = false;

  async refreshOnce(): Promise<void> {
    // In-flight guard: withTimeout abandons (cannot cancel) a slow
    // enumerate(), so without this, ticks pile concurrent enumerations onto
    // an already-degraded RPC (each cold chunk = up to 50 parallel eth_calls).
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      for (const [chainIdStr, factories] of Object.entries(
        TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
      )) {
        if (factories.length === 0) continue;
        const chainId = Number(chainIdStr);
        try {
          const enumerator = this.getEnumerator(chainId, factories);
          if (!enumerator) continue;
          const hooks = await withTimeout(
            enumerator.enumerate(),
            this.perChainTimeoutMs,
            `zlcaFactoryHooks-${chainId}`
          );
          setDynamicZlcaHooks(chainId, hooks, enumerator.flagsByHook());
          this.metric?.putMetric(
            'zlcaDynamicHooks.refresh',
            1,
            MetricLoggerUnit.Count,
            {chainId: chainId.toString(), status: 'success'}
          );
          // Deliberately a Count, NOT unit None: None maps to a `.dist`
          // distribution, and uniroute has strict DIST_METRIC_ALLOWLISTS
          // enforcement — an unallowlisted dist auto-allowlists infra tags
          // on first emission (the ~85× timeseries spike class). The
          // fleet-summed default view is imperfect; diagnose a single
          // empty store via `by {host}` (dogstatsd host tag) or the
          // per-host zlcaDynamicHooks.refresh{status:failure} signal.
          this.metric?.putMetric(
            'zlcaDynamicHooks.active',
            hooks.size,
            MetricLoggerUnit.Count,
            {chainId: chainId.toString()}
          );
        } catch (error) {
          // Last-known-good state for this chain is kept; retried next tick.
          this.logger.warn(
            `DynamicZlcaHooksRefresher: refresh failed for chain ${chainId}: ${error}`
          );
          this.metric?.putMetric(
            'zlcaDynamicHooks.refresh',
            1,
            MetricLoggerUnit.Count,
            {
              chainId: chainId.toString(),
              status: 'failure',
              reason: 'refresh_error',
            }
          );
        }
      }
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * Starts the interval and returns the initial refresh's promise so boot
   * sequences can await first population of the dynamic store (bounded by
   * the caller — see init.ts) before serving quotes.
   */
  start(): Promise<void> {
    if (this.timer) return Promise.resolve();
    const initialRefresh = this.refreshOnce();
    this.timer = setInterval(() => void this.refreshOnce(), this.intervalMs);
    this.timer.unref?.();
    return initialRefresh;
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private getEnumerator(
    chainId: number,
    factories: TrustedZlcaHookFactory[]
  ): IFactoryHookEnumerator | undefined {
    let enumerator = this.enumerators.get(chainId);
    if (!enumerator) {
      const provider = this.providerFactory(chainId);
      if (!provider) {
        this.logger.warn(
          `DynamicZlcaHooksRefresher: no RPC provider for chain ${chainId}, skipping factory enumeration`
        );
        return undefined;
      }
      const resolve = this.knownAssetsForChain;
      enumerator = this.enumeratorFactory(
        chainId,
        provider,
        factories,
        this.logger,
        this.metric,
        resolve ? () => resolve(chainId) : undefined
      );
      this.enumerators.set(chainId, enumerator);
    }
    return enumerator;
  }
}

/**
 * Builds a refresher whose providers point at the UniRPC gateway
 * (`<endpoint>/rpc/<chainId>`, like dependencies.ts). Used by the
 * pool-caching cron; the serving path instead injects its
 * `uniRpcProviderMap` directly. Returns undefined when no endpoint env is
 * set or no chain has trusted factories configured — callers treat that as
 * feature-inactive.
 *
 * Endpoint choice: prefer UNI_RPC_V2_INTERNAL_ENDPOINT — it is the endpoint
 * every working serving-path provider uses, and observed in dev that
 * enumeration via UNI_RPC_ENDPOINT fails from the cron container (steady
 * FactoryZlcaHooks.enumerate.error on the cron cadence) while the same
 * calls through the v2-internal endpoint succeed.
 */
export function createDynamicZlcaHooksRefresherFromEnv(
  logger: Logger,
  metric?: IMetric,
  intervalMs?: number
): DynamicZlcaHooksRefresher | undefined {
  const uniRpcEndpoint =
    process.env.UNI_RPC_V2_INTERNAL_ENDPOINT || process.env.UNI_RPC_ENDPOINT;
  if (!uniRpcEndpoint) return undefined;
  const hasFactories = Object.values(
    TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
  ).some(factories => factories.length > 0);
  if (!hasFactories) return undefined;

  const providers = new Map<number, JsonRpcProvider>();
  const providerFactory: ProviderFactory = chainId => {
    let provider = providers.get(chainId);
    if (!provider) {
      provider = new ethers.providers.StaticJsonRpcProvider(
        // skipFetchSetup + timeout + service-id header mirror
        // dependencies.ts — ethers v5's fetch path is unreliable in the ECS
        // runtime, and a hung socket must not outlive the per-chain
        // withTimeout that abandons it. The header is optional attribution
        // (unirpc-v2 falls back to 'unspecified').
        {
          url: `${uniRpcEndpoint}/rpc/${chainId}`,
          skipFetchSetup: true,
          timeout: 10_000,
          headers: {['x-uni-service-id']: 'uniroute-pool-caching'},
        },
        chainId
      );
      providers.set(chainId, provider);
    }
    return provider;
  };

  // The cron's known-asset set: the static list plus its own S3-backed
  // xStocks registry (the serving path injects the shared registry from
  // dependencies.ts). Without a bucket the registry contributes nothing and
  // the static list alone decides, the same as the serving path.
  const knownAssets = new KnownXStockAssets(
    STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN,
    new DynamicErc4626WrapperRegistry(
      new S3Client({}),
      dynamicErc4626WrapperRegistryConfigFromEnv()
    )
  );

  return new DynamicZlcaHooksRefresher(providerFactory, logger, {
    metric,
    intervalMs,
    knownAssetsForChain: chainId => knownAssets.forChain(chainId),
  });
}
