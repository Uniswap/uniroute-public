import {describe, expect, it} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';

import {
  HOOKS_ADDRESSES_ALLOWLIST,
  ZLCA_HOOKS_PER_CHAIN,
} from './hooksAddressesAllowlist';
import {
  ActiveXStockAssetsSource,
  KnownXStockAssets,
  STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN,
  XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD,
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

// Literals on purpose, not read from the module under test: ANTx, its wANTx
// vault and the two hooks the Monad ERC4626WrapperHook factory deployed for it.
const ANTX = '0x909369940f22dc1c143ac78753a33f41597138b1';
const WANTX = '0xabec6aeab037b77c09a2a99264f9c81a35b02649';
const ANTX_FACTORY_HOOKS = [
  '0x6a6f58a20315f4976e4dd6a9790231b19400a888',
  '0xb2389fa08c0c5418c53a2d5309838501c884a888',
];

describe('STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN', () => {
  it('lists the underlying of every static Monad wrap hook plus the hookless assets, lowercased', () => {
    const monad = STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN[ChainId.MONAD];
    expect(monad?.size).toBe(
      new Set(XSTOCK_WRAP_HOOKS_ON_MONAD.map(hook => hook.underlying)).size +
        XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD.length
    );
    for (const hook of XSTOCK_WRAP_HOOKS_ON_MONAD) {
      expect(monad?.has(hook.underlying.toLowerCase())).toBe(true);
    }
    for (const asset of XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD) {
      expect(monad?.has(asset)).toBe(true);
    }
    for (const asset of monad ?? []) {
      expect(asset).toBe(asset.toLowerCase());
    }
  });

  it('knows ANTx on Monad and on no other chain', () => {
    expect(STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN[ChainId.MONAD]?.has(ANTX)).toBe(
      true
    );
    for (const [chainId, assets] of Object.entries(
      STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN
    )) {
      if (Number(chainId) === ChainId.MONAD) continue;
      expect(assets?.has(ANTX)).toBe(false);
    }
  });
});

describe('XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD', () => {
  it('holds unique lowercase addresses that no static wrap hook already wraps', () => {
    const staticUnderlyings = new Set(
      XSTOCK_WRAP_HOOKS_ON_MONAD.map(hook => hook.underlying.toLowerCase())
    );
    expect(new Set(XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD).size).toBe(
      XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD.length
    );
    for (const asset of XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD) {
      expect(asset).toMatch(/^0x[0-9a-f]{40}$/);
      expect(staticUnderlyings.has(asset)).toBe(false);
    }
  });

  it('lists no hook or balance slot for them in the static allowlist or ZLCA_HOOKS_PER_CHAIN', () => {
    const allowlist = (HOOKS_ADDRESSES_ALLOWLIST[ChainId.MONAD] ?? []).map(
      hook => hook.toLowerCase()
    );
    const zlca = ZLCA_HOOKS_PER_CHAIN[ChainId.MONAD] ?? {};
    const zlcaHooks = Object.keys(zlca).map(hook => hook.toLowerCase());
    const slotTokens = Object.values(zlca).flatMap(config =>
      Object.keys(config.poolManagerBalanceSlots ?? {}).map(token =>
        token.toLowerCase()
      )
    );

    for (const hook of ANTX_FACTORY_HOOKS) {
      expect(allowlist).not.toContain(hook);
      expect(zlcaHooks).not.toContain(hook);
    }
    for (const token of [ANTX, WANTX]) {
      expect(allowlist).not.toContain(token);
      expect(slotTokens).not.toContain(token);
    }
    for (const {hook} of XSTOCK_WRAP_HOOKS_ON_MONAD) {
      expect(zlcaHooks).toContain(hook.toLowerCase());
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
