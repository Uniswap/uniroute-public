import {describe, expect, it} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';

import {
  ActiveXStockAssetsSource,
  KnownXStockAssets,
  STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN,
} from './knownXStockAssets';
import {XSTOCK_WRAP_HOOKS_ON_MONAD} from './xStockWrapHooks';

class FakeRegistry implements ActiveXStockAssetsSource {
  readonly calls: number[] = [];

  constructor(private readonly assetsByChain: Record<number, string[]>) {}

  async getActiveXStockAssets(chainId: number): Promise<ReadonlySet<string>> {
    this.calls.push(chainId);
    return new Set(this.assetsByChain[chainId] ?? []);
  }
}

const STATIC_ASSET = '0x00000000000000000000000000000000000000a1';
const REGISTRY_ASSET = '0x00000000000000000000000000000000000000A2';

describe('STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN', () => {
  it('lists the underlying of every static Monad wrap hook, lowercased', () => {
    const monad = STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN[ChainId.MONAD];
    expect(monad?.size).toBe(
      new Set(XSTOCK_WRAP_HOOKS_ON_MONAD.map(hook => hook.underlying)).size
    );
    for (const hook of XSTOCK_WRAP_HOOKS_ON_MONAD) {
      expect(monad?.has(hook.underlying.toLowerCase())).toBe(true);
    }
    for (const asset of monad ?? []) {
      expect(asset).toBe(asset.toLowerCase());
    }
  });
});

describe('KnownXStockAssets', () => {
  it('unions the static list with the registry, lowercased', async () => {
    const known = new KnownXStockAssets(
      {[ChainId.MONAD]: new Set([STATIC_ASSET])},
      new FakeRegistry({[ChainId.MONAD]: [REGISTRY_ASSET]})
    );

    expect([...(await known.forChain(ChainId.MONAD))].sort()).toEqual(
      [STATIC_ASSET, REGISTRY_ASSET.toLowerCase()].sort()
    );
  });

  it('falls back to the static list alone when the registry has nothing for the chain', async () => {
    const registry = new FakeRegistry({});
    const known = new KnownXStockAssets(
      {[ChainId.MONAD]: new Set([STATIC_ASSET])},
      registry
    );

    expect([...(await known.forChain(ChainId.MONAD))]).toEqual([STATIC_ASSET]);
    expect(registry.calls).toEqual([ChainId.MONAD]);
  });

  it('resolves empty for a chain with neither source', async () => {
    const known = new KnownXStockAssets({}, new FakeRegistry({}));
    expect((await known.forChain(ChainId.MAINNET)).size).toBe(0);
  });
});
