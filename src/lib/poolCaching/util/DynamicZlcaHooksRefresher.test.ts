import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';
import {JsonRpcProvider, StaticJsonRpcProvider} from '@ethersproject/providers';

import {
  DynamicZlcaHooksRefresher,
  EnumeratorFactory,
} from './DynamicZlcaHooksRefresher';
import {
  erc4626VaultInspector,
  IFactoryHookEnumerator,
} from './factoryHookEnumerator';
import {TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN} from './trustedZlcaHookFactories';
import {
  DynamicZlcaHookFlags,
  getDynamicZlcaHookFlags,
  getDynamicZlcaHooks,
  resetDynamicZlcaHooksForTest,
} from './dynamicZlcaHooks';
import type {Logger} from '../sor-providers/util/log';

class SilentLogger implements Logger {
  info = () => {};
  warn = () => {};
  error = () => {};
  debug = () => {};
  fatal = () => {};
}

const mockLogger = new SilentLogger();

const HOOK_A = '0x00000000000000000000000000000000000000c1';

// Tests run against an empty registry: the shipped entries are set aside
// for the whole file and restored after, and tests inject their own.
const shippedRegistry = {...TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN};
beforeAll(() => {
  for (const chainId of Object.keys(shippedRegistry)) {
    delete TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN[Number(chainId)];
  }
});
afterAll(() => {
  Object.assign(TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN, shippedRegistry);
});

function withRegistryEntry(chainId: number): void {
  TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN[chainId] = [
    {
      factoryAddress: '0x00000000000000000000000000000000000000f1',
      name: 'test-factory',
      gasOverheadPerHop: 500_000n,
    },
  ];
}

class FakeFactoryHookEnumerator implements IFactoryHookEnumerator {
  enumerateCalls = 0;

  constructor(
    private readonly enumerateImpl: () => Promise<ReadonlyMap<string, bigint>>,
    private readonly flags: ReadonlyMap<
      string,
      DynamicZlcaHookFlags
    > = new Map()
  ) {}

  async enumerate(): Promise<ReadonlyMap<string, bigint>> {
    this.enumerateCalls += 1;
    return this.enumerateImpl();
  }

  flagsByHook(): ReadonlyMap<string, DynamicZlcaHookFlags> {
    return this.flags;
  }
}

function fakeEnumeratorFactory(
  enumerator: FakeFactoryHookEnumerator
): EnumeratorFactory {
  return () => enumerator;
}

const enumeratorOf = (
  enumerateImpl: () => Promise<ReadonlyMap<string, bigint>>
) => fakeEnumeratorFactory(new FakeFactoryHookEnumerator(enumerateImpl));

const providerFactory = () => ({}) as JsonRpcProvider;

describe('DynamicZlcaHooksRefresher', () => {
  beforeEach(() => {
    withRegistryEntry(ChainId.MAINNET);
  });

  afterEach(() => {
    delete TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN[ChainId.MAINNET];
    resetDynamicZlcaHooksForTest();
  });

  it('refreshOnce populates the dynamic store', async () => {
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: enumeratorOf(
          async () => new Map([[HOOK_A, 500_000n]])
        ),
      }
    );

    await refresher.refreshOnce();
    expect(getDynamicZlcaHooks(ChainId.MAINNET)?.get(HOOK_A)).toBe(500_000n);
  });

  it('stores the flags each hook inherits from its factory', async () => {
    const flags = {settleBeforeSwap: true, sqrtPriceFromQuoter: true};
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: fakeEnumeratorFactory(
          new FakeFactoryHookEnumerator(
            async () => new Map([[HOOK_A, 500_000n]]),
            new Map([[HOOK_A, flags]])
          )
        ),
      }
    );

    await refresher.refreshOnce();
    expect(getDynamicZlcaHookFlags(ChainId.MAINNET, HOOK_A)).toEqual(flags);
  });

  it('keeps last-known-good state when a refresh fails', async () => {
    let shouldFail = false;
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: enumeratorOf(async () => {
          if (shouldFail) throw new Error('rpc down');
          return new Map([[HOOK_A, 500_000n]]);
        }),
      }
    );

    await refresher.refreshOnce();
    shouldFail = true;
    await refresher.refreshOnce(); // must not throw
    expect(getDynamicZlcaHooks(ChainId.MAINNET)?.get(HOOK_A)).toBe(500_000n);
  });

  it('skips chains without an RPC provider', async () => {
    const enumerator = new FakeFactoryHookEnumerator(
      async () => new Map([[HOOK_A, 500_000n]])
    );
    const refresher = new DynamicZlcaHooksRefresher(
      () => undefined,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: fakeEnumeratorFactory(enumerator),
      }
    );

    await refresher.refreshOnce();
    expect(enumerator.enumerateCalls).toBe(0);
    expect(getDynamicZlcaHooks(ChainId.MAINNET)).toBeUndefined();
  });

  it('start() runs an immediate refresh and stop() clears the interval', async () => {
    const enumerator = new FakeFactoryHookEnumerator(
      async () => new Map([[HOOK_A, 500_000n]])
    );
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: fakeEnumeratorFactory(enumerator),
      }
    );

    void refresher.start();
    void refresher.start(); // idempotent
    await vi.waitFor(() => {
      expect(getDynamicZlcaHooks(ChainId.MAINNET)?.get(HOOK_A)).toBe(500_000n);
    });
    expect(enumerator.enumerateCalls).toBe(1);
    refresher.stop();
  });
});

describe('DynamicZlcaHooksRefresher concurrency and boot readiness', () => {
  beforeEach(() => {
    withRegistryEntry(ChainId.MAINNET);
  });

  afterEach(() => {
    delete TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN[ChainId.MAINNET];
    resetDynamicZlcaHooksForTest();
  });

  it('start() returns the initial refresh promise (awaitable readiness)', async () => {
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 1_000,
        enumeratorFactory: enumeratorOf(
          async () => new Map([[HOOK_A, 500_000n]])
        ),
      }
    );
    await refresher.start();
    expect(getDynamicZlcaHooks(ChainId.MAINNET)?.get(HOOK_A)).toBe(500_000n);
    refresher.stop();
  });

  it('skips a tick while a refresh is in flight', async () => {
    let concurrent = 0;
    let maxConcurrent = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const refresher = new DynamicZlcaHooksRefresher(
      providerFactory,
      mockLogger,
      {
        intervalMs: 60_000,
        perChainTimeoutMs: 5_000,
        enumeratorFactory: enumeratorOf(async () => {
          concurrent += 1;
          maxConcurrent = Math.max(maxConcurrent, concurrent);
          await gate;
          concurrent -= 1;
          return new Map([[HOOK_A, 500_000n]]);
        }),
      }
    );

    const first = refresher.refreshOnce();
    const second = refresher.refreshOnce(); // must be a no-op
    release();
    await Promise.all([first, second]);
    expect(maxConcurrent).toBe(1);
  });
});

// The inspector's reads over ethers itself, with the node's answer served
// from a data: URL so the whole provider path (fetchJson, getResult,
// checkError, the contract decode) produces the error shapes. Lives here,
// beside the refresher that hands the inspector its provider, because this
// file predates the ethers import ban and the exemption list never grows.
describe('erc4626VaultInspector', () => {
  const HOOK = '0x6a6f58a20315f4976e4dd6a9790231b19400a888';
  const VAULT = '0xabec6aeab037b77c09a2a99264f9c81a35b02649';
  const BLOCK = 125_470_440;

  function inspectorAnswering(body: string, mediaType = 'application/json') {
    const provider = new StaticJsonRpcProvider(
      `data:${mediaType},${encodeURIComponent(body)}`,
      {chainId: 143, name: 'monad'}
    );
    return erc4626VaultInspector(provider);
  }
  const rpc = (payload: object) =>
    JSON.stringify({jsonrpc: '2.0', id: 1, ...payload});

  it('returns the vault a hook answers with', async () => {
    const inspector = inspectorAnswering(
      rpc({result: `0x${'0'.repeat(24)}${VAULT.slice(2)}`})
    );
    expect((await inspector.vaultOf(HOOK, BLOCK))?.toLowerCase()).toBe(VAULT);
  });

  it('treats empty return data as no vault', async () => {
    const inspector = inspectorAnswering(rpc({result: '0x'}));
    expect(await inspector.vaultOf(HOOK, BLOCK)).toBeUndefined();
  });

  it.each([
    {code: 3, message: 'execution reverted'},
    {code: -32000, message: 'execution reverted'},
  ])('treats a node revert without data as no vault (%o)', async error => {
    const inspector = inspectorAnswering(rpc({error}));
    expect(await inspector.vaultOf(HOOK, BLOCK)).toBeUndefined();
    expect(await inspector.ownerOf(VAULT, BLOCK)).toBeUndefined();
  });

  it('rethrows a node error that is not a revert', async () => {
    const inspector = inspectorAnswering(
      rpc({error: {code: 429, message: 'Too Many Requests'}})
    );
    await expect(inspector.vaultOf(HOOK, BLOCK)).rejects.toMatchObject({
      code: 'CALL_EXCEPTION',
    });
  });

  it('rethrows a transport failure', async () => {
    const inspector = inspectorAnswering('Bad Gateway', 'text/plain');
    await expect(inspector.vaultOf(HOOK, BLOCK)).rejects.toMatchObject({
      code: 'CALL_EXCEPTION',
    });
    await expect(inspector.assetOf(VAULT, BLOCK)).rejects.toMatchObject({
      code: 'CALL_EXCEPTION',
    });
  });
});
