import {ChainId} from '@uniswap/sdk-core';

import {XSTOCK_WRAP_HOOKS_ON_MONAD} from './xStockWrapHooks';

/** Resolves the lowercased known xStock assets for one chain. */
export type KnownAssetsForChain = (
  chainId: number
) => Promise<ReadonlySet<string>>;

/** What `KnownXStockAssets` reads from the xStocks assets registry. */
export interface ActiveXStockAssetsSource {
  getActiveXStockAssets(chainId: number): Promise<ReadonlySet<string>>;
}

/**
 * xStock assets on Monad that have no static wrap hook. Unlike an
 * `XSTOCK_WRAP_HOOKS_ON_MONAD` entry, an address here lists no hook and is
 * not in the static allowlist or `ZLCA_HOOKS_PER_CHAIN`: its hooks route only
 * once the vault gate admits them from a trusted factory. Lowercase.
 */
export const XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD: readonly string[] = [
  '0x909369940f22dc1c143ac78753a33f41597138b1', // ANTx
];

/**
 * The xStock assets listed in code, per chain, lowercased: the `underlying`
 * of every static wrap hook plus the assets listed without one. Listing a new
 * ticker is one address in `XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD`, not
 * one hook — the vault gate then admits the factory hook that wraps it.
 */
export const STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN: Partial<
  Record<number, ReadonlySet<string>>
> = {
  [ChainId.MONAD]: new Set(
    [
      ...XSTOCK_WRAP_HOOKS_ON_MONAD.map(hook => hook.underlying),
      ...XSTOCK_ASSETS_WITHOUT_STATIC_HOOK_ON_MONAD,
    ].map(asset => asset.toLowerCase())
  ),
};

/**
 * The known xStock assets of a chain: the static list unioned with the
 * active entries of the xStocks assets registry — their `xStock` field only,
 * so a wxStock share token, a hook address or a retired asset never counts as
 * known. The static list keeps the set populated on a chain the registry
 * writer does not cover; where it does, the registry extends the set without
 * a deploy. A registry read failure retains its last-known-good entries, so
 * this never throws for it.
 */
export class KnownXStockAssets {
  constructor(
    private readonly staticAssetsByChain: Partial<
      Record<number, ReadonlySet<string>>
    >,
    private readonly registry: ActiveXStockAssetsSource
  ) {}

  async forChain(chainId: number): Promise<ReadonlySet<string>> {
    const known = new Set(this.staticAssetsByChain[chainId] ?? []);
    for (const asset of await this.registry.getActiveXStockAssets(chainId)) {
      known.add(asset.toLowerCase());
    }
    return known;
  }
}
