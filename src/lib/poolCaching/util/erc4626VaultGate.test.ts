import {describe, expect, it} from 'vitest';
import {ChainId} from '@uniswap/sdk-core';

import {
  addressFromStorageWord,
  checkVaultFamily,
  EIP1967_ADMIN_SLOT,
  EIP1967_IMPLEMENTATION_SLOT,
  Erc4626VaultFamily,
  Erc4626VaultInspector,
  ResolvedErc4626VaultFamily,
  resolveVaultFamily,
} from './erc4626VaultGate';
import {STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN} from './knownXStockAssets';

const PROXY_CODEHASH =
  '0x22c711b98473b782f9d8863b9033148c180d6d4d8e3e3bce129ff566352500e8';
const IMPLEMENTATION = '0x76c6851ea0b2741eedcbbed240715e8817e85583';
const PROXY_ADMIN = '0x312063009e74142339edc92bcff6cfcfaa958bfa';
const OWNER = '0x259914741a047d5272089b62e80def02dea9e27b';
const PAUSER = '0x2288195350f428b51e2f5200934c1aebee76daa0';
// The xStock the vault wraps — vault.asset(), lowercased (the EWYx underlying).
const ASSET = '0x299c95eb52bfd5bc98d924bce17197b64864589b';

const FAMILY: Erc4626VaultFamily = {
  name: 'xStocks',
  proxyRuntimeCodehash: PROXY_CODEHASH,
  implementations: [IMPLEMENTATION],
  proxyAdmin: PROXY_ADMIN,
  referenceVault: '0x021b40617982074748c81a19d22046cc2548c3be',
  assetSlot: 263n,
  shareSlot: 101n,
};

const RESOLVED_FAMILY: ResolvedErc4626VaultFamily = {
  ...FAMILY,
  owner: OWNER,
  pauser: PAUSER,
};

const HOOK = '0x00000000000000000000000000000000000a2888';
const VAULT = '0x021b40617982074748c81a19d22046cc2548c3be';
const BLOCK = 125_317_999;

const word = (address: string) =>
  `0x${'0'.repeat(24)}${address.slice(2).toLowerCase()}`;

const knownAssets = new Set([ASSET]);
const isKnownAsset = (asset: string) => knownAssets.has(asset.toLowerCase());

interface VaultState {
  codehash: string;
  implementation: string;
  admin: string;
  owner?: string;
  pauser?: string;
  asset?: string;
}

class FakeVaultInspector implements Erc4626VaultInspector {
  failTransport = false;
  readonly blockTags: number[] = [];

  constructor(
    private readonly vaultByHook: Record<string, string | undefined>,
    private readonly stateByVault: Record<string, VaultState>
  ) {}

  async blockNumber(): Promise<number> {
    return BLOCK;
  }

  async vaultOf(hook: string, blockTag: number): Promise<string | undefined> {
    if (this.failTransport) throw new Error('rpc down');
    this.blockTags.push(blockTag);
    return this.vaultByHook[hook];
  }

  async ownerOf(
    address: string,
    blockTag: number
  ): Promise<string | undefined> {
    this.blockTags.push(blockTag);
    return this.state(address).owner;
  }

  async pauserOf(
    address: string,
    blockTag: number
  ): Promise<string | undefined> {
    this.blockTags.push(blockTag);
    return this.state(address).pauser;
  }

  async assetOf(address: string): Promise<string | undefined> {
    return this.state(address).asset;
  }

  async runtimeCodehash(address: string, blockTag: number): Promise<string> {
    this.blockTags.push(blockTag);
    if (this.failTransport) throw new Error('rpc down');
    return this.state(address).codehash;
  }

  async storageAt(
    address: string,
    slot: string,
    blockTag: number
  ): Promise<string> {
    this.blockTags.push(blockTag);
    const state = this.state(address);
    if (slot === EIP1967_IMPLEMENTATION_SLOT) return state.implementation;
    if (slot === EIP1967_ADMIN_SLOT) return state.admin;
    return word('0x0000000000000000000000000000000000000000');
  }

  private state(address: string): VaultState {
    const state = this.stateByVault[address.toLowerCase()];
    if (state === undefined) throw new Error(`no state for ${address}`);
    return state;
  }
}

const xStockVault: VaultState = {
  codehash: PROXY_CODEHASH,
  implementation: word(IMPLEMENTATION),
  admin: word(PROXY_ADMIN),
  // Checksummed, as the chain returns owner()/pauser()/asset().
  owner: '0x259914741A047d5272089b62E80Def02deA9E27B',
  pauser: '0x2288195350F428B51e2F5200934c1aeBEe76DaA0',
  asset: '0x299c95eB52bFD5bC98d924bcE17197b64864589b',
};

const inspectorFor = (state: VaultState) =>
  // Checksummed, as the chain returns it.
  new FakeVaultInspector(
    {[HOOK]: '0x021b40617982074748C81a19d22046CC2548C3bE'},
    {[VAULT]: state}
  );

const check = (inspector: Erc4626VaultInspector) =>
  checkVaultFamily(HOOK, [RESOLVED_FAMILY], inspector, BLOCK, isKnownAsset);

describe('resolveVaultFamily', () => {
  it('reads lowercase roles from the reference at the pinned block', async () => {
    const inspector = inspectorFor(xStockVault);
    expect(await resolveVaultFamily(FAMILY, inspector, BLOCK)).toEqual(
      RESOLVED_FAMILY
    );
    expect(inspector.blockTags).toEqual(Array(5).fill(BLOCK));
  });

  it.each([
    ['codehash', {codehash: `0x${'ab'.repeat(32)}`}],
    [
      'implementation',
      {implementation: word('0x00000000000000000000000000000000000000e1')},
    ],
    ['admin', {admin: word('0x00000000000000000000000000000000000000a0')}],
    ['owner', {owner: undefined}],
    ['pauser', {pauser: undefined}],
  ])('rejects an invalid reference %s', async (_reason, override) => {
    expect(
      await resolveVaultFamily(
        FAMILY,
        inspectorFor({...xStockVault, ...override}),
        BLOCK
      )
    ).toBeUndefined();
  });

  it('propagates a transport error', async () => {
    const inspector = inspectorFor(xStockVault);
    inspector.failTransport = true;
    await expect(resolveVaultFamily(FAMILY, inspector, BLOCK)).rejects.toThrow(
      'rpc down'
    );
  });
});

describe('checkVaultFamily', () => {
  it('admits a vault matching the family and wrapping a known asset', async () => {
    expect(await check(inspectorFor(xStockVault))).toEqual({
      admitted: true,
      vault: VAULT,
      family: 'xStocks',
      asset: ASSET,
      assetSlot: 263n,
      shareSlot: 101n,
    });
  });

  it('pins every read to the block it was given', async () => {
    const inspector = inspectorFor(xStockVault);
    await check(inspector);
    expect(inspector.blockTags.every(tag => tag === BLOCK)).toBe(true);
    expect(inspector.blockTags.length).toBeGreaterThan(0);
  });

  it('rejects a hook without a vault', async () => {
    expect(
      await checkVaultFamily(
        HOOK,
        [RESOLVED_FAMILY],
        new FakeVaultInspector({[HOOK]: undefined}, {}),
        BLOCK,
        isKnownAsset
      )
    ).toEqual({admitted: false, reason: 'no_vault'});
  });

  it('rejects other code that writes the family values into the proxy slots', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        codehash: `0x${'ab'.repeat(32)}`,
      })
    );
    expect(decision).toEqual({
      admitted: false,
      vault: VAULT,
      reason: 'vault_codehash',
    });
  });

  it('rejects a proxy pointed at another implementation', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        implementation: word('0x00000000000000000000000000000000000000e1'),
      })
    );
    expect(decision).toMatchObject({
      admitted: false,
      reason: 'vault_implementation',
    });
  });

  it('rejects a proxy someone else can upgrade', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        admin: word('0x00000000000000000000000000000000000000a0'),
      })
    );
    expect(decision).toMatchObject({admitted: false, reason: 'vault_admin'});
  });

  it('rejects a copycat with a different owner', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        owner: '0x00000000000000000000000000000000000000c0',
      })
    );
    expect(decision).toMatchObject({admitted: false, reason: 'vault_owner'});
  });

  it('rejects a vault with no owner() (a non-standard copycat)', async () => {
    const decision = await check(
      inspectorFor({...xStockVault, owner: undefined})
    );
    expect(decision).toMatchObject({admitted: false, reason: 'vault_owner'});
  });

  it('rejects a copycat that keeps its own pauser', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        pauser: '0x00000000000000000000000000000000000000c1',
      })
    );
    expect(decision).toMatchObject({admitted: false, reason: 'vault_pauser'});
  });

  it('admits the wANTx vault through the static Monad known-asset list', async () => {
    // The vault's on-chain values: same family proxy, implementation, admin
    // and roles as the reference vault, wrapping ANTx (checksummed, as read).
    const wantx = '0xabec6aeab037b77c09a2a99264f9c81a35b02649';
    const antx = '0x909369940f22dc1c143ac78753a33f41597138b1';
    const monadKnownAssets =
      STATIC_KNOWN_XSTOCK_ASSETS_PER_CHAIN[ChainId.MONAD] ?? new Set<string>();
    const inspector = new FakeVaultInspector(
      {[HOOK]: '0xabec6AeAb037b77c09a2a99264F9C81a35B02649'},
      {
        [wantx]: {
          ...xStockVault,
          asset: '0x909369940f22dC1c143aC78753A33f41597138B1',
        },
      }
    );

    expect(
      await checkVaultFamily(HOOK, [RESOLVED_FAMILY], inspector, BLOCK, asset =>
        monadKnownAssets.has(asset.toLowerCase())
      )
    ).toEqual({
      admitted: true,
      vault: wantx,
      family: 'xStocks',
      asset: antx,
      assetSlot: 263n,
      shareSlot: 101n,
    });
  });

  it('rejects a vault with the family roles but an unknown asset', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        asset: '0x00000000000000000000000000000000deadbeef',
      })
    );
    expect(decision).toMatchObject({admitted: false, reason: 'vault_asset'});
  });

  it('rejects a slot word with bits above the address', async () => {
    const decision = await check(
      inspectorFor({
        ...xStockVault,
        implementation: `0x${'00'.repeat(11)}01${IMPLEMENTATION.slice(2)}`,
      })
    );
    expect(decision).toMatchObject({
      admitted: false,
      reason: 'vault_implementation',
    });
  });

  it('propagates transport errors so the deployment is retried', async () => {
    const inspector = inspectorFor(xStockVault);
    inspector.failTransport = true;
    await expect(check(inspector)).rejects.toThrow('rpc down');
  });
});

describe('addressFromStorageWord', () => {
  it('reads a left-padded address and rejects anything else', () => {
    expect(addressFromStorageWord(word(PROXY_ADMIN))).toBe(PROXY_ADMIN);
    expect(addressFromStorageWord(`0x${'ff'.repeat(32)}`)).toBeUndefined();
    expect(addressFromStorageWord('0x1234')).toBeUndefined();
  });
});
