/**
 * Process-wide store of dynamically discovered ZLCA hooks — the runtime
 * overlay to the static `ZLCA_HOOKS_PER_CHAIN` registry: hook -> per-hop gas
 * overhead, plus the `settleBeforeSwap` / `sqrtPriceFromQuoter` flags the
 * hook inherits from its factory and, for a vault-gated factory's hook, the
 * per-token `poolManagerBalanceSlots` of its admitted vault. Populated by
 * `DynamicZlcaHooksRefresher` from on-chain
 * enumeration of the factories in `TRUSTED_ZLCA_HOOK_FACTORIES_PER_CHAIN`;
 * consumed (static ∪ dynamic) by `getTvlBypassHookAddresses`,
 * `zlcaHookGasAdjustment`, `isZlcaHookSettleBeforeSwap`,
 * `isZlcaHookPricedFromQuoter` and `getSettleBeforeSwapHooks`. Static
 * entries win on conflict.
 *
 * Denylisted hooks are deliberately KEPT here: the denylist gates admission
 * (`getTvlBypassHookAddresses`, `v4HooksPoolsFiltering`), never gas
 * calibration. A freshly denylisted hook's pools keep being served from the
 * pair cache until its TTL expires, and dropping its gas overhead
 * during that window would under-gas exactly the swaps we are trying to stop
 * (the estimate becomes the tx gas limit downstream — a shortfall reverts).
 *
 * Data is per-process and ephemeral (empty until a refresher runs; empty =
 * feature inactive). Node's module cache makes this a single shared Map for
 * every importer in the process.
 */
const store = new Map<number, ReadonlyMap<string, bigint>>();

/** Per-hook options a factory-discovered hook inherits from its factory. */
export interface DynamicZlcaHookFlags {
  settleBeforeSwap: boolean;
  sqrtPriceFromQuoter: boolean;
  /**
   * `balanceOf` mapping slot of each pool currency, keyed by the lowercased
   * currency — the dynamic equivalent of `ZlcaHookConfig.poolManagerBalanceSlots`
   * (a settle-before-swap hook's quote funds the PoolManager with these). For
   * a vault-gated factory hook these come from the admitted vault: the hook's
   * `vault()` (share token) at the family's `shareSlot` and its `asset()` at
   * the family's `assetSlot`. Absent for hooks whose factory carries no vault
   * family. Static config wins (`getZlcaPoolManagerBalanceSlots`).
   */
  poolManagerBalanceSlots?: Readonly<Record<string, bigint>>;
}

const flagStore = new Map<number, ReadonlyMap<string, DynamicZlcaHookFlags>>();
// Bumped on every mutation so read-side unions (getTvlBypassHookAddresses)
// can memoize per version instead of re-allocating on the hot path.
let storeVersion = 0;

/**
 * Replace the dynamic ZLCA hook set for a chain. Keys are lowercased.
 * `flags` (optional) carries the options each hook inherits from its
 * factory; a hook missing from it has every flag off.
 */
export function setDynamicZlcaHooks(
  chainId: number,
  hooks: ReadonlyMap<string, bigint>,
  flags?: ReadonlyMap<string, DynamicZlcaHookFlags>
): void {
  const normalized = new Map<string, bigint>();
  for (const [hook, gasOverheadPerHop] of hooks) {
    normalized.set(hook.toLowerCase(), gasOverheadPerHop);
  }
  const normalizedFlags = new Map<string, DynamicZlcaHookFlags>();
  for (const [hook, hookFlags] of flags ?? []) {
    const hookLower = hook.toLowerCase();
    if (normalized.has(hookLower)) normalizedFlags.set(hookLower, hookFlags);
  }
  store.set(chainId, normalized);
  flagStore.set(chainId, normalizedFlags);
  storeVersion += 1;
}

/** The factory-inherited flags of a dynamic ZLCA hook, if it is one. */
export function getDynamicZlcaHookFlags(
  chainId: number,
  hook: string
): DynamicZlcaHookFlags | undefined {
  return flagStore.get(chainId)?.get(hook.toLowerCase());
}

/** The lowercased dynamic ZLCA hooks on `chainId` flagged `settleBeforeSwap`. */
export function getDynamicSettleBeforeSwapHooks(chainId: number): string[] {
  return [...(flagStore.get(chainId) ?? [])]
    .filter(([, hookFlags]) => hookFlags.settleBeforeSwap)
    .map(([hook]) => hook);
}

/**
 * Dynamic hooks for a chain (lowercased → per-hop gas overhead), if any.
 * Includes denylisted hooks (see module doc) — admission-facing consumers
 * must apply `HOOKS_ADDRESSES_DENYLIST` themselves.
 */
export function getDynamicZlcaHooks(
  chainId: number
): ReadonlyMap<string, bigint> | undefined {
  const hooks = store.get(chainId);
  return hooks && hooks.size > 0 ? hooks : undefined;
}

/** Monotonic version of the store; changes whenever the contents change. */
export function getDynamicZlcaHooksVersion(): number {
  return storeVersion;
}

export function resetDynamicZlcaHooksForTest(): void {
  store.clear();
  flagStore.clear();
  storeVersion += 1;
}
