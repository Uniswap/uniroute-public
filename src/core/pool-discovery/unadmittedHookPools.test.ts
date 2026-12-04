import {afterEach, describe, expect, it} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';

import {dropUnadmittedHookPools} from './unadmittedHookPools';
import {UniPoolInfo, V3PoolInfo, V4PoolInfo} from './interface';
import {
  resetDynamicZlcaHooksForTest,
  setDynamicZlcaHooks,
} from '../../lib/poolCaching/util/dynamicZlcaHooks';
import {HOOKS_ADDRESSES_ALLOWLIST} from '../../lib/poolCaching/util/hooksAddressesAllowlist';
import {SPIRAL_HOOK_ON_MAINNET} from '../../lib/poolCaching/util/hooksAddressesDenylist';

const ADDRESS_ZERO = '0x0000000000000000000000000000000000000000';
// Low bits 0x2888: beforeSwap + beforeSwapReturnDelta, so the unvetted gate
// rejects it. Stands in for a factory-deployed wrap hook.
const FACTORY_HOOK = '0x0000000000000000000000000000000000012888';
// Low bits 0x1000: afterInitialize only — passes the unvetted gate on a
// static-fee pool.
const BIT_CLEAN_HOOK = '0x0000000000000000000000000000000000011000';

const allowlistedMainnetHook = (() => {
  const hook = HOOKS_ADDRESSES_ALLOWLIST[ChainId.MAINNET]?.[0];
  if (hook === undefined) throw new Error('no Mainnet allowlisted hook');
  return hook;
})();

let poolCounter = 0;
const v4Pool = (hooks: string): V4PoolInfo => {
  poolCounter += 1;
  return {
    id: `0x${poolCounter.toString(16).padStart(64, '0')}`,
    feeTier: '3000',
    tickSpacing: '60',
    hooks,
    liquidity: '1',
    token0: {id: '0x00000000000000000000000000000000000000a1'},
    token1: {id: '0x00000000000000000000000000000000000000a2'},
    tvlETH: 1,
    tvlUSD: 1,
  };
};

const v3Pool: V3PoolInfo = {
  id: '0x00000000000000000000000000000000000000c3',
  feeTier: '3000',
  liquidity: '1',
  token0: {id: '0x00000000000000000000000000000000000000a1'},
  token1: {id: '0x00000000000000000000000000000000000000a2'},
  tvlETH: 1,
  tvlUSD: 1,
};

const noNamespaces = () => false;

afterEach(() => {
  resetDynamicZlcaHooksForTest();
});

describe('dropUnadmittedHookPools', () => {
  it('keeps hookless, allowlisted and bit-clean static-fee pools', () => {
    const pools: UniPoolInfo[] = [
      v3Pool,
      v4Pool(ADDRESS_ZERO),
      v4Pool(allowlistedMainnetHook),
      v4Pool(BIT_CLEAN_HOOK),
    ];
    const result = dropUnadmittedHookPools(
      pools,
      ChainId.MAINNET,
      noNamespaces
    );
    expect(result.pools).toEqual(pools);
    expect(result.dropped).toBe(0);
  });

  it('drops a factory hook this host has not discovered, keeps it once it has', () => {
    const pool = v4Pool(FACTORY_HOOK);
    expect(
      dropUnadmittedHookPools([pool], ChainId.MONAD, noNamespaces)
    ).toEqual({pools: [], dropped: 1});

    setDynamicZlcaHooks(ChainId.MONAD, new Map([[FACTORY_HOOK, 250_000n]]));
    expect(
      dropUnadmittedHookPools([pool], ChainId.MONAD, noNamespaces)
    ).toEqual({pools: [pool], dropped: 0});
  });

  it('keeps a hook the request namespaces admit', () => {
    const pool = v4Pool(FACTORY_HOOK);
    const result = dropUnadmittedHookPools(
      [pool],
      ChainId.MAINNET,
      hook => hook === FACTORY_HOOK
    );
    expect(result.pools).toEqual([pool]);
  });

  it('drops a denylisted hook even when a namespace would admit it', () => {
    const result = dropUnadmittedHookPools(
      [v4Pool(SPIRAL_HOOK_ON_MAINNET)],
      ChainId.MAINNET,
      () => true
    );
    expect(result.dropped).toBe(1);
  });

  it('fails closed when the dynamic-fee status cannot be derived', () => {
    // tickSpacing outside int24 makes isPoolFeeDynamic return undefined, so
    // the pool is treated as dynamic and the otherwise bit-clean hook fails
    // the unvetted gate and is dropped. The route cache keys on
    // `pool.fee === DYNAMIC_FEE_FLAG` instead, so it would keep this pool —
    // this test pins that intentional, fail-closed divergence.
    const pool = {...v4Pool(BIT_CLEAN_HOOK), tickSpacing: '8388608'};
    const result = dropUnadmittedHookPools(
      [pool],
      ChainId.MAINNET,
      noNamespaces
    );
    expect(result).toEqual({pools: [], dropped: 1});
  });
});
