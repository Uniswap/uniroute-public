import {ChainId} from '@uniswap/sdk-core';

import type {Erc4626VaultFamily} from './erc4626VaultGate';
import {
  XSTOCK_BALANCE_SLOT,
  XSTOCK_VAULT_BALANCE_SLOT,
} from './xStockWrapHooks';

// Uniswap's ERC4626WrapperHook factory on Monad (an `AllowlistedFactory`).
export const ERC4626_WRAPPER_HOOK_FACTORY_ON_MONAD =
  '0x33a9b9a7ca2e8744ba946c34fc38a1b34e9197fd';

// A build (`creationCodeHashOf`) of the Monad ERC4626WrapperHookFactory that
// cannot wrap under the SETTLE-first plan: its beforeSwap neither takes nor
// deposits the input, so asset → vault reverts `CurrencyNotSettled` while the
// V4Quoter still quotes it.
export const ERC4626_WRAPPER_HOOK_BUILD_WITHOUT_WRAP_ON_MONAD =
  '0x6d9536034d5af5527f9c82dd2ec3c9b41761c8840f5e2e099722a26ce296c77f';

// The xStocks vaults on Monad: one TransparentUpgradeableProxy bytecode, one
// implementation and one ProxyAdmin across all 1,266 vaults behind the
// static wrap hooks in xStockWrapHooks.ts. The per-vault `owner`/`pauser`
// roles are the same on every vault; the gate reads them from `referenceVault`
// at its pinned block instead of pinning addresses here.
// The balance slots are the same family-wide (263 for every xStock asset, 101
// for every vault share) — see xStockWrapHooks.ts.
export const XSTOCKS_VAULT_FAMILY_ON_MONAD: Erc4626VaultFamily = {
  name: 'xStocks',
  proxyRuntimeCodehash:
    '0x22c711b98473b782f9d8863b9033148c180d6d4d8e3e3bce129ff566352500e8',
  implementations: ['0x76c6851ea0b2741eedcbbed240715e8817e85583'],
  proxyAdmin: '0x312063009e74142339edc92bcff6cfcfaa958bfa',
  referenceVault: '0x021b40617982074748c81a19d22046cc2548c3be',
  assetSlot: XSTOCK_BALANCE_SLOT,
  shareSlot: XSTOCK_VAULT_BALANCE_SLOT,
};

/**
 * Trusted ZLCA hook factories (Uniswap-deployed `AllowlistedFactory`
 * instances — see Uniswap/v4-hooks-public `AllowlistedFactory.sol`).
 *
 * Each factory is a CREATE2 deployer restricted to an immutable allowlist of
 * creation-code hashes, so every address in its `allDeployments` array is a
 * known hook implementation. Hooks enumerated from a factory listed here are
 * auto-admitted to routing as ZLCA hooks (same treatment as
 * `ZLCA_HOOKS_PER_CHAIN` entries — TVL bypass, force-select, per-hop gas
 * overhead) without a per-hook registry PR. See `dynamicZlcaHooks.ts`.
 *
 * Trust model: never trust a hook's `factory()` getter (it is just
 * `msg.sender` at construction) — provenance comes exclusively from
 * enumerating the factories in THIS registry. Factory registration attests
 * bytecode provenance, not operator trustworthiness (deployment through the
 * factory is permissionless); `HOOKS_ADDRESSES_DENYLIST` remains the
 * per-hook kill switch and always wins.
 */
export interface TrustedZlcaHookFactory {
  /** MUST be lowercase (enforced by trustedZlcaHookFactories.test.ts). */
  factoryAddress: string;
  /** For logs only — never a metric tag. */
  name: string;
  /**
   * Per-hop gas overhead (gas units) inherited by every hook this factory
   * deploys — same semantics/calibration guidance as the
   * `ZLCA_HOOKS_PER_CHAIN` entries' `gasOverheadPerHop` (see that doc
   * comment): erring high is safe, a shortfall reverts user swaps.
   */
  gasOverheadPerHop: bigint;
  /**
   * Inherited by every hook this factory deploys: same meaning as the
   * `ZLCA_HOOKS_PER_CHAIN` flag. Set it for factories whose hooks take the
   * swap input out of the PoolManager inside `beforeSwap` (ERC-4626 wrap
   * hooks). Such routes are exact-input only (exact-output routes through
   * them are dropped) and are encoded SETTLE then SWAP. Without per-token
   * `poolManagerBalanceSlots` (static, or inherited from the admitted vault
   * of a `vaultFamilies` factory's hook), a quote through one of these hooks
   * only succeeds when the PoolManager already holds the input; otherwise
   * the quote reverts and the route is not served. The amount quote is never
   * wrong for lack of slots, but the `sqrtPriceFromQuoter` probe (always
   * token0 in) can fail the same way, which leaves the pool on its
   * placeholder slot0 and the response's `priceImpact` wrong.
   */
  settleBeforeSwap?: boolean;
  /**
   * Inherited by every hook this factory deploys: same meaning as the
   * `ZLCA_HOOKS_PER_CHAIN` flag (the pool's slot0 is a placeholder, so the
   * pool price comes from the V4Quoter).
   */
  sqrtPriceFromQuoter?: boolean;
  /**
   * For factories whose deployer picks the wrapped ERC-4626 vault: a
   * deployment is admitted only when its hook's `vault()` is an instance of
   * one of these families (see `erc4626VaultGate.ts`) and wraps a known
   * xStock asset (`knownXStockAssets.ts`). An admitted hook inherits the
   * vault's per-token `poolManagerBalanceSlots`. Role and unknown-asset
   * rejections are re-checked on later refreshes
   * (`FactoryHookEnumeratorOptions.maxDeferredRechecks`); every other
   * rejection is final, logged and counted.
   */
  vaultFamilies?: readonly Erc4626VaultFamily[];
  /**
   * Builds this factory deploys that are never admitted: a deployment whose
   * `creationCodeHashOf` is listed is rejected (`excluded_creation_code`).
   * When set, a deployment whose hash the factory does not answer is
   * rejected too (`creation_code_unreadable`). Lowercase.
   */
  excludedCreationCodeHashes?: readonly string[];
}

// Intersected with Record<number, ...> (matching ZLCA_HOOKS_PER_CHAIN's
// shape) so this can be indexed by both @uniswap/sdk-core's ChainId and the
// numerically-overlapping ChainId enum in lib/config.ts.
export const TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN: Partial<
  Record<ChainId, TrustedZlcaHookFactory[]>
> &
  Record<number, TrustedZlcaHookFactory[]> = {
  [ChainId.MONAD]: [
    {
      factoryAddress: ERC4626_WRAPPER_HOOK_FACTORY_ON_MONAD,
      name: 'ERC4626WrapperHookFactory',
      // Same treatment as the statically listed xStock wrap hooks
      // (XSTOCK_VAULT_WRAP_ZLCA_CONFIG in hooksAddressesAllowlist.ts), except
      // the gas: a hop through this factory's hooks costs 281k-326k more than
      // a hookless V4 hop (V4Quoter on Monad).
      gasOverheadPerHop: 500_000n,
      settleBeforeSwap: true,
      sqrtPriceFromQuoter: true,
      vaultFamilies: [XSTOCKS_VAULT_FAMILY_ON_MONAD],
      excludedCreationCodeHashes: [
        ERC4626_WRAPPER_HOOK_BUILD_WITHOUT_WRAP_ON_MONAD,
      ],
    },
  ],
};

/** Chains with at least one trusted factory configured. */
export function getTrustedZlcaFactoryChainIds(): number[] {
  return Object.entries(TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN)
    .filter(([, factories]) => factories.length > 0)
    .map(([chainIdStr]) => Number(chainIdStr));
}
