import {describe, it, expect} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';
import {
  TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN,
  XSTOCKS_VAULT_FAMILY_ON_MONAD,
} from './trustedZlcaHookFactories';
import {XSTOCK_WRAP_HOOKS_ON_MONAD} from './xStockWrapHooks';

// Mirrors the hooksAddressesAllowlist.test.ts registry-hygiene checks:
// lowercase addresses are load-bearing (the enumerator and dynamic store key
// by lowercased addresses) and a zero/negative overhead would under-estimate
// gas and revert user swaps (see ZLCA_HOOKS_PER_CHAIN doc comment).
describe('TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN hygiene', () => {
  it('every factory address is lowercase and every overhead is positive', () => {
    for (const [chainIdStr, factories] of Object.entries(
      TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
    )) {
      for (const factory of factories) {
        expect(
          factory.factoryAddress,
          `factory ${factory.name} on chain ${chainIdStr}`
        ).toBe(factory.factoryAddress.toLowerCase());
        expect(
          factory.factoryAddress,
          `factory ${factory.name} on chain ${chainIdStr}`
        ).toMatch(/^0x[0-9a-f]{40}$/);
        expect(
          factory.gasOverheadPerHop > 0n,
          `factory ${factory.name} on chain ${chainIdStr} must declare a positive gasOverheadPerHop`
        ).toBe(true);
      }
    }
  });

  it('no factory is listed twice on a chain', () => {
    for (const factories of Object.values(
      TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
    )) {
      const addresses = factories.map(factory => factory.factoryAddress);
      expect(new Set(addresses).size).toBe(addresses.length);
    }
  });

  it('every excluded creation-code hash is a lowercase 32-byte hash', () => {
    for (const factories of Object.values(
      TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
    )) {
      for (const factory of factories) {
        for (const hash of factory.excludedCreationCodeHashes ?? []) {
          expect(hash, `factory ${factory.name}`).toMatch(/^0x[0-9a-f]{64}$/);
        }
      }
    }
  });

  it('every vault family value is lowercase', () => {
    for (const factories of Object.values(
      TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN
    )) {
      for (const family of factories.flatMap(
        factory => factory.vaultFamilies ?? []
      )) {
        for (const value of [
          family.proxyRuntimeCodehash,
          family.proxyAdmin,
          family.referenceVault,
          ...family.implementations,
        ]) {
          expect(value, `vault family ${family.name}`).toBe(
            value.toLowerCase()
          );
        }
        expect(
          family.assetSlot > 0n,
          `vault family ${family.name} assetSlot`
        ).toBe(true);
        expect(
          family.shareSlot > 0n,
          `vault family ${family.name} shareSlot`
        ).toBe(true);
      }
    }
  });
});

// Literal values on purpose: importing the constants would let a typo in
// them pass.
describe('Monad ERC4626WrapperHook factory', () => {
  it('uses a statically listed wrap hook vault as its reference', () => {
    expect(
      XSTOCK_WRAP_HOOKS_ON_MONAD.some(
        hook =>
          hook.wrapper.toLowerCase() ===
          XSTOCKS_VAULT_FAMILY_ON_MONAD.referenceVault
      )
    ).toBe(true);
  });
  it('is trusted with the xStock wrap-hook treatment, gated on xStocks vaults', () => {
    expect(TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN[ChainId.MONAD]).toEqual([
      {
        factoryAddress: '0x33a9b9a7ca2e8744ba946c34fc38a1b34e9197fd',
        name: 'ERC4626WrapperHookFactory',
        gasOverheadPerHop: 250_000n,
        settleBeforeSwap: true,
        sqrtPriceFromQuoter: true,
        vaultFamilies: [
          {
            name: 'xStocks',
            proxyRuntimeCodehash:
              '0x22c711b98473b782f9d8863b9033148c180d6d4d8e3e3bce129ff566352500e8',
            implementations: ['0x76c6851ea0b2741eedcbbed240715e8817e85583'],
            proxyAdmin: '0x312063009e74142339edc92bcff6cfcfaa958bfa',
            referenceVault: '0x021b40617982074748c81a19d22046cc2548c3be',
            assetSlot: 263n,
            shareSlot: 101n,
          },
        ],
        excludedCreationCodeHashes: [
          '0x6d9536034d5af5527f9c82dd2ec3c9b41761c8840f5e2e099722a26ce296c77f',
        ],
      },
    ]);
  });
});
