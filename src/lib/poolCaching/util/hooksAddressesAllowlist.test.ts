import {describe, it, expect, afterEach} from 'vitest';
import {
  setDynamicZlcaHooks,
  resetDynamicZlcaHooksForTest,
} from './dynamicZlcaHooks';
import {HOOKS_ADDRESSES_DENYLIST} from './hooksAddressesDenylist';
import {
  AGG_HOOKS_PER_CHAIN,
  AGG_HOOKS_PROTOCOL_CACHED_ROUTES_FILTER_OUT_LIST,
  getProtocolForAggHookAddress,
  getSettleBeforeSwapHooks,
  getHookMinQuoteGasPerCall,
  getHookMinSwapGasLimit,
  getTvlBypassHookAddresses,
  getZlcaPoolManagerBalanceSlots,
  HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD,
  HOOKR_ROOT_ON_ROBINHOOD,
  HOOK_MIN_GAS_PER_CHAIN,
  MAX_HOOK_MIN_SWAP_GAS_LIMIT,
  HOOKS_ADDRESSES_ALLOWLIST,
  isSettleBeforeSwapForTrade,
  isZlcaHookPricedFromQuoter,
  isZlcaHookSettleBeforeSwap,
  isZlcaHookSettleBeforeSwapForTrade,
  LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
  LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
  NATIVE_USDC_CONVERTER_HOOK_ON_ARC,
  SLIPSTREAM_AGG_HOOK_ON_BASE,
  USDD_PSM_HOOK_ON_BNB,
  USDD_PSM_HOOK_ON_MAINNET,
  VELODROME_V2_STABLE_AGGREGATOR_ON_BASE,
  VELODROME_V2_VOLATILE_AGGREGATOR_ON_BASE,
  WETH_HOOKS_ADDRESS_ON_ARBITRUM,
  WETH_HOOKS_ADDRESS_ON_BASE,
  WETH_HOOKS_ADDRESS_ON_MAINNET,
  WETH_HOOKS_ADDRESS_ON_MONAD,
  WETH_HOOKS_ADDRESS_ON_OP_MAINNET,
  WETH_HOOKS_ADDRESS_ON_UNICHAIN,
  ZERO_MEASURED_TVL_HOOKS_PER_CHAIN,
  ZLCA_HOOKS_PER_CHAIN,
} from './hooksAddressesAllowlist';
import {
  FLUID_DEX_1,
  FLUID_DEX_LITE,
  STABLE_SWAP,
  STABLE_SWAP_NG,
  UNISWAP_AGG_HOOK_ON_TEMPO,
} from './aggHooksAddressesAllowlist';
import {XSTOCK_WRAP_HOOKS_ON_MONAD} from './xStockWrapHooks';
import {Protocol} from '../../../models/pool/Protocol';
import {ChainId} from '@uniswap/sdk-core';
import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {utils} from 'ethers';

const MAINNET = ChainId.MAINNET;
const CHAIN_ID_TEMPO = 4217;
const CHAIN_ID_ARC = 5042;

describe('AGG_HOOKS_PROTOCOL_CACHED_ROUTES_FILTER_OUT_LIST', () => {
  it('is defined (guards against circular-import causing undefined at module load)', () => {
    expect(AGG_HOOKS_PROTOCOL_CACHED_ROUTES_FILTER_OUT_LIST).toBeInstanceOf(
      Set
    );
  });

  it('is empty (denylist cleared — uniswap-only filtering uses Rule 1 in fetchCachedRoutes)', () => {
    expect(AGG_HOOKS_PROTOCOL_CACHED_ROUTES_FILTER_OUT_LIST).toEqual(new Set());
  });
});

describe('AGG_HOOKS_PER_CHAIN', () => {
  it('contains entries for all expected agg hook protocols', () => {
    expect(AGG_HOOKS_PER_CHAIN[Protocol.CURVESTABLESWAP]).toBeDefined();
    expect(AGG_HOOKS_PER_CHAIN[Protocol.CURVESTABLESWAPNG]).toBeDefined();
    expect(AGG_HOOKS_PER_CHAIN[Protocol.FLUIDDEXT1]).toBeDefined();
    expect(AGG_HOOKS_PER_CHAIN[Protocol.FLUIDDEXLITE]).toBeDefined();
    expect(AGG_HOOKS_PER_CHAIN[Protocol.PANCAKESWAPV3]).toBeDefined();
  });

  it('routes the Base Slipstream singleton as a ZLCA hook, not an agg hook', () => {
    expect(AGG_HOOKS_PER_CHAIN[Protocol.SLIPSTREAM]).toBeUndefined();
    expect(
      getProtocolForAggHookAddress(SLIPSTREAM_AGG_HOOK_ON_BASE, ChainId.BASE)
    ).toBeUndefined();
    expect(
      ZLCA_HOOKS_PER_CHAIN[ChainId.BASE]?.[SLIPSTREAM_AGG_HOOK_ON_BASE]
    ).toEqual({
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    });
    expect(
      getTvlBypassHookAddresses(ChainId.BASE)?.has(SLIPSTREAM_AGG_HOOK_ON_BASE)
    ).toBe(true);
  });

  it.each([
    VELODROME_V2_VOLATILE_AGGREGATOR_ON_BASE,
    VELODROME_V2_STABLE_AGGREGATOR_ON_BASE,
  ])('routes the Base Velodrome V2 singleton %s as a ZLCA hook', hook => {
    expect(getProtocolForAggHookAddress(hook, ChainId.BASE)).toBeUndefined();
    expect(ZLCA_HOOKS_PER_CHAIN[ChainId.BASE]?.[hook]).toEqual({
      gasOverheadPerHop: 500_000n,
      sqrtPriceFromQuoter: true,
    });
    expect(HOOKS_ADDRESSES_ALLOWLIST[ChainId.BASE]).toContain(hook);
    expect(getTvlBypassHookAddresses(ChainId.BASE)?.has(hook)).toBe(true);
    expect(isZlcaHookSettleBeforeSwap(ChainId.BASE, hook)).toBe(false);
  });
});

describe('getProtocolForAggHookAddress', () => {
  describe('correct protocol returned for known addresses', () => {
    it('identifies a CURVESTABLESWAP address on MAINNET', () => {
      expect(getProtocolForAggHookAddress(STABLE_SWAP[0]!, MAINNET)).toBe(
        Protocol.CURVESTABLESWAP
      );
    });

    it('identifies a CURVESTABLESWAPNG address on MAINNET', () => {
      expect(getProtocolForAggHookAddress(STABLE_SWAP_NG[0]!, MAINNET)).toBe(
        Protocol.CURVESTABLESWAPNG
      );
    });

    it('identifies a FLUIDDEXT1 address on MAINNET', () => {
      expect(getProtocolForAggHookAddress(FLUID_DEX_1[0]!, MAINNET)).toBe(
        Protocol.FLUIDDEXT1
      );
    });

    it('identifies a FLUIDDEXLITE address on MAINNET', () => {
      expect(getProtocolForAggHookAddress(FLUID_DEX_LITE[0]!, MAINNET)).toBe(
        Protocol.FLUIDDEXLITE
      );
    });

    // skipped because Tempo is a special case, we want to treat it as normal v4 pool
    it.skip('identifies the TEMPOEXCHANGE address on the Tempo chain', () => {
      expect(
        getProtocolForAggHookAddress(UNISWAP_AGG_HOOK_ON_TEMPO, CHAIN_ID_TEMPO)
      ).toBe(Protocol.TEMPOEXCHANGE);
    });
  });

  describe('case insensitivity', () => {
    it('matches an uppercase hook address', () => {
      expect(
        getProtocolForAggHookAddress(STABLE_SWAP[0]!.toUpperCase(), MAINNET)
      ).toBe(Protocol.CURVESTABLESWAP);
    });

    it('matches a mixed-case hook address', () => {
      const mixed =
        FLUID_DEX_1[0]!.slice(0, FLUID_DEX_1[0]!.length / 2).toUpperCase() +
        FLUID_DEX_1[0]!.slice(FLUID_DEX_1[0]!.length / 2).toLowerCase();
      expect(getProtocolForAggHookAddress(mixed, MAINNET)).toBe(
        Protocol.FLUIDDEXT1
      );
    });
  });

  describe('unknown addresses return undefined', () => {
    it('returns undefined for an address not in any protocol', () => {
      expect(
        getProtocolForAggHookAddress(
          '0x0000000000000000000000000000000000000001',
          MAINNET
        )
      ).toBeUndefined();
    });

    it('returns undefined for ADDRESS_ZERO', () => {
      expect(
        getProtocolForAggHookAddress(
          '0x0000000000000000000000000000000000000000',
          MAINNET
        )
      ).toBeUndefined();
    });
  });

  describe('wrong chain returns undefined', () => {
    it('returns undefined for a MAINNET address queried on Arbitrum', () => {
      expect(
        getProtocolForAggHookAddress(STABLE_SWAP[0]!, ChainId.ARBITRUM_ONE)
      ).toBeUndefined();
    });

    it('returns undefined for the Tempo address queried on MAINNET', () => {
      expect(
        getProtocolForAggHookAddress(UNISWAP_AGG_HOOK_ON_TEMPO, MAINNET)
      ).toBeUndefined();
    });
  });

  describe('covers all addresses in AGG_HOOKS_PER_CHAIN', () => {
    it('every address in every protocol/chain entry resolves to the correct protocol', () => {
      for (const [protocol, perChain] of Object.entries(
        AGG_HOOKS_PER_CHAIN
      ) as [Protocol, Partial<Record<number, string[]>>][]) {
        for (const [chainIdStr, addresses] of Object.entries(perChain ?? {})) {
          for (const address of addresses ?? []) {
            expect(
              getProtocolForAggHookAddress(address, Number(chainIdStr)),
              `${address} on chain ${chainIdStr}`
            ).toBe(protocol);
          }
        }
      }
    });
  });
});

describe('TVL-bypass registries stay consistent with HOOKS_ADDRESSES_ALLOWLIST', () => {
  // ZLCA / zero-measured-TVL entries are only ADMITTED to routing by the
  // TVL-bypass query, but still have to survive allowlist filtering —
  // custom-accounting hooks have no auto-allowlist escape in
  // v4HooksPoolsFiltering, so a registry entry missing from the allowlist
  // is silently unroutable dead config.
  const allowlistFor = (chainIdStr: string) =>
    new Set(
      (HOOKS_ADDRESSES_ALLOWLIST[Number(chainIdStr)] ?? []).map(address =>
        address.toLowerCase()
      )
    );

  it('every ZLCA hook is lowercase and allowlisted on its chain', () => {
    for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
      const allowlist = allowlistFor(chainIdStr);
      for (const hook of Object.keys(hooks)) {
        // Lowercase keys are load-bearing: zlcaHookGasAdjustment looks up
        // lowercased pool hook addresses directly against these keys.
        expect(hook, `ZLCA hook ${hook} on chain ${chainIdStr}`).toBe(
          hook.toLowerCase()
        );
        expect(
          allowlist.has(hook),
          `ZLCA hook ${hook} on chain ${chainIdStr} is missing from HOOKS_ADDRESSES_ALLOWLIST`
        ).toBe(true);
      }
    }
  });

  it('every ZLCA hook carries a positive per-hop gas overhead', () => {
    // A missing or zero overhead would under-estimate gas for the hook's
    // legs, and gasUseEstimate becomes the tx gas limit downstream.
    for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
      for (const [hook, config] of Object.entries(hooks)) {
        expect(
          config.gasOverheadPerHop,
          `ZLCA hook ${hook} on chain ${chainIdStr}`
        ).toBeGreaterThan(0n);
      }
    }
  });

  it('prices from the quoter exactly the ZLCA hooks that set sqrtPriceFromQuoter', () => {
    // No hardcoded membership: the quoter-pricing path is driven purely by the
    // per-hook flag, so adding a hook never needs to touch this test. A hook
    // sets the flag when its pool fills against external reserves and its slot0
    // placeholder is wrong for the pair (mismatched decimals or a non-1:1 rate);
    // the per-hook predicate must agree with the flag for every registered hook.
    for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
      const chainId = Number(chainIdStr);
      for (const [hook, config] of Object.entries(hooks)) {
        expect(isZlcaHookPricedFromQuoter(chainId, hook)).toBe(
          config.sqrtPriceFromQuoter === true
        );
      }
    }
  });

  it('every mainnet ZLCA hook carries a positive Amsterdam per-hop gas overhead', () => {
    // Mainnet is the chain that takes the Amsterdam gas regime. A missing
    // value falls back to the Osaka value, which was measured against the
    // lower Osaka heuristic base.
    for (const [hook, config] of Object.entries(
      ZLCA_HOOKS_PER_CHAIN[ChainId.MAINNET] ?? {}
    )) {
      expect(
        config.amsterdamGasOverheadPerHop,
        `ZLCA hook ${hook} on mainnet`
      ).toBeGreaterThan(0n);
    }
  });

  it('admits the Arc native/ERC-20 USDC converter as a ZLCA hook priced from slot0', () => {
    // Zero-liquidity return-delta hook, so it is only reachable through the
    // TVL-bypass query and must be in both registries. Its pool is initialized
    // at the exact 1e12 raw ratio, so slot0 is right and it must NOT take the
    // quoter-pricing path (see the Slipstream-only assertion above).
    expect(ZLCA_HOOKS_PER_CHAIN[CHAIN_ID_ARC]).toHaveProperty(
      NATIVE_USDC_CONVERTER_HOOK_ON_ARC
    );
    expect(HOOKS_ADDRESSES_ALLOWLIST[CHAIN_ID_ARC]).toContain(
      NATIVE_USDC_CONVERTER_HOOK_ON_ARC
    );
    expect(
      getTvlBypassHookAddresses(CHAIN_ID_ARC)?.has(
        NATIVE_USDC_CONVERTER_HOOK_ON_ARC
      )
    ).toBe(true);
    expect(
      isZlcaHookPricedFromQuoter(
        CHAIN_ID_ARC,
        NATIVE_USDC_CONVERTER_HOOK_ON_ARC
      )
    ).toBe(false);
  });

  it('isZlcaHookPricedFromQuoter matches the flag case-insensitively and per chain', () => {
    expect(
      isZlcaHookPricedFromQuoter(ChainId.BASE, SLIPSTREAM_AGG_HOOK_ON_BASE)
    ).toBe(true);
    expect(
      isZlcaHookPricedFromQuoter(
        ChainId.BASE,
        SLIPSTREAM_AGG_HOOK_ON_BASE.toUpperCase().replace('0X', '0x')
      )
    ).toBe(true);
    expect(
      isZlcaHookPricedFromQuoter(MAINNET, SLIPSTREAM_AGG_HOOK_ON_BASE)
    ).toBe(false);
    // A ZLCA hook without the flag keeps its StateView price.
    expect(
      isZlcaHookPricedFromQuoter(
        MAINNET,
        LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET
      )
    ).toBe(false);
    // An unregistered chain is simply unflagged, never an error.
    expect(
      isZlcaHookPricedFromQuoter(999_999, SLIPSTREAM_AGG_HOOK_ON_BASE)
    ).toBe(false);
  });

  it('flags settle-before-swap exactly for the ZLCA hooks that set it', () => {
    // No hardcoded membership: the settle-before-swap set is driven purely by
    // the per-hook flag, so adding a hook never needs to touch this test. The
    // getSettleBeforeSwapHooks list and the per-hook predicate must agree with
    // the flag for every registered hook (the balance slots each flagged hook
    // needs are asserted separately below).
    for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
      const chainId = Number(chainIdStr);
      const flagged = getSettleBeforeSwapHooks(chainId, false);
      for (const [hook, config] of Object.entries(hooks)) {
        const settle = config.settleBeforeSwap === true;
        expect(isZlcaHookSettleBeforeSwap(chainId, hook)).toBe(settle);
        expect(flagged.includes(hook.toLowerCase())).toBe(settle);
      }
    }
  });

  it('gives each settle-before-swap hook the balance slots of its own two currencies', () => {
    for (const {hook, underlying, wrapper} of XSTOCK_WRAP_HOOKS_ON_MONAD) {
      expect(getZlcaPoolManagerBalanceSlots(ChainId.MONAD, hook, true)).toEqual(
        {
          [underlying]: 263n,
          [wrapper]: 101n,
        }
      );
    }
    // Each settle-before-swap hook needs slots, or its quotes revert.
    for (const hook of getSettleBeforeSwapHooks(ChainId.MONAD, false)) {
      expect(
        getZlcaPoolManagerBalanceSlots(ChainId.MONAD, hook, true)
      ).toBeDefined();
    }
  });

  it('settles USDD PSM and LitePSM DAI hook input before the swap on exact-in trades only', () => {
    // The hook takes the input from the PoolManager in beforeSwap, so without
    // settle-before-swap USDD->USDT exact-in is capped at the PoolManager's
    // USDD balance. Exact-out keeps the ordinary encoding and real balance.
    const cases = [
      {
        chainId: ChainId.MAINNET,
        hook: USDD_PSM_HOOK_ON_MAINNET,
        slots: {
          '0x4f8e5de400de08b164e7421b3ee387f461becd1a': 2n,
          '0xdac17f958d2ee523a2206206994597c13d831ec7': 2n,
        },
      },
      {
        chainId: ChainId.MAINNET,
        hook: LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
        slots: {
          '0x6b175474e89094c44da98b954eedeac495271d0f': 2n,
          '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': 9n,
        },
      },
      {
        chainId: ChainId.BNB,
        hook: USDD_PSM_HOOK_ON_BNB,
        slots: {
          '0x45e51bc23d592eb2dba86da3985299f7895d66ba': 2n,
          '0x55d398326f99059ff775485246999027b3197955': 1n,
        },
      },
    ];
    for (const {chainId, hook, slots} of cases) {
      // Not dropped from exact-out routes.
      expect(isZlcaHookSettleBeforeSwap(chainId, hook)).toBe(false);
      expect(isZlcaHookSettleBeforeSwapForTrade(chainId, hook, true)).toBe(
        true
      );
      expect(isZlcaHookSettleBeforeSwapForTrade(chainId, hook, false)).toBe(
        false
      );
      expect(getSettleBeforeSwapHooks(chainId, true)).toContain(hook);
      expect(getSettleBeforeSwapHooks(chainId, false)).not.toContain(hook);
      expect(getZlcaPoolManagerBalanceSlots(chainId, hook, true)).toEqual(
        slots
      );
      expect(
        getZlcaPoolManagerBalanceSlots(chainId, hook, false)
      ).toBeUndefined();
    }
  });

  it('settles a settleBeforeSwap hook before the swap and funds its quotes on both trade types', () => {
    const [{hook}] = XSTOCK_WRAP_HOOKS_ON_MONAD;
    for (const exactIn of [true, false]) {
      expect(
        isZlcaHookSettleBeforeSwapForTrade(ChainId.MONAD, hook, exactIn)
      ).toBe(true);
      expect(getSettleBeforeSwapHooks(ChainId.MONAD, exactIn)).toContain(hook);
      expect(
        getZlcaPoolManagerBalanceSlots(ChainId.MONAD, hook, exactIn)
      ).toBeDefined();
    }
  });

  it('flags a hook either settleBeforeSwap or settleBeforeSwapExactIn, never both', () => {
    for (const hooks of Object.values(ZLCA_HOOKS_PER_CHAIN)) {
      for (const config of Object.values(hooks ?? {})) {
        expect(
          config.settleBeforeSwap === true &&
            config.settleBeforeSwapExactIn === true
        ).toBe(false);
      }
    }
  });

  it('isSettleBeforeSwapForTrade answers as the ZLCA predicate for every ZLCA hook', () => {
    for (const [chainIdStr, hooks] of Object.entries(ZLCA_HOOKS_PER_CHAIN)) {
      const chainId = Number(chainIdStr);
      for (const hook of Object.keys(hooks)) {
        for (const exactIn of [true, false]) {
          expect(isSettleBeforeSwapForTrade(chainId, hook, exactIn)).toBe(
            isZlcaHookSettleBeforeSwapForTrade(chainId, hook, exactIn)
          );
        }
      }
    }
  });

  describe('the Tempo aggregator hook, a non-ZLCA hook that settles before the swap on exact-in trades only', () => {
    const hook = UNISWAP_AGG_HOOK_ON_TEMPO;
    const hookUppercased = hook.toUpperCase().replace('0X', '0x');

    it('settles before the swap on an exact-in trade, case-insensitively', () => {
      expect(isSettleBeforeSwapForTrade(CHAIN_ID_TEMPO, hook, true)).toBe(true);
      expect(
        isSettleBeforeSwapForTrade(CHAIN_ID_TEMPO, hookUppercased, true)
      ).toBe(true);
      expect(getSettleBeforeSwapHooks(CHAIN_ID_TEMPO, true)).toEqual([
        '0x7169a78a59f136876e724b648fbb339a42f46888',
      ]);
    });

    it('keeps swap-then-settle on an exact-out trade', () => {
      expect(isSettleBeforeSwapForTrade(CHAIN_ID_TEMPO, hook, false)).toBe(
        false
      );
      expect(getSettleBeforeSwapHooks(CHAIN_ID_TEMPO, false)).toEqual([]);
    });

    it('is not flagged on another chain or for another Tempo hook', () => {
      expect(isSettleBeforeSwapForTrade(MAINNET, hook, true)).toBe(false);
      expect(getSettleBeforeSwapHooks(MAINNET, true)).not.toContain(hook);
      expect(
        isSettleBeforeSwapForTrade(CHAIN_ID_TEMPO, ADDRESS_ZERO, true)
      ).toBe(false);
    });

    it('takes on no ZLCA treatment', () => {
      expect(ZLCA_HOOKS_PER_CHAIN[CHAIN_ID_TEMPO]).toBeUndefined();
      expect(getTvlBypassHookAddresses(CHAIN_ID_TEMPO)).toBeUndefined();
      expect(isZlcaHookPricedFromQuoter(CHAIN_ID_TEMPO, hook)).toBe(false);
      // The exact-output route drop keys on this predicate.
      expect(isZlcaHookSettleBeforeSwap(CHAIN_ID_TEMPO, hook)).toBe(false);
      for (const exactIn of [true, false]) {
        expect(
          isZlcaHookSettleBeforeSwapForTrade(CHAIN_ID_TEMPO, hook, exactIn)
        ).toBe(false);
        expect(
          getZlcaPoolManagerBalanceSlots(CHAIN_ID_TEMPO, hook, exactIn)
        ).toBeUndefined();
      }
    });
  });

  it('isZlcaHookSettleBeforeSwap matches the flag case-insensitively and per chain', () => {
    const [{hook}] = XSTOCK_WRAP_HOOKS_ON_MONAD;

    expect(isZlcaHookSettleBeforeSwap(ChainId.MONAD, hook)).toBe(true);
    expect(
      isZlcaHookSettleBeforeSwap(
        ChainId.MONAD,
        hook.toUpperCase().replace('0X', '0x')
      )
    ).toBe(true);
    expect(isZlcaHookSettleBeforeSwap(MAINNET, hook)).toBe(false);
    expect(
      isZlcaHookSettleBeforeSwap(ChainId.MONAD, WETH_HOOKS_ADDRESS_ON_MONAD)
    ).toBe(false);
    expect(
      getZlcaPoolManagerBalanceSlots(
        ChainId.MONAD,
        WETH_HOOKS_ADDRESS_ON_MONAD,
        true
      )
    ).toBe(undefined);
  });

  it('every zero-measured-TVL hook is allowlisted on its chain', () => {
    for (const [chainIdStr, hooks] of Object.entries(
      ZERO_MEASURED_TVL_HOOKS_PER_CHAIN
    )) {
      const allowlist = allowlistFor(chainIdStr);
      for (const hook of hooks) {
        expect(
          allowlist.has(hook.toLowerCase()),
          `zero-measured-TVL hook ${hook} on chain ${chainIdStr} is missing from HOOKS_ADDRESSES_ALLOWLIST`
        ).toBe(true);
      }
    }
  });

  it('every minimum-gas hook is lowercase, allowlisted, and swaps above its quote gas', () => {
    for (const [chainIdStr, hooks] of Object.entries(HOOK_MIN_GAS_PER_CHAIN)) {
      const allowlist = allowlistFor(chainIdStr);
      for (const [hook, {quoteGasPerCall, swapGasLimit}] of Object.entries(
        hooks
      )) {
        expect(hook, `minimum-gas hook ${hook} on ${chainIdStr}`).toBe(
          hook.toLowerCase()
        );
        expect(
          allowlist.has(hook),
          `minimum-gas hook ${hook} on chain ${chainIdStr} is missing from HOOKS_ADDRESSES_ALLOWLIST`
        ).toBe(true);
        expect(
          Number.isSafeInteger(quoteGasPerCall) && quoteGasPerCall > 0
        ).toBe(true);
        // The swap transaction carries Universal Router and settle overhead on
        // top of the hook's gasleft() floor, which the quote call does not.
        expect(
          Number.isSafeInteger(swapGasLimit) && swapGasLimit > quoteGasPerCall,
          `swapGasLimit for ${hook} on ${chainIdStr}`
        ).toBe(true);
        expect(
          swapGasLimit,
          `swapGasLimit for ${hook} on ${chainIdStr} exceeds the cap`
        ).toBeLessThanOrEqual(MAX_HOOK_MIN_SWAP_GAS_LIMIT);
      }
    }
  });

  describe('getHookMinQuoteGasPerCall', () => {
    // Written out rather than read from the registry, so a changed entry fails here.
    const hookrRootMinimumGas = 8_000_000;

    it('returns the listed minimum for a hook on its chain, in any case', () => {
      expect(
        getHookMinQuoteGasPerCall(ChainId.ROBINHOOD, [HOOKR_ROOT_ON_ROBINHOOD])
      ).toBe(hookrRootMinimumGas);
      expect(
        getHookMinQuoteGasPerCall(ChainId.ROBINHOOD, [
          utils.getAddress(HOOKR_ROOT_ON_ROBINHOOD),
        ])
      ).toBe(hookrRootMinimumGas);
    });

    it('takes the largest listed minimum across a route hook set', () => {
      expect(
        getHookMinQuoteGasPerCall(ChainId.ROBINHOOD, [
          ADDRESS_ZERO,
          HOOKR_ROOT_ON_ROBINHOOD,
          HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD,
        ])
      ).toBe(hookrRootMinimumGas);
    });

    it('is undefined for unlisted hooks, empty routes and other chains', () => {
      expect(
        getHookMinQuoteGasPerCall(ChainId.ROBINHOOD, [ADDRESS_ZERO])
      ).toBeUndefined();
      expect(getHookMinQuoteGasPerCall(ChainId.ROBINHOOD, [])).toBeUndefined();
      expect(
        getHookMinQuoteGasPerCall(ChainId.BASE, [HOOKR_ROOT_ON_ROBINHOOD])
      ).toBeUndefined();
    });
  });

  it('caps the swap floor at the 30M trading accepts', () => {
    // Trading's MAX_ROUTER_MIN_GAS_LIMIT, written out: uniroute can't import it.
    expect(MAX_HOOK_MIN_SWAP_GAS_LIMIT).toBe(30_000_000);
  });

  describe('getHookMinSwapGasLimit', () => {
    // Written out rather than read from the registry, so a changed entry fails here.
    const hookrRootSwapGasLimit = 10_000_000;

    it('returns the listed swap floor for a hook on its chain, in any case', () => {
      expect(
        getHookMinSwapGasLimit(ChainId.ROBINHOOD, [HOOKR_ROOT_ON_ROBINHOOD])
      ).toBe(hookrRootSwapGasLimit);
      expect(
        getHookMinSwapGasLimit(ChainId.ROBINHOOD, [
          utils.getAddress(HOOKR_ROOT_ON_ROBINHOOD),
        ])
      ).toBe(hookrRootSwapGasLimit);
    });

    it('counts only the listed hooks among a route hook set', () => {
      expect(
        getHookMinSwapGasLimit(ChainId.ROBINHOOD, [
          ADDRESS_ZERO,
          HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD,
          HOOKR_ROOT_ON_ROBINHOOD,
        ])
      ).toBe(hookrRootSwapGasLimit);
    });

    it('adds a floor per swap through a listed hook', () => {
      expect(
        getHookMinSwapGasLimit(ChainId.ROBINHOOD, [
          HOOKR_ROOT_ON_ROBINHOOD,
          ADDRESS_ZERO,
          utils.getAddress(HOOKR_ROOT_ON_ROBINHOOD),
        ])
      ).toBe(20_000_000);
      expect(
        getHookMinSwapGasLimit(
          ChainId.ROBINHOOD,
          Array(4).fill(HOOKR_ROOT_ON_ROBINHOOD)
        )
      ).toBe(40_000_000);
    });

    it('is undefined for unlisted hooks, empty routes and other chains', () => {
      expect(
        getHookMinSwapGasLimit(ChainId.ROBINHOOD, [
          ADDRESS_ZERO,
          HOOKR_MODULAR_HOOK_V6_ON_ROBINHOOD,
        ])
      ).toBeUndefined();
      expect(getHookMinSwapGasLimit(ChainId.ROBINHOOD, [])).toBeUndefined();
      expect(
        getHookMinSwapGasLimit(ChainId.BASE, [HOOKR_ROOT_ON_ROBINHOOD])
      ).toBeUndefined();
    });
  });

  it('getTvlBypassHookAddresses unions both registries and is undefined elsewhere', () => {
    const mainnet = getTvlBypassHookAddresses(ChainId.MAINNET);
    for (const hook of Object.keys(
      ZLCA_HOOKS_PER_CHAIN[ChainId.MAINNET] ?? {}
    )) {
      expect(mainnet?.has(hook)).toBe(true);
    }
    const robinhood = getTvlBypassHookAddresses(4663);
    for (const hook of ZERO_MEASURED_TVL_HOOKS_PER_CHAIN[4663] ?? []) {
      expect(robinhood?.has(hook.toLowerCase())).toBe(true);
    }
    expect(getTvlBypassHookAddresses(ChainId.CELO)).toBeUndefined();
  });

  it('bypasses the TVL floor for every WETH wrapper hook', () => {
    const wrapperHooks: Array<[number, string]> = [
      [ChainId.MAINNET, WETH_HOOKS_ADDRESS_ON_MAINNET],
      [ChainId.OPTIMISM, WETH_HOOKS_ADDRESS_ON_OP_MAINNET],
      [ChainId.ARBITRUM_ONE, WETH_HOOKS_ADDRESS_ON_ARBITRUM],
      [ChainId.BASE, WETH_HOOKS_ADDRESS_ON_BASE],
      [ChainId.UNICHAIN, WETH_HOOKS_ADDRESS_ON_UNICHAIN],
      [ChainId.MONAD, WETH_HOOKS_ADDRESS_ON_MONAD],
    ];
    for (const [chainId, hook] of wrapperHooks) {
      expect(
        getTvlBypassHookAddresses(chainId)?.has(hook.toLowerCase()),
        `WETH wrapper hook ${hook} is not TVL-bypass on chain ${chainId}`
      ).toBe(true);
    }
  });
});

describe('getTvlBypassHookAddresses dynamic ZLCA overlay', () => {
  const DYNAMIC_HOOK = '0x00000000000000000000000000000000000000d1';

  afterEach(() => {
    resetDynamicZlcaHooksForTest();
  });

  it('unions dynamic hooks with the static registries', () => {
    setDynamicZlcaHooks(MAINNET, new Map([[DYNAMIC_HOOK, 500_000n]]));
    const hooks = getTvlBypassHookAddresses(MAINNET);
    expect(hooks?.has(DYNAMIC_HOOK)).toBe(true);
    // Static entries are still present.
    for (const hook of Object.keys(ZLCA_HOOKS_PER_CHAIN[MAINNET] ?? {})) {
      expect(hooks?.has(hook)).toBe(true);
    }
  });

  it('returns dynamic-only hooks on chains with no static registry entries', () => {
    expect(getTvlBypassHookAddresses(ChainId.CELO)).toBeUndefined();
    setDynamicZlcaHooks(ChainId.CELO, new Map([[DYNAMIC_HOOK, 500_000n]]));
    expect(getTvlBypassHookAddresses(ChainId.CELO)?.has(DYNAMIC_HOOK)).toBe(
      true
    );
  });
});

describe('getTvlBypassHookAddresses denylist + memoization', () => {
  const DYNAMIC_HOOK = '0x00000000000000000000000000000000000000d2';

  afterEach(() => {
    resetDynamicZlcaHooksForTest();
  });

  it('excludes denylisted dynamic hooks from the admission union', () => {
    const denylist = HOOKS_ADDRESSES_DENYLIST[MAINNET]!;
    denylist.push(DYNAMIC_HOOK);
    try {
      setDynamicZlcaHooks(MAINNET, new Map([[DYNAMIC_HOOK, 500_000n]]));
      expect(getTvlBypassHookAddresses(MAINNET)?.has(DYNAMIC_HOOK)).toBe(false);
      // Static entries unaffected.
      for (const hook of Object.keys(ZLCA_HOOKS_PER_CHAIN[MAINNET] ?? {})) {
        expect(getTvlBypassHookAddresses(MAINNET)?.has(hook)).toBe(true);
      }
    } finally {
      denylist.pop();
    }
  });

  it('memoizes the union per store version (no per-call allocation)', () => {
    setDynamicZlcaHooks(MAINNET, new Map([[DYNAMIC_HOOK, 500_000n]]));
    const first = getTvlBypassHookAddresses(MAINNET);
    expect(getTvlBypassHookAddresses(MAINNET)).toBe(first);
    // Store mutation invalidates the memo.
    setDynamicZlcaHooks(
      MAINNET,
      new Map([['0x00000000000000000000000000000000000000d3', 500_000n]])
    );
    const second = getTvlBypassHookAddresses(MAINNET);
    expect(second).not.toBe(first);
    expect(second?.has(DYNAMIC_HOOK)).toBe(false);
  });
});
