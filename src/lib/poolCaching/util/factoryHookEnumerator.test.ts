import {describe, it, expect} from 'vitest';

import {
  AllowlistedFactoryReader,
  FactoryHookEnumerator,
  FactoryReaderFactory,
} from './factoryHookEnumerator';
import type {TrustedZlcaHookFactory} from './trustedZlcaHookFactories';
import {
  EIP1967_ADMIN_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  Erc4626VaultFamily,
  Erc4626VaultInspector,
} from './erc4626VaultGate';
import type {Logger} from '../sor-providers/util/log';
import {IMetric, MetricLoggerUnit} from '../sor-providers/util/metric';

class CollectingMetric implements IMetric {
  readonly points: Array<{key: string; tags?: Record<string, string>}> = [];
  setProperty(_key: string, _value: unknown): void {}
  putDimensions(_dimensions: Record<string, string>): void {}
  putGauge(
    _key: string,
    _value: number,
    _tags?: Record<string, string>
  ): void {}
  putMetric(
    key: string,
    _value: number,
    _unit?: MetricLoggerUnit,
    tags?: Record<string, string>
  ): void {
    this.points.push({key, tags});
  }
}

class CollectingLogger implements Logger {
  readonly lines: Array<{level: string; message: string}> = [];
  info = (message: string) => {
    this.lines.push({level: 'info', message});
  };
  warn = (message: string) => {
    this.lines.push({level: 'warn', message});
  };
  error = (message: string) => {
    this.lines.push({level: 'error', message});
  };
  debug = (message: string) => {
    this.lines.push({level: 'debug', message});
  };
  fatal = (message: string) => {
    this.lines.push({level: 'fatal', message});
  };
}

// `deployments` is the live backing array: tests push to it to simulate a
// new on-chain deploy.
class FakeAllowlistedFactory implements AllowlistedFactoryReader {
  lengthCalls = 0;
  readonly indexReads: number[] = [];
  failLength = false;
  // Resolved before allDeploymentsLength answers, so a test can hold a read
  // open.
  lengthGate: Promise<void> = Promise.resolve();

  constructor(readonly deployments: string[] = []) {}

  async allDeploymentsLength(): Promise<number> {
    this.lengthCalls += 1;
    await this.lengthGate;
    if (this.failLength) throw new Error('rpc failure');
    return this.deployments.length;
  }

  async allDeployments(index: number): Promise<string> {
    this.indexReads.push(index);
    const deployed = this.deployments[index];
    if (deployed === undefined) throw new Error(`no deployment ${index}`);
    return deployed;
  }

  // Keyed by lowercased deployment; a missing entry reverts (undefined).
  readonly creationCodeHashByHook: Record<string, string> = {};
  readonly creationCodeHashReads: string[] = [];
  failCreationCodeHash = false;

  async creationCodeHashOf(deployed: string): Promise<string | undefined> {
    this.creationCodeHashReads.push(deployed);
    if (this.failCreationCodeHash) throw new Error('rpc failure');
    return this.creationCodeHashByHook[deployed.toLowerCase()];
  }
}

const FACTORY_A = '0x00000000000000000000000000000000000000f1';
const FACTORY_B = '0x00000000000000000000000000000000000000f2';

const factoryEntry = (
  factoryAddress: string,
  gasOverheadPerHop: bigint
): TrustedZlcaHookFactory => ({
  factoryAddress,
  name: `factory-${factoryAddress.slice(-2)}`,
  gasOverheadPerHop,
});

function readersFor(
  fakes: Record<string, FakeAllowlistedFactory>
): FactoryReaderFactory {
  return factoryAddress => {
    const fake = fakes[factoryAddress];
    if (fake === undefined) throw new Error(`no fake for ${factoryAddress}`);
    return fake;
  };
}

const hookAddress = (n: number) =>
  `0x${n.toString(16).padStart(40, '0')}`.toLowerCase();

describe('FactoryHookEnumerator', () => {
  it('reads all deployments on first call and inherits per-factory overhead', async () => {
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryEntry(FACTORY_A, 500_000n), factoryEntry(FACTORY_B, 3_000_000n)],
      readersFor({
        [FACTORY_A]: new FakeAllowlistedFactory([
          '0x00000000000000000000000000000000000000A1',
          '0x00000000000000000000000000000000000000a2',
        ]),
        [FACTORY_B]: new FakeAllowlistedFactory([
          '0x00000000000000000000000000000000000000b1',
        ]),
      }),
      new CollectingLogger()
    );

    const hooks = await enumerator.enumerate();
    // Addresses lowercased.
    expect(hooks.get('0x00000000000000000000000000000000000000a1')).toBe(
      500_000n
    );
    expect(hooks.get('0x00000000000000000000000000000000000000a2')).toBe(
      500_000n
    );
    expect(hooks.get('0x00000000000000000000000000000000000000b1')).toBe(
      3_000_000n
    );
    expect(hooks.size).toBe(3);
  });

  it('pages only new indices on subsequent calls (in-memory cursor)', async () => {
    const factory = new FakeAllowlistedFactory([
      '0x00000000000000000000000000000000000000a1',
    ]);
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryEntry(FACTORY_A, 500_000n)],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger()
    );

    await enumerator.enumerate();
    expect(factory.indexReads).toEqual([0]);

    // No new deployments: no index reads at all.
    const second = await enumerator.enumerate();
    expect(factory.indexReads).toEqual([0]);
    expect(second.size).toBe(1);

    // A new on-chain deployment: only the new index is read.
    factory.deployments.push('0x00000000000000000000000000000000000000a2');
    const third = await enumerator.enumerate();
    expect(factory.indexReads).toEqual([0, 1]);
    expect(third.size).toBe(2);
  });

  it('keeps prior state and retries when a factory read fails', async () => {
    const factoryA = new FakeAllowlistedFactory([
      '0x00000000000000000000000000000000000000a1',
    ]);
    factoryA.failLength = true;
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryEntry(FACTORY_A, 500_000n), factoryEntry(FACTORY_B, 3_000_000n)],
      readersFor({
        [FACTORY_A]: factoryA,
        [FACTORY_B]: new FakeAllowlistedFactory([
          '0x00000000000000000000000000000000000000b1',
        ]),
      }),
      new CollectingLogger()
    );

    // Factory A fails; factory B still enumerates.
    const first = await enumerator.enumerate();
    expect(first.has('0x00000000000000000000000000000000000000a1')).toBe(false);
    expect(first.has('0x00000000000000000000000000000000000000b1')).toBe(true);

    // Error was not cached: factory A recovers on the next call.
    factoryA.failLength = false;
    const second = await enumerator.enumerate();
    expect(second.has('0x00000000000000000000000000000000000000a1')).toBe(true);
    expect(second.size).toBe(2);
  });

  it('pages a long backlog across calls instead of capping it', async () => {
    const factory = new FakeAllowlistedFactory(
      Array.from({length: 7}, (_, i) => hookAddress(0x1000 + i))
    );
    const logger = new CollectingLogger();
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryEntry(FACTORY_A, 500_000n)],
      readersFor({[FACTORY_A]: factory}),
      logger,
      {maxReadsPerRefresh: 3}
    );

    expect((await enumerator.enumerate()).size).toBe(3);
    expect((await enumerator.enumerate()).size).toBe(6);
    const hooks = await enumerator.enumerate();
    expect(hooks.size).toBe(7);
    expect(hooks.has(hookAddress(0x1006))).toBe(true);
    expect(factory.indexReads).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // The backlog is reported while it lasts and never as an error.
    expect(
      logger.lines.filter(line => line.message.includes('left to read'))
    ).toHaveLength(2);
    expect(logger.lines.some(line => line.level === 'error')).toBe(false);

    // Deployments after the backlog is cleared are still picked up.
    factory.deployments.push(hookAddress(0x2000));
    expect((await enumerator.enumerate()).has(hookAddress(0x2000))).toBe(true);
  });
});

describe('FactoryHookEnumerator guards', () => {
  it('overlapping enumerate calls return a snapshot instead of interleaving', async () => {
    const factory = new FakeAllowlistedFactory();
    let release: () => void = () => {};
    factory.lengthGate = new Promise(resolve => {
      release = resolve;
    });
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryEntry(FACTORY_A, 500_000n)],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger()
    );

    const first = enumerator.enumerate();
    const second = enumerator.enumerate(); // guarded — returns snapshot
    release();
    await Promise.all([first, second]);
    expect(factory.lengthCalls).toBe(1);
  });
});

const FAMILY_OWNER = '0x259914741A047d5272089b62E80Def02deA9E27B';
const FAMILY_PAUSER = '0x2288195350F428B51e2F5200934c1aeBEe76DaA0';
const KNOWN_ASSET = hookAddress(0xa5);

const FAMILY: Erc4626VaultFamily = {
  name: 'family',
  proxyRuntimeCodehash: `0x${'11'.repeat(32)}`,
  implementations: ['0x00000000000000000000000000000000000000d1'],
  proxyAdmin: '0x00000000000000000000000000000000000000d2',
  referenceVault: '0x021b40617982074748c81a19d22046cc2548c3be',
  assetSlot: 263n,
  shareSlot: 101n,
};

const slotWord = (address: string) => `0x${'0'.repeat(24)}${address.slice(2)}`;

const PINNED_BLOCK = 999;

// Hooks map to vaults; a vault listed in `familyVaults` matches FAMILY on
// code/impl/admin/owner/pauser, any other vault has foreign code. A family
// vault's asset() is `assetByVault[vault]` (KNOWN_ASSET by default).
class FakeVaultInspector implements Erc4626VaultInspector {
  failTransport = false;
  referenceCodehashValid = true;
  owner = FAMILY_OWNER;
  pauser = FAMILY_PAUSER;
  readonly ownerByVault: Record<string, string> = {};
  readonly pauserByVault: Record<string, string> = {};
  vaultReads = 0;
  readonly blockTags: number[] = [];

  constructor(
    private readonly vaultByHook: Record<string, string>,
    readonly familyVaults: Set<string>,
    readonly assetByVault: Record<string, string> = {}
  ) {}

  async blockNumber(): Promise<number> {
    return PINNED_BLOCK;
  }

  async vaultOf(hook: string, blockTag: number): Promise<string | undefined> {
    this.vaultReads += 1;
    this.blockTags.push(blockTag);
    if (this.failTransport) throw new Error('rpc down');
    return this.vaultByHook[hook];
  }

  async ownerOf(vault: string, blockTag: number): Promise<string | undefined> {
    this.blockTags.push(blockTag);
    return this.familyVaults.has(vault) || vault === FAMILY.referenceVault
      ? (this.ownerByVault[vault] ?? this.owner)
      : hookAddress(0xdead);
  }

  async pauserOf(vault: string, blockTag: number): Promise<string | undefined> {
    this.blockTags.push(blockTag);
    return this.familyVaults.has(vault) || vault === FAMILY.referenceVault
      ? (this.pauserByVault[vault] ?? this.pauser)
      : hookAddress(0xbeef);
  }

  async assetOf(vault: string, blockTag: number): Promise<string | undefined> {
    this.blockTags.push(blockTag);
    return this.assetByVault[vault] ?? KNOWN_ASSET;
  }

  async runtimeCodehash(address: string, blockTag: number): Promise<string> {
    this.blockTags.push(blockTag);
    return this.familyVaults.has(address) ||
      (address === FAMILY.referenceVault && this.referenceCodehashValid)
      ? FAMILY.proxyRuntimeCodehash
      : `0x${'22'.repeat(32)}`;
  }

  async storageAt(
    _address: string,
    slot: string,
    blockTag: number
  ): Promise<string> {
    this.blockTags.push(blockTag);
    if (slot === EIP1967_IMPLEMENTATION_SLOT) {
      return slotWord(FAMILY.implementations[0] ?? '');
    }
    if (slot === EIP1967_ADMIN_SLOT) return slotWord(FAMILY.proxyAdmin);
    return slotWord('0x0000000000000000000000000000000000000000');
  }
}

describe('FactoryHookEnumerator vault gate', () => {
  const gatedFactory: TrustedZlcaHookFactory = {
    ...factoryEntry(FACTORY_A, 250_000n),
    settleBeforeSwap: true,
    sqrtPriceFromQuoter: true,
    vaultFamilies: [FAMILY],
  };
  const GOOD_HOOK = hookAddress(0xa1);
  const BAD_HOOK = hookAddress(0xa2);
  const GOOD_VAULT = hookAddress(0xb1);
  const BAD_VAULT = hookAddress(0xb2);
  const knownAssets = async () => new Set([KNOWN_ASSET]);

  it('admits a vault whose roles match the reference after rotation', async () => {
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.owner = '0x00000000000000000000000000000000000000c1';
    inspector.pauser = '0x00000000000000000000000000000000000000c2';
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: new FakeAllowlistedFactory([GOOD_HOOK])}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets}
    );
    expect((await enumerator.enumerate()).has(GOOD_HOOK)).toBe(true);
  });

  it('defers a staggered owner rotation and admits it when roles match', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.ownerByVault[GOOD_VAULT] = hookAddress(0xdead);
    const metric = new CollectingMetric();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets, metric}
    );
    expect((await enumerator.enumerate()).has(GOOD_HOOK)).toBe(false);
    expect(metric.points).toContainEqual({
      key: 'FactoryZlcaHooks.enumerate.deferred',
      tags: {chainId: '1', status: 'failure', reason: 'vault_owner'},
    });
    inspector.ownerByVault[GOOD_VAULT] = FAMILY_OWNER;
    expect((await enumerator.enumerate()).has(GOOD_HOOK)).toBe(true);
    expect(factory.indexReads).toEqual([0]);
  });

  it('rejects a persistent role mismatch after the deferred budget', async () => {
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.pauserByVault[GOOD_VAULT] = hookAddress(0xbeef);
    const logger = new CollectingLogger();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: new FakeAllowlistedFactory([GOOD_HOOK])}),
      logger,
      {vaultInspector: inspector, knownAssets, maxDeferredRechecks: 2}
    );
    await enumerator.enumerate();
    await enumerator.enumerate();
    expect(
      logger.lines.some(line => line.message.includes('not admitting'))
    ).toBe(false);
    await enumerator.enumerate();
    expect(
      logger.lines.some(
        line =>
          line.message.includes('not admitting') &&
          line.message.includes('vault_pauser')
      )
    ).toBe(true);
  });

  it('skips an invalid reference without advancing the cursor, then retries', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.referenceCodehashValid = false;
    const metric = new CollectingMetric();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets, metric}
    );
    expect((await enumerator.enumerate()).size).toBe(0);
    expect(factory.indexReads).toEqual([]);
    expect(metric.points).toContainEqual({
      key: 'FactoryZlcaHooks.enumerate.skipped',
      tags: {
        chainId: '1',
        status: 'failure',
        reason: 'reference_vault_invalid',
      },
    });
    inspector.referenceCodehashValid = true;
    expect((await enumerator.enumerate()).has(GOOD_HOOK)).toBe(true);
    expect(factory.indexReads).toEqual([0]);
  });

  it('keeps a pending re-check and its budget while the reference is invalid', async () => {
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.ownerByVault[GOOD_VAULT] = hookAddress(0xdead);
    const logger = new CollectingLogger();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: new FakeAllowlistedFactory([GOOD_HOOK])}),
      logger,
      {vaultInspector: inspector, knownAssets, maxDeferredRechecks: 2}
    );
    const finallyRejected = () =>
      logger.lines.some(
        line =>
          line.message.includes('not admitting') &&
          line.message.includes('vault_owner')
      );

    await enumerator.enumerate();
    inspector.referenceCodehashValid = false;
    await enumerator.enumerate();
    await enumerator.enumerate();
    inspector.referenceCodehashValid = true;

    // Both skipped refreshes left the budget of 2 untouched: one re-check
    // keeps the hook pending, the second spends the budget.
    await enumerator.enumerate();
    expect(finallyRejected()).toBe(false);
    await enumerator.enumerate();
    expect(finallyRejected()).toBe(true);
  });

  it('admits only hooks whose vault matches a family and moves past the rest', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK, BAD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT, [BAD_HOOK]: BAD_VAULT},
      new Set([GOOD_VAULT])
    );
    const logger = new CollectingLogger();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      logger,
      {vaultInspector: inspector, knownAssets}
    );

    const hooks = await enumerator.enumerate();
    expect([...hooks.keys()]).toEqual([GOOD_HOOK]);
    expect(
      logger.lines.some(
        line => line.level === 'warn' && line.message.includes(BAD_HOOK)
      )
    ).toBe(true);

    // The rejected hook is not re-checked on the next refresh.
    await enumerator.enumerate();
    expect(inspector.vaultReads).toBe(2);
    expect(factory.indexReads).toEqual([0, 1]);
  });

  it('pins every gate read to one block', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets}
    );

    await enumerator.enumerate();
    expect(inspector.blockTags.length).toBeGreaterThan(0);
    expect(inspector.blockTags.every(tag => tag === PINNED_BLOCK)).toBe(true);
  });

  describe('a family vault wrapping an unknown asset', () => {
    const OTHER_HOOK = hookAddress(0xa3);
    const OTHER_VAULT = hookAddress(0xb3);
    const LATER_ASSET = hookAddress(0xffff);

    function setup(options: {maxDeferredRechecks?: number} = {}) {
      const factory = new FakeAllowlistedFactory([GOOD_HOOK, OTHER_HOOK]);
      const inspector = new FakeVaultInspector(
        {[GOOD_HOOK]: GOOD_VAULT, [OTHER_HOOK]: OTHER_VAULT},
        new Set([GOOD_VAULT, OTHER_VAULT]),
        {[OTHER_VAULT]: LATER_ASSET}
      );
      const logger = new CollectingLogger();
      const assets = new Set([KNOWN_ASSET]);
      const enumerator = new FactoryHookEnumerator(
        1,
        [gatedFactory],
        readersFor({[FACTORY_A]: factory}),
        logger,
        {
          vaultInspector: inspector,
          knownAssets: async () => assets,
          ...options,
        }
      );
      return {factory, inspector, logger, assets, enumerator};
    }
    const deferrals = (logger: CollectingLogger) =>
      logger.lines.filter(
        line => line.level === 'warn' && line.message.includes('deferring')
      );
    const finalRejects = (logger: CollectingLogger) =>
      logger.lines.filter(
        line => line.level === 'warn' && line.message.includes('not admitting')
      );

    it('is deferred, not rejected, and the cursor moves past it', async () => {
      const {factory, inspector, logger, enumerator} = setup();

      const hooks = await enumerator.enumerate();
      expect([...hooks.keys()]).toEqual([GOOD_HOOK]);
      expect(deferrals(logger)).toHaveLength(1);
      expect(deferrals(logger)[0]?.message).toContain(OTHER_HOOK);
      expect(finalRejects(logger)).toHaveLength(0);
      expect(factory.indexReads).toEqual([0, 1]);

      // The next refresh re-checks the deferred hook only: no index read,
      // one more vault read.
      await enumerator.enumerate();
      expect(factory.indexReads).toEqual([0, 1]);
      expect(inspector.vaultReads).toBe(3);
    });

    it('is admitted once its asset is known, with the vault slots', async () => {
      const {assets, enumerator} = setup();
      await enumerator.enumerate();

      assets.add(LATER_ASSET);
      const hooks = await enumerator.enumerate();
      expect([...hooks.keys()].sort()).toEqual([GOOD_HOOK, OTHER_HOOK].sort());
      expect(
        enumerator.flagsByHook().get(OTHER_HOOK)?.poolManagerBalanceSlots
      ).toEqual({[OTHER_VAULT]: 101n, [LATER_ASSET]: 263n});
    });

    it('does not hold up deployments behind it', async () => {
      const {factory, inspector, enumerator} = setup();
      await enumerator.enumerate();

      const LATER_HOOK = hookAddress(0xa4);
      const LATER_VAULT = hookAddress(0xb4);
      factory.deployments.push(LATER_HOOK);
      inspector.familyVaults.add(LATER_VAULT);
      Object.assign(inspector, {
        vaultByHook: {
          [GOOD_HOOK]: GOOD_VAULT,
          [OTHER_HOOK]: OTHER_VAULT,
          [LATER_HOOK]: LATER_VAULT,
        },
      });

      const hooks = await enumerator.enumerate();
      expect(hooks.has(LATER_HOOK)).toBe(true);
      expect(hooks.has(OTHER_HOOK)).toBe(false);
      expect(factory.indexReads).toEqual([0, 1, 2]);
    });

    it('is rejected for good after the re-check budget', async () => {
      const {inspector, logger, enumerator} = setup({
        maxDeferredRechecks: 2,
      });
      await enumerator.enumerate(); // deferred
      await enumerator.enumerate(); // re-check 1
      expect(finalRejects(logger)).toHaveLength(0);
      await enumerator.enumerate(); // re-check 2: final
      expect(finalRejects(logger)).toHaveLength(1);
      expect(finalRejects(logger)[0]?.message).toContain('vault_asset');

      const vaultReads = inspector.vaultReads;
      await enumerator.enumerate();
      expect(inspector.vaultReads).toBe(vaultReads);
    });

    it('is rejected for good when a re-check fails for another reason', async () => {
      const {inspector, logger, enumerator} = setup();
      await enumerator.enumerate();

      inspector.familyVaults.delete(OTHER_VAULT);
      await enumerator.enumerate();
      expect(finalRejects(logger)).toHaveLength(1);
      expect(finalRejects(logger)[0]?.message).toContain('vault_codehash');

      const vaultReads = inspector.vaultReads;
      await enumerator.enumerate();
      expect(inspector.vaultReads).toBe(vaultReads);
    });

    it('keeps its re-check budget through a transport error', async () => {
      const {inspector, assets, enumerator} = setup({maxDeferredRechecks: 1});
      await enumerator.enumerate();

      inspector.failTransport = true;
      await enumerator.enumerate();
      inspector.failTransport = false;

      assets.add(LATER_ASSET);
      expect((await enumerator.enumerate()).has(OTHER_HOOK)).toBe(true);
    });

    it('is rejected at once when the re-check queue is full', async () => {
      const {logger, enumerator} = setup({maxDeferredRechecks: 0});
      await enumerator.enumerate();
      expect(deferrals(logger)).toHaveLength(0);
      expect(finalRejects(logger)).toHaveLength(1);
    });

    it('is rejected with recheck_queue_full past maxReadsPerRefresh pending', async () => {
      const THIRD_HOOK = hookAddress(0xa5);
      const THIRD_VAULT = hookAddress(0xb5);
      const factory = new FakeAllowlistedFactory([OTHER_HOOK, THIRD_HOOK]);
      const inspector = new FakeVaultInspector(
        {[OTHER_HOOK]: OTHER_VAULT, [THIRD_HOOK]: THIRD_VAULT},
        new Set([OTHER_VAULT, THIRD_VAULT]),
        {[OTHER_VAULT]: LATER_ASSET, [THIRD_VAULT]: LATER_ASSET}
      );
      const logger = new CollectingLogger();
      const enumerator = new FactoryHookEnumerator(
        1,
        [gatedFactory],
        readersFor({[FACTORY_A]: factory}),
        logger,
        {vaultInspector: inspector, knownAssets, maxReadsPerRefresh: 1}
      );

      await enumerator.enumerate(); // page 1: deferred
      await enumerator.enumerate(); // page 2: queue full
      expect(deferrals(logger)).toHaveLength(1);
      expect(finalRejects(logger)).toHaveLength(1);
      expect(finalRejects(logger)[0]?.message).toContain('recheck_queue_full');
    });

    it('frees an admitted re-check slot before deferring a new deployment', async () => {
      const factory = new FakeAllowlistedFactory([OTHER_HOOK]);
      const inspector = new FakeVaultInspector(
        {[OTHER_HOOK]: OTHER_VAULT, [GOOD_HOOK]: GOOD_VAULT},
        new Set([OTHER_VAULT, GOOD_VAULT]),
        {[OTHER_VAULT]: LATER_ASSET, [GOOD_VAULT]: LATER_ASSET}
      );
      const assets = new Set([KNOWN_ASSET]);
      const logger = new CollectingLogger();
      const enumerator = new FactoryHookEnumerator(
        1,
        [gatedFactory],
        readersFor({[FACTORY_A]: factory}),
        logger,
        {
          vaultInspector: inspector,
          knownAssets: async () => assets,
          maxReadsPerRefresh: 1,
        }
      );
      await enumerator.enumerate();
      inspector.assetByVault[OTHER_VAULT] = KNOWN_ASSET;
      factory.deployments.push(GOOD_HOOK);
      const hooks = await enumerator.enumerate();
      expect(hooks.has(OTHER_HOOK)).toBe(true);
      expect(hooks.has(GOOD_HOOK)).toBe(false);
      expect(deferrals(logger)).toHaveLength(2);
      expect(finalRejects(logger)).toHaveLength(0);
      assets.add(LATER_ASSET);
      expect((await enumerator.enumerate()).has(GOOD_HOOK)).toBe(true);
    });
  });

  it('an admitted hook inherits the vault balance slots', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets}
    );

    await enumerator.enumerate();
    const flags = enumerator.flagsByHook().get(GOOD_HOOK);
    expect(flags).toEqual({
      settleBeforeSwap: true,
      sqrtPriceFromQuoter: true,
      // asset() → assetSlot (263), vault() share token → shareSlot (101).
      poolManagerBalanceSlots: {
        [GOOD_VAULT]: 101n,
        [KNOWN_ASSET]: 263n,
      },
    });
  });

  it('retries the whole range when a gate read fails', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    inspector.failTransport = true;
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets}
    );

    expect((await enumerator.enumerate()).size).toBe(0);
    inspector.failTransport = false;
    expect([...(await enumerator.enumerate()).keys()]).toEqual([GOOD_HOOK]);
  });

  it('admits nothing from a gated factory without an inspector', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {knownAssets}
    );

    expect((await enumerator.enumerate()).size).toBe(0);
    expect(factory.lengthCalls).toBe(0);
  });

  it('admits nothing from a gated factory without a known-asset resolver', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector}
    );

    expect((await enumerator.enumerate()).size).toBe(0);
    expect(factory.lengthCalls).toBe(0);
  });

  it('skips without moving the cursor while the registry is empty, then admits once populated', async () => {
    const factory = new FakeAllowlistedFactory([GOOD_HOOK]);
    const inspector = new FakeVaultInspector(
      {[GOOD_HOOK]: GOOD_VAULT},
      new Set([GOOD_VAULT])
    );
    let assets = new Set<string>();
    const enumerator = new FactoryHookEnumerator(
      1,
      [gatedFactory],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets: async () => assets}
    );

    // Empty registry: nothing admitted, no gate reads, cursor stays at 0.
    expect((await enumerator.enumerate()).size).toBe(0);
    expect(inspector.vaultReads).toBe(0);

    // Once the registry populates, the same deployment is admitted.
    assets = new Set([KNOWN_ASSET]);
    expect([...(await enumerator.enumerate()).keys()]).toEqual([GOOD_HOOK]);
  });
});

describe('FactoryHookEnumerator build exclusion', () => {
  const ALLOWED_BUILD = `0x${'23'.repeat(32)}`;
  const EXCLUDED_BUILD = `0x${'6d'.repeat(32)}`;
  const GOOD_HOOK = hookAddress(0xc1);
  const EXCLUDED_HOOK = hookAddress(0xc2);
  const LATER_HOOK = hookAddress(0xc3);
  const excludingFactory: TrustedZlcaHookFactory = {
    ...factoryEntry(FACTORY_A, 250_000n),
    excludedCreationCodeHashes: [EXCLUDED_BUILD],
  };

  function setup(factoryConfig: TrustedZlcaHookFactory = excludingFactory) {
    const factory = new FakeAllowlistedFactory([
      GOOD_HOOK,
      EXCLUDED_HOOK,
      LATER_HOOK,
    ]);
    factory.creationCodeHashByHook[GOOD_HOOK] = ALLOWED_BUILD;
    // The chain answers bytes32 in lowercase; casing must not matter.
    factory.creationCodeHashByHook[EXCLUDED_HOOK] =
      EXCLUDED_BUILD.toUpperCase().replace('0X', '0x');
    factory.creationCodeHashByHook[LATER_HOOK] = ALLOWED_BUILD;
    const logger = new CollectingLogger();
    const metric = new CollectingMetric();
    const enumerator = new FactoryHookEnumerator(
      1,
      [factoryConfig],
      readersFor({[FACTORY_A]: factory}),
      logger,
      {metric}
    );
    return {factory, logger, metric, enumerator};
  }
  const rejectedReasons = (metric: CollectingMetric) =>
    metric.points
      .filter(point => point.key === 'FactoryZlcaHooks.enumerate.rejected')
      .map(point => point.tags?.reason);

  it('rejects a deployment of an excluded build and admits the rest', async () => {
    const {factory, logger, metric, enumerator} = setup();

    const hooks = await enumerator.enumerate();

    expect([...hooks.keys()].sort()).toEqual([GOOD_HOOK, LATER_HOOK].sort());
    expect(enumerator.flagsByHook().has(EXCLUDED_HOOK)).toBe(false);
    expect(rejectedReasons(metric)).toEqual(['excluded_creation_code']);
    expect(
      logger.lines.some(
        line =>
          line.level === 'warn' &&
          line.message.includes(EXCLUDED_HOOK) &&
          line.message.includes('excluded_creation_code')
      )
    ).toBe(true);
    expect(factory.creationCodeHashReads).toHaveLength(3);
  });

  it('moves past an excluded deployment for good', async () => {
    const {factory, metric, enumerator} = setup();
    await enumerator.enumerate();

    const hooks = await enumerator.enumerate();

    expect(hooks.has(EXCLUDED_HOOK)).toBe(false);
    expect(factory.indexReads).toEqual([0, 1, 2]);
    expect(factory.creationCodeHashReads).toHaveLength(3);
    expect(rejectedReasons(metric)).toEqual(['excluded_creation_code']);
  });

  it('rejects a deployment whose build the factory does not answer', async () => {
    const {factory, metric, enumerator} = setup();
    delete factory.creationCodeHashByHook[LATER_HOOK];

    const hooks = await enumerator.enumerate();

    expect([...hooks.keys()]).toEqual([GOOD_HOOK]);
    expect(rejectedReasons(metric).sort()).toEqual(
      ['creation_code_unreadable', 'excluded_creation_code'].sort()
    );
  });

  it('admits nothing and retries the range when a build read fails', async () => {
    const {factory, metric, enumerator} = setup();
    factory.failCreationCodeHash = true;

    expect((await enumerator.enumerate()).size).toBe(0);
    expect(
      metric.points.find(
        point => point.key === 'FactoryZlcaHooks.enumerate.error'
      )?.tags
    ).toMatchObject({status: 'failure', reason: 'rpc_error'});
    expect(rejectedReasons(metric)).toEqual([]);

    factory.failCreationCodeHash = false;
    const hooks = await enumerator.enumerate();
    expect([...hooks.keys()].sort()).toEqual([GOOD_HOOK, LATER_HOOK].sort());
    expect(factory.indexReads).toEqual([0, 1, 2, 0, 1, 2]);
  });

  it('reads no build for a factory without exclusions', async () => {
    const {factory, enumerator} = setup(factoryEntry(FACTORY_A, 250_000n));

    expect((await enumerator.enumerate()).size).toBe(3);
    expect(factory.creationCodeHashReads).toEqual([]);
  });

  it('keeps an excluded build out of the vault gate and gates the rest in order', async () => {
    const GOOD_VAULT = hookAddress(0xd1);
    const EXCLUDED_VAULT = hookAddress(0xd2);
    const LATER_VAULT = hookAddress(0xd3);
    const LATER_ASSET = hookAddress(0xfff1);
    const inspector = new FakeVaultInspector(
      {
        [GOOD_HOOK]: GOOD_VAULT,
        [EXCLUDED_HOOK]: EXCLUDED_VAULT,
        [LATER_HOOK]: LATER_VAULT,
      },
      new Set([GOOD_VAULT, EXCLUDED_VAULT, LATER_VAULT]),
      {[LATER_VAULT]: LATER_ASSET}
    );
    const factory = new FakeAllowlistedFactory([
      GOOD_HOOK,
      EXCLUDED_HOOK,
      LATER_HOOK,
    ]);
    factory.creationCodeHashByHook[GOOD_HOOK] = ALLOWED_BUILD;
    factory.creationCodeHashByHook[EXCLUDED_HOOK] = EXCLUDED_BUILD;
    factory.creationCodeHashByHook[LATER_HOOK] = ALLOWED_BUILD;
    const assets = new Set([KNOWN_ASSET]);
    const metric = new CollectingMetric();
    const enumerator = new FactoryHookEnumerator(
      1,
      [{...excludingFactory, vaultFamilies: [FAMILY]}],
      readersFor({[FACTORY_A]: factory}),
      new CollectingLogger(),
      {vaultInspector: inspector, knownAssets: async () => assets, metric}
    );

    const first = await enumerator.enumerate();
    expect([...first.keys()]).toEqual([GOOD_HOOK]);
    expect(
      enumerator.flagsByHook().get(GOOD_HOOK)?.poolManagerBalanceSlots
    ).toEqual({[GOOD_VAULT]: 101n, [KNOWN_ASSET]: 263n});
    // GOOD and LATER only: the excluded deployment never reaches the gate.
    expect(inspector.vaultReads).toBe(2);
    expect(rejectedReasons(metric)).toEqual(['excluded_creation_code']);

    // LATER was deferred on its unknown asset; its re-check admits it.
    assets.add(LATER_ASSET);
    const second = await enumerator.enumerate();
    expect([...second.keys()].sort()).toEqual([GOOD_HOOK, LATER_HOOK].sort());
    expect(second.has(EXCLUDED_HOOK)).toBe(false);
  });
});
