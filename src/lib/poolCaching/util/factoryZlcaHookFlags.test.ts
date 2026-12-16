import {afterEach, describe, expect, it} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';

import {
  getDynamicSettleBeforeSwapHooks,
  getDynamicZlcaHookFlags,
  resetDynamicZlcaHooksForTest,
  setDynamicZlcaHooks,
} from './dynamicZlcaHooks';
import {
  AllowlistedFactoryReader,
  FactoryHookEnumerator,
} from './factoryHookEnumerator';
import {
  getSettleBeforeSwapHooks,
  getZlcaPoolManagerBalanceSlots,
  isZlcaHookPricedFromQuoter,
  isZlcaHookSettleBeforeSwap,
  ZLCA_HOOKS_PER_CHAIN,
} from './hooksAddressesAllowlist';
import type {TrustedZlcaHookFactory} from './trustedZlcaHookFactories';
import type {Logger} from '../sor-providers/util/log';

class SilentLogger implements Logger {
  info = () => {};
  warn = () => {};
  error = () => {};
  debug = () => {};
  fatal = () => {};
}

class FakeAllowlistedFactory implements AllowlistedFactoryReader {
  constructor(private readonly deployments: string[]) {}

  async allDeploymentsLength(): Promise<number> {
    return this.deployments.length;
  }

  async allDeployments(index: number): Promise<string> {
    const deployed = this.deployments[index];
    if (deployed === undefined) throw new Error(`no deployment ${index}`);
    return deployed;
  }

  async creationCodeHashOf(): Promise<string | undefined> {
    return undefined;
  }
}

const WRAP_HOOK = '0x00000000000000000000000000000000000000e1';
const PLAIN_HOOK = '0x00000000000000000000000000000000000000e2';
const WRAP_FACTORY = '0x00000000000000000000000000000000000000f1';
const PLAIN_FACTORY = '0x00000000000000000000000000000000000000f2';

const WRAP_FLAGS = {settleBeforeSwap: true, sqrtPriceFromQuoter: true};
const NO_FLAGS = {settleBeforeSwap: false, sqrtPriceFromQuoter: false};

// A static Mainnet ZLCA hook that is not settle-before-swap, and one that is.
function staticMainnetHook(settleBeforeSwap: boolean): [string, bigint] {
  for (const [hook, config] of Object.entries(
    ZLCA_HOOKS_PER_CHAIN[ChainId.MAINNET] ?? {}
  )) {
    if ((config.settleBeforeSwap === true) === settleBeforeSwap) {
      return [hook, config.gasOverheadPerHop];
    }
  }
  throw new Error(
    `no static Mainnet hook with settleBeforeSwap=${settleBeforeSwap}`
  );
}

afterEach(() => {
  resetDynamicZlcaHooksForTest();
});

describe('FactoryHookEnumerator.flagsByHook', () => {
  it('gives each discovered hook its deploying factory flags', async () => {
    const factories: TrustedZlcaHookFactory[] = [
      {
        factoryAddress: WRAP_FACTORY,
        name: 'wrap',
        gasOverheadPerHop: 250_000n,
        settleBeforeSwap: true,
        sqrtPriceFromQuoter: true,
      },
      {factoryAddress: PLAIN_FACTORY, name: 'plain', gasOverheadPerHop: 1n},
    ];
    const readers: Record<string, FakeAllowlistedFactory> = {
      [WRAP_FACTORY]: new FakeAllowlistedFactory([
        WRAP_HOOK.toUpperCase().replace('0X', '0x'),
      ]),
      [PLAIN_FACTORY]: new FakeAllowlistedFactory([PLAIN_HOOK]),
    };
    const enumerator = new FactoryHookEnumerator(
      ChainId.MONAD,
      factories,
      factoryAddress => {
        const reader = readers[factoryAddress];
        if (reader === undefined) throw new Error(`no fake ${factoryAddress}`);
        return reader;
      },
      new SilentLogger()
    );

    const hooks = await enumerator.enumerate();
    const flags = enumerator.flagsByHook();

    expect([...flags.keys()].sort()).toEqual([...hooks.keys()].sort());
    expect(flags.get(WRAP_HOOK)).toEqual(WRAP_FLAGS);
    expect(flags.get(PLAIN_HOOK)).toEqual(NO_FLAGS);
  });
});

describe('dynamic ZLCA hook flags', () => {
  it('stores flags only for hooks in the gas set, lowercased', () => {
    setDynamicZlcaHooks(
      ChainId.MONAD,
      new Map([[WRAP_HOOK, 250_000n]]),
      new Map([
        [WRAP_HOOK.toUpperCase().replace('0X', '0x'), WRAP_FLAGS],
        [PLAIN_HOOK, WRAP_FLAGS],
      ])
    );
    expect(getDynamicZlcaHookFlags(ChainId.MONAD, WRAP_HOOK)).toEqual(
      WRAP_FLAGS
    );
    expect(getDynamicZlcaHookFlags(ChainId.MONAD, PLAIN_HOOK)).toBeUndefined();
    expect(getDynamicSettleBeforeSwapHooks(ChainId.MONAD)).toEqual([WRAP_HOOK]);
  });

  it('treats a set without flags as all flags off', () => {
    setDynamicZlcaHooks(ChainId.MONAD, new Map([[WRAP_HOOK, 250_000n]]));
    expect(getDynamicZlcaHookFlags(ChainId.MONAD, WRAP_HOOK)).toBeUndefined();
    expect(isZlcaHookSettleBeforeSwap(ChainId.MONAD, WRAP_HOOK)).toBe(false);
  });

  it('feeds settle-before-swap and quoter pricing for factory hooks', () => {
    expect(isZlcaHookSettleBeforeSwap(ChainId.MONAD, WRAP_HOOK)).toBe(false);
    setDynamicZlcaHooks(
      ChainId.MONAD,
      new Map([
        [WRAP_HOOK, 250_000n],
        [PLAIN_HOOK, 1n],
      ]),
      new Map([
        [WRAP_HOOK, WRAP_FLAGS],
        [PLAIN_HOOK, NO_FLAGS],
      ])
    );
    expect(isZlcaHookSettleBeforeSwap(ChainId.MONAD, WRAP_HOOK)).toBe(true);
    expect(
      isZlcaHookSettleBeforeSwap(ChainId.MONAD, WRAP_HOOK.toUpperCase())
    ).toBe(true);
    expect(isZlcaHookPricedFromQuoter(ChainId.MONAD, WRAP_HOOK)).toBe(true);
    expect(isZlcaHookSettleBeforeSwap(ChainId.MONAD, PLAIN_HOOK)).toBe(false);
    expect(getSettleBeforeSwapHooks(ChainId.MONAD, false)).toContain(WRAP_HOOK);
    expect(getSettleBeforeSwapHooks(ChainId.MONAD, false)).not.toContain(
      PLAIN_HOOK
    );
  });

  it('lets the static registry win over a factory hook flag', () => {
    const [staticHook, gasOverheadPerHop] = staticMainnetHook(false);
    setDynamicZlcaHooks(
      ChainId.MAINNET,
      new Map([[staticHook, gasOverheadPerHop]]),
      new Map([[staticHook, WRAP_FLAGS]])
    );
    expect(isZlcaHookSettleBeforeSwap(ChainId.MAINNET, staticHook)).toBe(false);
    expect(getSettleBeforeSwapHooks(ChainId.MAINNET, false)).not.toContain(
      staticHook
    );
  });

  it('does not list a hook twice when it is both static and dynamic', () => {
    const [hook] = staticMainnetHook(true);
    setDynamicZlcaHooks(
      ChainId.MAINNET,
      new Map([[hook, 1n]]),
      new Map([[hook, WRAP_FLAGS]])
    );
    expect(
      getSettleBeforeSwapHooks(ChainId.MAINNET, false).filter(
        entry => entry === hook
      )
    ).toHaveLength(1);
  });
});

// A static Monad ZLCA hook (xStock wrap hook) that carries balance slots.
function staticMonadSlotHook(): [string, Readonly<Record<string, bigint>>] {
  for (const [hook, config] of Object.entries(
    ZLCA_HOOKS_PER_CHAIN[ChainId.MONAD] ?? {}
  )) {
    if (config.poolManagerBalanceSlots) {
      return [hook, config.poolManagerBalanceSlots];
    }
  }
  throw new Error('no static Monad hook with poolManagerBalanceSlots');
}

describe('getZlcaPoolManagerBalanceSlots', () => {
  const ASSET = '0x00000000000000000000000000000000000000c1';
  const SHARE = '0x00000000000000000000000000000000000000c2';

  it('falls back to the dynamic store for a factory hook', () => {
    expect(
      getZlcaPoolManagerBalanceSlots(ChainId.MONAD, WRAP_HOOK, true)
    ).toBeUndefined();
    setDynamicZlcaHooks(
      ChainId.MONAD,
      new Map([[WRAP_HOOK, 250_000n]]),
      new Map([
        [
          WRAP_HOOK,
          {
            ...WRAP_FLAGS,
            poolManagerBalanceSlots: {[ASSET]: 263n, [SHARE]: 101n},
          },
        ],
      ])
    );
    expect(
      getZlcaPoolManagerBalanceSlots(
        ChainId.MONAD,
        WRAP_HOOK.toUpperCase(),
        true
      )
    ).toEqual({[ASSET]: 263n, [SHARE]: 101n});
  });

  it('lets the static registry slots win over a dynamic entry', () => {
    const [hook, staticSlots] = staticMonadSlotHook();
    setDynamicZlcaHooks(
      ChainId.MONAD,
      new Map([[hook, 250_000n]]),
      new Map([
        [hook, {...WRAP_FLAGS, poolManagerBalanceSlots: {[ASSET]: 999n}}],
      ])
    );
    expect(getZlcaPoolManagerBalanceSlots(ChainId.MONAD, hook, true)).toEqual(
      staticSlots
    );
  });
});
