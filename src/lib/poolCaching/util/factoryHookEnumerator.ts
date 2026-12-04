import {ethers} from 'ethers';
import type {JsonRpcProvider} from '@ethersproject/providers';

import {isCallRevert} from '../../ethersCallRevert';
import type {Logger} from '../sor-providers/util/log';
import {IMetric, MetricLoggerUnit} from '../sor-providers/util/metric';
import type {TrustedZlcaHookFactory} from './trustedZlcaHookFactories';
import type {DynamicZlcaHookFlags} from './dynamicZlcaHooks';
import {
  checkVaultFamily,
  Erc4626VaultFamily,
  Erc4626VaultInspector,
  ResolvedErc4626VaultFamily,
  VaultGateDecision,
  VaultGateRejection,
  resolveVaultFamily,
} from './erc4626VaultGate';

/**
 * Minimal ABI for Uniswap/v4-hooks-public `AllowlistedFactory`. Enumeration
 * (`allDeploymentsLength` / `allDeployments`) is the discovery path;
 * `creationCodeHashOf` identifies a deployment's build for a factory with
 * `excludedCreationCodeHashes`; `isFromFactory` is included for a possible
 * future pool-driven verification path but is unused today.
 */
export const ALLOWLISTED_FACTORY_ABI = [
  'function allDeploymentsLength() view returns (uint256)',
  'function allDeployments(uint256 index) view returns (address deployed)',
  'function creationCodeHashOf(address deployed) view returns (bytes32)',
  'function isFromFactory(address deployed) view returns (bool)',
];

/**
 * The `AllowlistedFactory` views enumeration reads. `blockTag` pins the
 * read to one block so a gated factory's index reads and its per-deployment
 * gate reads all observe the same chain state (undefined = latest).
 */
export interface AllowlistedFactoryReader {
  allDeploymentsLength(blockTag?: number): Promise<number>;
  allDeployments(index: number, blockTag?: number): Promise<string>;
  /** The deployment's creation-code hash; undefined when the call reverts. */
  creationCodeHashOf(
    deployed: string,
    blockTag?: number
  ): Promise<string | undefined>;
}

/** Builds the reader for one factory address. Injectable for tests. */
export type FactoryReaderFactory = (
  factoryAddress: string
) => AllowlistedFactoryReader;

/** Readers that call the factories over `provider`. */
export const allowlistedFactoryReaders =
  (provider: JsonRpcProvider): FactoryReaderFactory =>
  factoryAddress => {
    const contract = new ethers.Contract(
      factoryAddress,
      ALLOWLISTED_FACTORY_ABI,
      provider
    );
    return {
      allDeploymentsLength: async blockTag => {
        const length: ethers.BigNumber =
          await contract.callStatic.allDeploymentsLength(
            blockTag === undefined ? {} : {blockTag}
          );
        return length.toNumber();
      },
      allDeployments: async (index, blockTag) => {
        const deployed: string = await contract.callStatic.allDeployments(
          index,
          blockTag === undefined ? {} : {blockTag}
        );
        return deployed;
      },
      creationCodeHashOf: (deployed, blockTag) =>
        addressViewOrUndefined(() =>
          contract.callStatic.creationCodeHashOf(
            deployed,
            blockTag === undefined ? {} : {blockTag}
          )
        ),
    };
  };

const ERC4626_WRAPPER_HOOK_ABI = ['function vault() view returns (address)'];
const ERC4626_VAULT_ABI = [
  'function owner() view returns (address)',
  'function pauser() view returns (address)',
  'function asset() view returns (address)',
];

// A revert (the contract does not implement the view) is an answer — the
// deployment is not an admissible vault. ethers v5 wraps a transport failure
// on an eth_call in the same CALL_EXCEPTION as a revert without data, so the
// classification looks through it (isCallRevert); anything that is not
// positively a revert is rethrown and the whole range is retried.
async function addressViewOrUndefined(
  call: () => Promise<string>
): Promise<string | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isCallRevert(error)) return undefined;
    throw error;
  }
}

/** The vault gate's reads over `provider` (see erc4626VaultGate.ts). */
export const erc4626VaultInspector = (
  provider: JsonRpcProvider
): Erc4626VaultInspector => {
  const hookContract = (hook: string) =>
    new ethers.Contract(hook, ERC4626_WRAPPER_HOOK_ABI, provider);
  const vaultContract = (vault: string) =>
    new ethers.Contract(vault, ERC4626_VAULT_ABI, provider);
  return {
    blockNumber: () => provider.getBlockNumber(),
    vaultOf: (hook, blockTag) =>
      addressViewOrUndefined(() =>
        hookContract(hook).callStatic.vault({blockTag})
      ),
    ownerOf: (vault, blockTag) =>
      addressViewOrUndefined(() =>
        vaultContract(vault).callStatic.owner({blockTag})
      ),
    pauserOf: (vault, blockTag) =>
      addressViewOrUndefined(() =>
        vaultContract(vault).callStatic.pauser({blockTag})
      ),
    assetOf: (vault, blockTag) =>
      addressViewOrUndefined(() =>
        vaultContract(vault).callStatic.asset({blockTag})
      ),
    runtimeCodehash: async (address, blockTag) =>
      ethers.utils.keccak256(await provider.getCode(address, blockTag)),
    storageAt: (address, slot, blockTag) =>
      provider.getStorageAt(address, slot, blockTag),
  };
};

// Index reads per RPC batch — bounds concurrent eth_calls on a cold read.
const INDEX_READ_CHUNK_SIZE = 50;

/** What `DynamicZlcaHooksRefresher` needs from an enumerator. */
export interface IFactoryHookEnumerator {
  enumerate(): Promise<ReadonlyMap<string, bigint>>;
  flagsByHook(): ReadonlyMap<string, DynamicZlcaHookFlags>;
}

export interface FactoryHookEnumeratorOptions {
  metric?: IMetric;
  /**
   * Reads for factories with `vaultFamilies`. Without it such a factory
   * admits nothing (its cursor does not move).
   */
  vaultInspector?: Erc4626VaultInspector;
  /**
   * The lowercased known xStock assets for this chain (`KnownXStockAssets`):
   * a vault-gated factory admits a vault only when its `asset()` is in this
   * set. Resolved once per `enumerate()` for a gated factory with work to
   * do. Without it, such a factory admits nothing (its cursor does not
   * move); when it resolves empty the factory is skipped WITHOUT moving its
   * cursor, so real hooks are picked up once the set is populated rather
   * than permanently rejected. Transport errors resolving it leave the
   * cursor where it was and are retried.
   */
  knownAssets?: () => Promise<ReadonlySet<string>>;
  /**
   * Most deployment indices read per factory per `enumerate()` call. There
   * is no cap on the total: a factory with a longer backlog is paged across
   * calls, so a burst of deployments (deploy is permissionless) delays later
   * hooks by a few refreshes instead of shutting them out.
   */
  maxReadsPerRefresh?: number;
  /**
   * How many later refreshes re-check a deployment rejected for
   * `vault_asset`, `vault_owner` or `vault_pauser` before rejection is final.
   * The cursor moves past a deferred deployment at once. At most
   * `maxReadsPerRefresh` deployments wait for a re-check per factory; past
   * that a deferrable rejection is final.
   */
  maxDeferredRechecks?: number;
}

const DEFAULT_MAX_READS_PER_REFRESH = 500;
const DEFAULT_MAX_DEFERRED_RECHECKS = 10;
const DEFERRABLE_REJECTIONS: ReadonlySet<VaultGateRejection> = new Set([
  'vault_asset',
  'vault_owner',
  'vault_pauser',
]);

type BuildRejection = 'excluded_creation_code' | 'creation_code_unreadable';

// A gated factory's reads for one `enumerate()`: the family set, the
// inspector, the block every read is pinned to and the known-asset test.
interface ActiveVaultGate {
  families: readonly ResolvedErc4626VaultFamily[];
  inspector: Erc4626VaultInspector;
  blockTag: number;
  isKnownAsset: (asset: string) => boolean;
}

interface DeferredRecheck {
  /** The deployment as the factory reported it (checksummed). */
  hook: string;
  rechecksLeft: number;
}

/**
 * Enumerates hooks deployed by the chain's trusted ZLCA hook factories.
 *
 * Incremental with an in-memory cursor: the factory's `allDeployments`
 * array is append-only with immutable entries, so each call reads
 * `allDeploymentsLength()` and pages indices past the last one read by THIS
 * instance, at most `maxReadsPerRefresh` per factory per call. The first
 * calls after process boot (cursor 0) work through the whole array. A
 * per-factory RPC failure leaves that factory's cursor and accumulated hooks
 * unchanged — errors are never cached, the next call retries the same range.
 */
export class FactoryHookEnumerator implements IFactoryHookEnumerator {
  private readonly cursorByFactory = new Map<string, number>();
  private readonly hooks = new Map<string, bigint>();
  private readonly flags = new Map<string, DynamicZlcaHookFlags>();
  private readonly readers = new Map<string, AllowlistedFactoryReader>();
  // Deferrable rejections, by factory then by
  // lowercased hook: re-checked on later calls while `rechecksLeft` > 0.
  private readonly deferredRechecks = new Map<
    string,
    Map<string, DeferredRecheck>
  >();
  private readonly metric: IMetric | undefined;
  private readonly vaultInspector: Erc4626VaultInspector | undefined;
  private readonly knownAssets:
    | (() => Promise<ReadonlySet<string>>)
    | undefined;
  private readonly maxReadsPerRefresh: number;
  private readonly maxDeferredRechecks: number;
  private inFlight = false;

  constructor(
    private readonly chainId: number,
    private readonly factories: TrustedZlcaHookFactory[],
    private readonly readerFactory: FactoryReaderFactory,
    private readonly logger: Logger,
    options: FactoryHookEnumeratorOptions = {}
  ) {
    this.metric = options.metric;
    this.vaultInspector = options.vaultInspector;
    this.knownAssets = options.knownAssets;
    this.maxReadsPerRefresh =
      options.maxReadsPerRefresh ?? DEFAULT_MAX_READS_PER_REFRESH;
    this.maxDeferredRechecks =
      options.maxDeferredRechecks ?? DEFAULT_MAX_DEFERRED_RECHECKS;
  }

  /**
   * Returns the accumulated hook map (lowercased hook address → per-hop gas
   * overhead inherited from the deploying factory). Never throws; failed
   * factories keep their prior state and are retried on the next call.
   * Concurrency-guarded: a caller-abandoned (timed-out) run keeps exclusive
   * ownership of the cursor state — overlapping calls return the current
   * snapshot instead of interleaving reads.
   */
  async enumerate(): Promise<ReadonlyMap<string, bigint>> {
    if (this.inFlight) return new Map(this.hooks);
    this.inFlight = true;
    try {
      for (const factory of this.factories) {
        const factoryLower = factory.factoryAddress.toLowerCase();
        try {
          await this.enumerateFactory(factory, factoryLower);
        } catch (error) {
          // Cursor, accumulated hooks and pending re-checks untouched —
          // retried next call.
          this.logger.warn(
            `FactoryHookEnumerator: enumeration failed for factory ${factory.name} (${factoryLower}) on chain ${this.chainId}: ${error}`
          );
          this.metric?.putMetric(
            'FactoryZlcaHooks.enumerate.error',
            1,
            MetricLoggerUnit.Count,
            {
              chainId: this.chainId.toString(),
              status: 'failure',
              reason: 'rpc_error',
            }
          );
        }
      }
      return new Map(this.hooks);
    } finally {
      this.inFlight = false;
    }
  }

  /**
   * The flags each accumulated hook inherits from its deploying factory
   * (lowercased hook address → flags). Same key set as `enumerate()`.
   */
  flagsByHook(): ReadonlyMap<string, DynamicZlcaHookFlags> {
    return new Map(this.flags);
  }

  private async enumerateFactory(
    factory: TrustedZlcaHookFactory,
    factoryLower: string
  ): Promise<void> {
    // A gated factory needs both an inspector and a known-asset resolver;
    // without either it admits nothing (cursor untouched). Captured into one
    // local so the rest of the method has them proven non-undefined.
    let gate:
      | {
          families: readonly Erc4626VaultFamily[];
          inspector: Erc4626VaultInspector;
          knownAssets: () => Promise<ReadonlySet<string>>;
        }
      | undefined;
    if (factory.vaultFamilies !== undefined) {
      if (!this.vaultInspector || !this.knownAssets) {
        this.logger.error(
          `FactoryHookEnumerator: factory ${factory.name} (${factoryLower}) on chain ${this.chainId} needs a vault inspector and known-asset set; admitting nothing`
        );
        return;
      }
      gate = {
        families: factory.vaultFamilies,
        inspector: this.vaultInspector,
        knownAssets: this.knownAssets,
      };
    }
    const reader = this.getReader(factoryLower);
    // One pinned block for a gated factory's length, index and gate reads, so
    // a lagging replica cannot make them disagree (undefined = latest for an
    // ungated factory, which does no gate reads).
    const gateAtBlock = gate
      ? {...gate, blockTag: await gate.inspector.blockNumber()}
      : undefined;
    const length = await reader.allDeploymentsLength(gateAtBlock?.blockTag);
    const start = this.cursorByFactory.get(factoryLower) ?? 0;
    const rechecks = this.deferredRechecks.get(factoryLower);
    const recheckEntries = [...(rechecks?.values() ?? [])];
    if (length <= start && recheckEntries.length === 0) return;

    // Resolve the known-asset set only when there is work. An empty set
    // (the registry unreachable and no static list for the chain) is
    // fail-closed: skip the factory WITHOUT moving the cursor, so a real hook
    // is admitted once the set is populated rather than permanently
    // rejected. A transport error here propagates and leaves the cursor
    // untouched (retried next refresh).
    let activeGate: ActiveVaultGate | undefined;
    if (gateAtBlock) {
      const known = await gateAtBlock.knownAssets();
      if (known.size === 0) {
        this.logger.warn(
          `FactoryHookEnumerator: no known assets for factory ${factory.name} (${factoryLower}) on chain ${this.chainId}; admitting nothing this refresh`
        );
        this.metric?.putMetric(
          'FactoryZlcaHooks.enumerate.skipped',
          1,
          MetricLoggerUnit.Count,
          {
            chainId: this.chainId.toString(),
            status: 'failure',
            reason: 'no_known_assets',
          }
        );
        return;
      }
      const resolved = await Promise.all(
        gateAtBlock.families.map(family =>
          resolveVaultFamily(
            family,
            gateAtBlock.inspector,
            gateAtBlock.blockTag
          )
        )
      );
      const invalidFamily = gateAtBlock.families.find(
        (_family, index) => resolved[index] === undefined
      );
      if (invalidFamily !== undefined) {
        this.logger.warn(
          `FactoryHookEnumerator: invalid reference vault for factory ${factory.name} (${factoryLower}), family ${invalidFamily.name} on chain ${this.chainId}; admitting nothing this refresh`
        );
        this.metric?.putMetric(
          'FactoryZlcaHooks.enumerate.skipped',
          1,
          MetricLoggerUnit.Count,
          {
            chainId: this.chainId.toString(),
            status: 'failure',
            reason: 'reference_vault_invalid',
          }
        );
        return;
      }
      activeGate = {
        families: resolved.filter(
          (family): family is ResolvedErc4626VaultFamily => family !== undefined
        ),
        inspector: gateAtBlock.inspector,
        blockTag: gateAtBlock.blockTag,
        isKnownAsset: asset => known.has(asset),
      };
    }

    const end = Math.min(length, start + this.maxReadsPerRefresh);
    const deployed = await this.readDeployments(
      reader,
      start,
      end,
      gateAtBlock?.blockTag
    );
    // Every build and gate read — new deployments and pending re-checks —
    // finishes before anything is committed: a transport error leaves the
    // cursor and the re-check queue where they were and the range is retried
    // whole. A re-check passed the build check when it was first read.
    const buildRejections = await this.checkBuilds(
      factory,
      reader,
      deployed,
      gateAtBlock?.blockTag
    );
    const buildAdmitted = deployed.filter(
      (_hook, index) => buildRejections[index] === undefined
    );
    const decisions = await this.gateDeployments(activeGate, [
      ...buildAdmitted,
      ...recheckEntries.map(entry => entry.hook),
    ]);

    const admitted: string[] = [];
    const admit = (hook: string, decision: VaultGateDecision | undefined) => {
      const hookLower = hook.toLowerCase();
      admitted.push(hook);
      this.hooks.set(hookLower, factory.gasOverheadPerHop);
      this.flags.set(hookLower, {
        settleBeforeSwap: factory.settleBeforeSwap === true,
        sqrtPriceFromQuoter: factory.sqrtPriceFromQuoter === true,
        // A gated admit inherits the per-token balance slots of its vault:
        // the hook's vault() (share token) at shareSlot and its asset()
        // (xStock) at assetSlot — the dynamic equivalent of a static hook's
        // poolManagerBalanceSlots, so wrap-direction quotes can fund the
        // PoolManager instead of reverting.
        ...(decision?.admitted === true && {
          poolManagerBalanceSlots: {
            [decision.vault]: decision.shareSlot,
            [decision.asset]: decision.assetSlot,
          },
        }),
      });
    };
    const reject = (hook: string, reason: string, vault?: string) => {
      this.logger.warn(
        `FactoryHookEnumerator: not admitting hook ${hook} from factory ${factory.name} (${factoryLower}) on chain ${this.chainId}: ${reason}${vault ? ` (vault ${vault})` : ''}`
      );
      this.metric?.putMetric(
        'FactoryZlcaHooks.enumerate.rejected',
        1,
        MetricLoggerUnit.Count,
        {chainId: this.chainId.toString(), status: 'failure', reason}
      );
    };

    recheckEntries.forEach((entry, index) => {
      const decision = decisions[buildAdmitted.length + index];
      const hookLower = entry.hook.toLowerCase();
      if (decision === undefined || decision.admitted) {
        rechecks?.delete(hookLower);
        admit(entry.hook, decision);
        this.logger.info(
          `FactoryHookEnumerator: admitted hook ${entry.hook} from factory ${factory.name} (${factoryLower}) on chain ${this.chainId} on re-check`
        );
        this.metric?.putMetric(
          'FactoryZlcaHooks.enumerate.recheck',
          1,
          MetricLoggerUnit.Count,
          {chainId: this.chainId.toString(), status: 'success'}
        );
        return;
      }
      if (DEFERRABLE_REJECTIONS.has(decision.reason)) {
        entry.rechecksLeft -= 1;
        if (entry.rechecksLeft > 0) return;
      }
      rechecks?.delete(hookLower);
      reject(entry.hook, decision.reason, decision.vault);
    });
    deployed.forEach((hook, index) => {
      const buildRejection = buildRejections[index];
      if (buildRejection !== undefined) reject(hook, buildRejection);
    });
    buildAdmitted.forEach((hook, index) => {
      const decision = decisions[index];
      if (decision === undefined || decision.admitted) {
        admit(hook, decision);
        return;
      }
      if (
        !DEFERRABLE_REJECTIONS.has(decision.reason) ||
        this.maxDeferredRechecks === 0
      ) {
        reject(hook, decision.reason, decision.vault);
        return;
      }
      const queue = this.recheckQueue(factoryLower);
      if (queue.size >= this.maxReadsPerRefresh) {
        reject(hook, 'recheck_queue_full', decision.vault);
        return;
      }
      queue.set(hook.toLowerCase(), {
        hook,
        rechecksLeft: this.maxDeferredRechecks,
      });
      this.logger.warn(
        `FactoryHookEnumerator: deferring hook ${hook} from factory ${factory.name} (${factoryLower}) on chain ${this.chainId}: ${decision.reason} (vault ${decision.vault}); re-checking on up to ${this.maxDeferredRechecks} later refreshes`
      );
      this.metric?.putMetric(
        'FactoryZlcaHooks.enumerate.deferred',
        1,
        MetricLoggerUnit.Count,
        {
          chainId: this.chainId.toString(),
          status: 'failure',
          reason: decision.reason,
        }
      );
    });

    if (rechecks?.size === 0) this.deferredRechecks.delete(factoryLower);

    this.cursorByFactory.set(factoryLower, end);
    this.logger.info(
      `FactoryHookEnumerator: discovered ${admitted.length} new hook(s) from factory ${factory.name} (${factoryLower}) on chain ${this.chainId}: ${admitted.join(', ')}`
    );
    this.metric?.putMetric(
      'FactoryZlcaHooks.enumerate.newHooks',
      admitted.length,
      MetricLoggerUnit.Count,
      {chainId: this.chainId.toString(), status: 'success'}
    );
    if (end < length) {
      this.logger.info(
        `FactoryHookEnumerator: factory ${factory.name} (${factoryLower}) on chain ${this.chainId} has ${length - end} deployment(s) left to read; continuing on the next refresh`
      );
      this.metric?.putMetric(
        'FactoryZlcaHooks.enumerate.backlog',
        length - end,
        MetricLoggerUnit.Count,
        {chainId: this.chainId.toString(), status: 'success'}
      );
    }
  }

  private recheckQueue(factoryLower: string): Map<string, DeferredRecheck> {
    let queue = this.deferredRechecks.get(factoryLower);
    if (!queue) {
      queue = new Map();
      this.deferredRechecks.set(factoryLower, queue);
    }
    return queue;
  }

  /**
   * Per deployment, in order, why its build is not admitted (undefined = it
   * is). Reads `creationCodeHashOf` only for a factory with
   * `excludedCreationCodeHashes`; a revert there leaves the build unproven
   * and the deployment is rejected. A transport error propagates.
   */
  private async checkBuilds(
    factory: TrustedZlcaHookFactory,
    reader: AllowlistedFactoryReader,
    hooks: string[],
    blockTag: number | undefined
  ): Promise<Array<BuildRejection | undefined>> {
    const excluded = new Set(
      (factory.excludedCreationCodeHashes ?? []).map(hash => hash.toLowerCase())
    );
    if (excluded.size === 0) return hooks.map(() => undefined);
    const rejections: Array<BuildRejection | undefined> = [];
    for (let i = 0; i < hooks.length; i += INDEX_READ_CHUNK_SIZE) {
      rejections.push(
        ...(await Promise.all(
          hooks
            .slice(i, i + INDEX_READ_CHUNK_SIZE)
            .map(async (hook): Promise<BuildRejection | undefined> => {
              const hash = await reader.creationCodeHashOf(hook, blockTag);
              if (hash === undefined) return 'creation_code_unreadable';
              return excluded.has(hash.toLowerCase())
                ? 'excluded_creation_code'
                : undefined;
            })
        ))
      );
    }
    return rejections;
  }

  /**
   * One gate decision per hook, in order; without a gate (no
   * `vaultFamilies` on the factory) every entry is `undefined` and the hook
   * is admitted as-is. All reads are pinned to the gate's block.
   */
  private async gateDeployments(
    gate: ActiveVaultGate | undefined,
    hooks: string[]
  ): Promise<Array<VaultGateDecision | undefined>> {
    if (gate === undefined) return hooks.map(() => undefined);
    const decisions: VaultGateDecision[] = [];
    for (let i = 0; i < hooks.length; i += INDEX_READ_CHUNK_SIZE) {
      decisions.push(
        ...(await Promise.all(
          hooks
            .slice(i, i + INDEX_READ_CHUNK_SIZE)
            .map(hook =>
              checkVaultFamily(
                hook,
                gate.families,
                gate.inspector,
                gate.blockTag,
                gate.isKnownAsset
              )
            )
        ))
      );
    }
    return decisions;
  }

  private getReader(factoryLower: string): AllowlistedFactoryReader {
    let reader = this.readers.get(factoryLower);
    if (!reader) {
      reader = this.readerFactory(factoryLower);
      this.readers.set(factoryLower, reader);
    }
    return reader;
  }

  private async readDeployments(
    reader: AllowlistedFactoryReader,
    start: number,
    end: number,
    blockTag: number | undefined
  ): Promise<string[]> {
    const deployed: string[] = [];
    for (
      let chunkStart = start;
      chunkStart < end;
      chunkStart += INDEX_READ_CHUNK_SIZE
    ) {
      const chunkEnd = Math.min(chunkStart + INDEX_READ_CHUNK_SIZE, end);
      const indices = Array.from(
        {length: chunkEnd - chunkStart},
        (_, i) => chunkStart + i
      );
      const addresses = await Promise.all(
        indices.map(index => reader.allDeployments(index, blockTag))
      );
      deployed.push(...addresses);
    }
    return deployed;
  }
}
