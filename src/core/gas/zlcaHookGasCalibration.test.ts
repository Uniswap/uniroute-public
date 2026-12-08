import {describe, it, expect, afterEach} from 'vitest';
import {zlcaHookGasAdjustment} from './zlcaHookGasCalibration';
import {
  setDynamicZlcaHooks,
  resetDynamicZlcaHooksForTest,
} from '../../lib/poolCaching/util/dynamicZlcaHooks';
import {ChainId} from '../../lib/config';
import {V2Pool} from '../../models/pool/V2Pool';
import {V4Pool} from '../../models/pool/V4Pool';
import {Address} from '../../models/address/Address';
import {
  LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
  LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
  DUALPOOL_HOOK_ON_MAINNET,
  ETORO_TOKENIZED_EQUITIES_RFQ_ON_MAINNET,
  GUIDESTAR_STABLE_STABLE_HOOK_ON_MAINNET,
  VOLATILE_PAIR_HOOK_ON_MAINNET,
  FLETH_HOOK_ON_MAINNET,
  USDD_PSM_HOOK_ON_MAINNET,
  FEW_V2_SHELL_HOOK_ON_MAINNET,
  FEW_V2_SHELL_HOOK_ON_MAINNET_2,
  LOOPER_ORIGIN_ARM_HOOK_ON_MAINNET,
  CURVE_STABLE_NG_AGGREGATOR_ON_MAINNET,
  GUIDESTAR_STABLE_STABLE_HOOK_ON_ARBITRUM,
} from '../../lib/poolCaching/util/hooksAddressesAllowlist';

// Registry values asserted explicitly so a registry edit shows up here.
const LITEPSM_USDS_OVERHEAD = 300_000n;
const LITEPSM_DAI_OVERHEAD = 150_000n;
const DUALPOOL_OVERHEAD = 3_000_000n;

const UNREGISTERED_HOOK_ADDR = '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
const NO_HOOK_ADDR = '0x0000000000000000000000000000000000000000';

const token0 = new Address('0x1000000000000000000000000000000000000000');
const token1 = new Address('0x2000000000000000000000000000000000000000');

const FAKE_POOL_ID_A = '0xaaa0000000000000000000000000000000000000';
const FAKE_POOL_ID_B = '0xbbb0000000000000000000000000000000000000';

function makeV4Pool(hooks: string, poolId: string): V4Pool {
  return new V4Pool(
    token0,
    token1,
    0,
    1,
    hooks,
    BigInt(0),
    poolId,
    BigInt(1000),
    BigInt(0)
  );
}

function makeV2Pool(): V2Pool {
  return new V2Pool(
    token0,
    token1,
    new Address('0x1234567890123456789012345678901234567890'),
    BigInt(1000),
    BigInt(1000)
  );
}

describe('zlcaHookGasAdjustment', () => {
  it('returns 0n for empty path', () => {
    expect(zlcaHookGasAdjustment([], ChainId.MAINNET, 'osaka')).toBe(0n);
  });

  it('returns 0n for V2-only route', () => {
    expect(
      zlcaHookGasAdjustment([makeV2Pool()], ChainId.MAINNET, 'osaka')
    ).toBe(0n);
  });

  it('returns 0n for V4 pool with no hooks (zero address)', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(NO_HOOK_ADDR, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(0n);
  });

  it('returns 0n for V4 pool with a non-ZLCA hook', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(UNREGISTERED_HOOK_ADDR, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(0n);
  });

  it('returns the overhead for a LitePSM USDS hook leg on mainnet', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(LITEPSM_USDS_OVERHEAD);
  });

  it('returns the overhead for a LitePSM DAI hook leg on mainnet', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(LITEPSM_DAI_OVERHEAD);
  });

  it('returns the dualpool overhead for a dualpool hook leg on mainnet', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(DUALPOOL_HOOK_ON_MAINNET, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(DUALPOOL_OVERHEAD);
  });

  it('returns 0n when a registered mainnet hook appears on a chain with no ZLCA hooks', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A)],
        ChainId.ARBITRUM,
        'osaka'
      )
    ).toBe(0n);
  });

  it('sums per-leg overhead across a route with two ZLCA-hook legs', () => {
    expect(
      zlcaHookGasAdjustment(
        [
          makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A),
          makeV4Pool(LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET, FAKE_POOL_ID_B),
        ],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(LITEPSM_USDS_OVERHEAD + LITEPSM_DAI_OVERHEAD);
  });

  it('sums distinct per-hook overheads across a LitePSM leg and a dualpool leg', () => {
    expect(
      zlcaHookGasAdjustment(
        [
          makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A),
          makeV4Pool(DUALPOOL_HOOK_ON_MAINNET, FAKE_POOL_ID_B),
        ],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(LITEPSM_USDS_OVERHEAD + DUALPOOL_OVERHEAD);
  });

  it('only counts ZLCA legs in a mixed route (V2 + ZLCA hook + non-ZLCA hook)', () => {
    expect(
      zlcaHookGasAdjustment(
        [
          makeV2Pool(),
          makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A),
          makeV4Pool(UNREGISTERED_HOOK_ADDR, FAKE_POOL_ID_B),
        ],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(LITEPSM_USDS_OVERHEAD);
  });

  it('matches lookup regardless of hook-address case', () => {
    const checksummed = zlcaHookGasAdjustment(
      [
        makeV4Pool(
          '0x958A0904940f744f8c6b72c043CeeE3EA34AE888',
          FAKE_POOL_ID_A
        ),
      ],
      ChainId.MAINNET,
      'osaka'
    );
    expect(checksummed).toBe(LITEPSM_USDS_OVERHEAD);
  });
});

describe('zlcaHookGasAdjustment dynamic ZLCA fallback', () => {
  const DYNAMIC_HOOK = '0x00000000000000000000000000000000000000d1';
  const DYNAMIC_OVERHEAD = 750_000n;

  afterEach(() => {
    resetDynamicZlcaHooksForTest();
  });

  it('falls back to the dynamic store when the static registry misses', () => {
    setDynamicZlcaHooks(
      ChainId.MAINNET,
      new Map([[DYNAMIC_HOOK, DYNAMIC_OVERHEAD]])
    );
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(DYNAMIC_HOOK, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(DYNAMIC_OVERHEAD);
  });

  it('static registry wins over a dynamic entry for the same hook', () => {
    setDynamicZlcaHooks(
      ChainId.MAINNET,
      new Map([[DUALPOOL_HOOK_ON_MAINNET, 1n]])
    );
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(DUALPOOL_HOOK_ON_MAINNET, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(DUALPOOL_OVERHEAD);
  });

  it('works on chains with no static ZLCA registry at all', () => {
    setDynamicZlcaHooks(
      ChainId.ARBITRUM,
      new Map([[DYNAMIC_HOOK, DYNAMIC_OVERHEAD]])
    );
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(DYNAMIC_HOOK, FAKE_POOL_ID_A)],
        ChainId.ARBITRUM,
        'osaka'
      )
    ).toBe(DYNAMIC_OVERHEAD);
  });

  it('still returns 0n for unregistered hooks', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(UNREGISTERED_HOOK_ADDR, FAKE_POOL_ID_A)],
        ChainId.MAINNET,
        'osaka'
      )
    ).toBe(0n);
  });
});

describe('zlcaHookGasAdjustment for denylisted dynamic hooks', () => {
  const DENYLISTED_HOOK = '0x00000000000000000000000000000000000000d9';

  afterEach(() => {
    resetDynamicZlcaHooksForTest();
  });

  it('keeps the overhead for a denylisted hook (denylist gates admission, not gas)', async () => {
    // Routes through a freshly denylisted hook keep serving from caches until
    // TTL — their gas must stay calibrated or those swaps under-gas and revert.
    const {HOOKS_ADDRESSES_DENYLIST} =
      await import('../../lib/poolCaching/util/hooksAddressesDenylist');
    const denylist = HOOKS_ADDRESSES_DENYLIST[1]!;
    denylist.push(DENYLISTED_HOOK);
    try {
      setDynamicZlcaHooks(1, new Map([[DENYLISTED_HOOK, 750_000n]]));
      expect(
        zlcaHookGasAdjustment(
          [makeV4Pool(DENYLISTED_HOOK, FAKE_POOL_ID_A)],
          ChainId.MAINNET,
          'osaka'
        )
      ).toBe(750_000n);
    } finally {
      denylist.pop();
    }
  });
});

describe('zlcaHookGasAdjustment gas regime', () => {
  // Measured values, asserted explicitly so a registry edit shows up here.
  const MAINNET_OVERHEADS: [string, string, bigint, bigint][] = [
    [
      'LitePSM USDS',
      LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
      300_000n,
      340_000n,
    ],
    ['LitePSM DAI', LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET, 150_000n, 140_000n],
    ['DualPool', DUALPOOL_HOOK_ON_MAINNET, 3_000_000n, 5_380_000n],
    ['eToro RFQ', ETORO_TOKENIZED_EQUITIES_RFQ_ON_MAINNET, 140_000n, 100_000n],
    ['StablePair', GUIDESTAR_STABLE_STABLE_HOOK_ON_MAINNET, 130_000n, 120_000n],
    ['VolatilePair', VOLATILE_PAIR_HOOK_ON_MAINNET, 150_000n, 330_000n],
    ['flETH', FLETH_HOOK_ON_MAINNET, 400_000n, 450_000n],
    ['USDD PSM', USDD_PSM_HOOK_ON_MAINNET, 500_000n, 630_000n],
    // The paused native-ETH deployment shares the WETH-mode values.
    ['Few V2 Shell native', FEW_V2_SHELL_HOOK_ON_MAINNET, 620_000n, 830_000n],
    ['Few V2 Shell WETH', FEW_V2_SHELL_HOOK_ON_MAINNET_2, 620_000n, 830_000n],
    [
      'Looper Origin ARM',
      LOOPER_ORIGIN_ARM_HOOK_ON_MAINNET,
      720_000n,
      960_000n,
    ],
    [
      'Curve StableSwap-NG aggregator',
      CURVE_STABLE_NG_AGGREGATOR_ON_MAINNET,
      500_000n,
      720_000n,
    ],
  ];

  it.each(MAINNET_OVERHEADS)(
    '%s selects the Osaka value on Osaka and the Amsterdam value on Amsterdam',
    (_name, hook, osaka, amsterdam) => {
      const path = [makeV4Pool(hook, FAKE_POOL_ID_A)];
      expect(zlcaHookGasAdjustment(path, ChainId.MAINNET, 'osaka')).toBe(osaka);
      expect(zlcaHookGasAdjustment(path, ChainId.MAINNET, 'amsterdam')).toBe(
        amsterdam
      );
    }
  );

  it('sums Amsterdam values across two ZLCA-hook legs', () => {
    expect(
      zlcaHookGasAdjustment(
        [
          makeV4Pool(LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET, FAKE_POOL_ID_A),
          makeV4Pool(DUALPOOL_HOOK_ON_MAINNET, FAKE_POOL_ID_B),
        ],
        ChainId.MAINNET,
        'amsterdam'
      )
    ).toBe(340_000n + 5_380_000n);
  });

  it('keeps the single value of an entry without an Amsterdam value', () => {
    expect(
      zlcaHookGasAdjustment(
        [makeV4Pool(GUIDESTAR_STABLE_STABLE_HOOK_ON_ARBITRUM, FAKE_POOL_ID_A)],
        ChainId.ARBITRUM,
        'amsterdam'
      )
    ).toBe(50_000n);
  });

  it('keeps the dynamic overhead on Amsterdam', () => {
    const dynamicHook = '0x00000000000000000000000000000000000000d2';
    setDynamicZlcaHooks(ChainId.MAINNET, new Map([[dynamicHook, 750_000n]]));
    try {
      expect(
        zlcaHookGasAdjustment(
          [makeV4Pool(dynamicHook, FAKE_POOL_ID_A)],
          ChainId.MAINNET,
          'amsterdam'
        )
      ).toBe(750_000n);
    } finally {
      resetDynamicZlcaHooksForTest();
    }
  });
});
