/**
 * Admission gate for hooks from a trusted factory whose deployer picks the
 * wrapped vault (ERC4626WrapperHook through a permissionless
 * `AllowlistedFactory`). The factory attests the hook's bytecode; this
 * attests the vault the hook calls on every swap.
 *
 * A vault is admitted when it is an instance of a known vault family AND
 * wraps a known asset:
 *  - its runtime bytecode hash is the family's proxy bytecode. Without this,
 *    a contract could write the family's values into the EIP-1967 slots and
 *    still run its own code;
 *  - its EIP-1967 implementation slot is one of the family's implementations;
 *  - its EIP-1967 admin slot is the family's ProxyAdmin, so only the family's
 *    operator can upgrade it later;
 *  - its `owner()` and `pauser()` match the family's reference vault, read at
 *    the same pinned block. These per-vault roles live in each proxy's
 *    storage, not in the implementation or the ProxyAdmin, so a copycat
 *    proxy pointed at the family's implementation and admin still
 *    carries roles its deployer set at `initialize`. A deployer that keeps
 *    itself pauser can pause the vault between the quote and execution, so the
 *    quote is honest but the user's swap reverts; requiring the family's
 *    pauser (and owner, which can `setPauser`) removes that control;
 *  - its `asset()` is a known xStock (the `isKnownAsset` predicate: the
 *    static xStock list unioned with the xStocks assets registry's active
 *    assets, see knownXStockAssets.ts). `eth_call` reads cannot prove that
 *    xStocks deployed a vault, so without this a deployer could set the
 *    family's roles and still wrap an asset of its own choice; each admitted
 *    hook gets TVL bypass and force-select and its share token's top pools
 *    become intermediaries, so the known-asset requirement is also what bounds
 *    the per-quote fan-out to the real xStock set.
 * Every contract in the swap path then runs the family's code under the
 * family's roles, wrapping a known asset.
 *
 * Checked when the enumerator first reads a deployment. A rejection for
 * `vault_owner`, `vault_pauser` or `vault_asset` is deferred and re-checked:
 * role rotation can reach vaults at different times, and an asset can be
 * listed after its hook is deployed. A role-mismatch copycat is re-checked
 * up to the budget before final rejection. At most `maxReadsPerRefresh`
 * deferred hooks per factory are each re-checked at most
 * `maxDeferredRechecks` times. A vault that passes can only change
 * implementation through the family's ProxyAdmin. All reads are pinned to
 * one block (`blockTag`) so a lagging replica cannot make two of them
 * disagree and permanently reject a real hook.
 *
 * When the family upgrades its implementation, a new vault on the new
 * implementation is rejected final (`vault_implementation`) until the family
 * lists it. If the reference vault is upgraded too, it no longer matches the
 * family, so the whole factory is skipped with its cursor and re-check queue
 * kept until the family lists the new implementation. Both fail closed.
 */

export const EIP1967_IMPLEMENTATION_SLOT =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_ADMIN_SLOT =
  '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';

export interface Erc4626VaultFamily {
  /** For logs only. */
  name: string;
  /** keccak256 of the vault proxy's runtime bytecode. Lowercase. */
  proxyRuntimeCodehash: string;
  /** Accepted EIP-1967 implementations. Lowercase. */
  implementations: readonly string[];
  /** The EIP-1967 admin (the family's ProxyAdmin). Lowercase. */
  proxyAdmin: string;
  /**
   * A vault known to be in the family. The gate reads the family's `owner()`
   * and `pauser()` from this vault at its pinned block, so a rotation of every
   * vault's roles needs no code change. Lowercase.
   */
  referenceVault: string;
  /**
   * Storage slot of the wrapped asset's `balanceOf` mapping — the slot the
   * admitted hook inherits for its `asset()` (the xStock) so quotes can fund
   * the PoolManager. Same value for every vault in the family.
   */
  assetSlot: bigint;
  /**
   * Storage slot of the vault share token's `balanceOf` mapping — inherited
   * for the hook's `vault()` (the ERC-4626 share token). Same value for every
   * vault in the family.
   */
  shareSlot: bigint;
}

export type ResolvedErc4626VaultFamily = Erc4626VaultFamily & {
  /** The reference vault's `owner()`. Lowercase. */
  owner: string;
  /** The reference vault's `pauser()`. Lowercase. */
  pauser: string;
};

/** On-chain reads the gate needs, all pinned to one block. */
export interface Erc4626VaultInspector {
  /** The block every gate read for one enumeration is pinned to. */
  blockNumber(): Promise<number>;
  /**
   * The hook's `vault()`, or `undefined` when the call reverts (a deployment
   * that is not an ERC-4626 wrapper hook). Transport errors throw.
   */
  vaultOf(hook: string, blockTag: number): Promise<string | undefined>;
  /** The vault's `owner()`, or `undefined` when the call reverts. */
  ownerOf(vault: string, blockTag: number): Promise<string | undefined>;
  /** The vault's `pauser()`, or `undefined` when the call reverts. */
  pauserOf(vault: string, blockTag: number): Promise<string | undefined>;
  /** The vault's `asset()`, or `undefined` when the call reverts. */
  assetOf(vault: string, blockTag: number): Promise<string | undefined>;
  /** keccak256 of the address's runtime bytecode. */
  runtimeCodehash(address: string, blockTag: number): Promise<string>;
  /** The raw 32-byte storage word at `slot`. */
  storageAt(address: string, slot: string, blockTag: number): Promise<string>;
}

export type VaultGateRejection =
  | 'no_vault'
  | 'vault_codehash'
  | 'vault_implementation'
  | 'vault_admin'
  | 'vault_owner'
  | 'vault_pauser'
  | 'vault_asset';

export interface AdmittedVault {
  admitted: true;
  /** The hook's `vault()` (the ERC-4626 share token). Lowercase. */
  vault: string;
  family: string;
  /** The vault's `asset()` (the wrapped xStock). Lowercase. */
  asset: string;
  /** The family's `assetSlot`, for the hook's inherited balance slots. */
  assetSlot: bigint;
  /** The family's `shareSlot`, for the hook's inherited balance slots. */
  shareSlot: bigint;
}

export type VaultGateDecision =
  | AdmittedVault
  | {admitted: false; vault?: string; reason: VaultGateRejection};

const ADDRESS_WORD = /^0x0{24}([0-9a-f]{40})$/;

/** The address held in a 32-byte storage word, if the word is one. */
export function addressFromStorageWord(word: string): string | undefined {
  const match = ADDRESS_WORD.exec(word.toLowerCase());
  return match ? `0x${match[1]}` : undefined;
}

/** Resolve the family's identity and roles from its reference vault. */
export async function resolveVaultFamily(
  family: Erc4626VaultFamily,
  inspector: Erc4626VaultInspector,
  blockTag: number
): Promise<ResolvedErc4626VaultFamily | undefined> {
  const [codehash, implementationWord, adminWord, owner, pauser] =
    await Promise.all([
      inspector.runtimeCodehash(family.referenceVault, blockTag),
      inspector.storageAt(
        family.referenceVault,
        EIP1967_IMPLEMENTATION_SLOT,
        blockTag
      ),
      inspector.storageAt(family.referenceVault, EIP1967_ADMIN_SLOT, blockTag),
      inspector.ownerOf(family.referenceVault, blockTag),
      inspector.pauserOf(family.referenceVault, blockTag),
    ]);
  const implementation = addressFromStorageWord(implementationWord);
  const admin = addressFromStorageWord(adminWord);
  if (
    codehash.toLowerCase() !== family.proxyRuntimeCodehash.toLowerCase() ||
    !family.implementations.some(
      accepted => accepted.toLowerCase() === implementation
    ) ||
    admin !== family.proxyAdmin.toLowerCase() ||
    owner === undefined ||
    pauser === undefined
  ) {
    return undefined;
  }
  return {...family, owner: owner.toLowerCase(), pauser: pauser.toLowerCase()};
}

/**
 * Admits `hook` when its vault is an instance of one of `families` and wraps
 * a known asset (`isKnownAsset`). All reads are pinned to `blockTag`.
 * Transport errors propagate so the caller retries the deployment later.
 */
export async function checkVaultFamily(
  hook: string,
  families: readonly ResolvedErc4626VaultFamily[],
  inspector: Erc4626VaultInspector,
  blockTag: number,
  isKnownAsset: (asset: string) => boolean
): Promise<VaultGateDecision> {
  const vaultRaw = await inspector.vaultOf(hook, blockTag);
  if (vaultRaw === undefined) return {admitted: false, reason: 'no_vault'};
  const vault = vaultRaw.toLowerCase();

  const [
    codehash,
    implementationWord,
    adminWord,
    ownerRaw,
    pauserRaw,
    assetRaw,
  ] = await Promise.all([
    inspector.runtimeCodehash(vault, blockTag),
    inspector.storageAt(vault, EIP1967_IMPLEMENTATION_SLOT, blockTag),
    inspector.storageAt(vault, EIP1967_ADMIN_SLOT, blockTag),
    inspector.ownerOf(vault, blockTag),
    inspector.pauserOf(vault, blockTag),
    inspector.assetOf(vault, blockTag),
  ]);
  const implementation = addressFromStorageWord(implementationWord);
  const admin = addressFromStorageWord(adminWord);

  const byCodehash = families.filter(
    family =>
      family.proxyRuntimeCodehash.toLowerCase() === codehash.toLowerCase()
  );
  if (byCodehash.length === 0) {
    return {admitted: false, vault, reason: 'vault_codehash'};
  }
  const byImplementation = byCodehash.filter(family =>
    family.implementations.some(
      accepted => accepted.toLowerCase() === implementation
    )
  );
  if (byImplementation.length === 0) {
    return {admitted: false, vault, reason: 'vault_implementation'};
  }
  const family = byImplementation.find(
    candidate => candidate.proxyAdmin.toLowerCase() === admin
  );
  if (family === undefined) {
    return {admitted: false, vault, reason: 'vault_admin'};
  }
  if (ownerRaw === undefined || ownerRaw.toLowerCase() !== family.owner) {
    return {admitted: false, vault, reason: 'vault_owner'};
  }
  if (pauserRaw === undefined || pauserRaw.toLowerCase() !== family.pauser) {
    return {admitted: false, vault, reason: 'vault_pauser'};
  }
  if (assetRaw === undefined || !isKnownAsset(assetRaw.toLowerCase())) {
    return {admitted: false, vault, reason: 'vault_asset'};
  }
  return {
    admitted: true,
    vault,
    family: family.name,
    asset: assetRaw.toLowerCase(),
    assetSlot: family.assetSlot,
    shareSlot: family.shareSlot,
  };
}
