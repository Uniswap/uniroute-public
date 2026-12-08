import {describe, expect, it} from 'vitest';
import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {ChainId} from '../../lib/config';
import {
  LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
  VOLATILE_PAIR_HOOK_ON_MAINNET,
} from '../../lib/poolCaching/util/hooksAddressesAllowlist';
import {GasRegime} from './gas-costs';
import {zlcaHookGasAdjustment} from './zlcaHookGasCalibration';
import {getV4EthWethFakePool} from '../../lib/poolUtils';
import {getGasToken, USDC_MAINNET, USDT_MAINNET} from '../../lib/tokenUtils';
import {Address} from '../../models/address/Address';
import {Pool} from '../../models/pool/Pool';
import {Protocol} from '../../models/pool/Protocol';
import {V2Pool} from '../../models/pool/V2Pool';
import {V3Pool} from '../../models/pool/V3Pool';
import {V4Pool} from '../../models/pool/V4Pool';
import {
  QuoteBasic,
  V3QuoterResponseDetails,
} from '../../models/quote/QuoteBasic';
import {RouteBasic} from '../../models/route/RouteBasic';
import {MixedGasEstimator} from './estimator/MixedGasEstimator';
import {V4GasEstimator} from './estimator/V4GasEstimator';
import {FakeFreshPoolDetailsWrapper} from './estimator/test/FakeFreshPoolDetailsWrapper';
import {forcedChainFeatures} from './estimator/test/chainFeatures';
import {v4CrossingGas, zeroCrossingQuoterGas} from './v4CrossingGas';

const usdc = new Address(USDC_MAINNET.address);
const usdt = new Address(USDT_MAINNET.address);
const weth = new Address(getGasToken(ChainId.MAINNET).address);
const eth = new Address(ADDRESS_ZERO);
const UNREGISTERED_HOOK = '0x5234567890123456789012345678901234567890';

function v4Pool(
  token0: Address,
  token1: Address,
  fee: number,
  tickSpacing: number,
  hooks: string
): V4Pool {
  return new V4Pool(
    token0,
    token1,
    fee,
    tickSpacing,
    hooks,
    1000n,
    V4Pool.computePoolId(token0, token1, fee, tickSpacing, hooks),
    1000n,
    0n
  );
}

// The mainnet pools of the measured rows.
const usdcUsdt = v4Pool(usdc, usdt, 100, 1, ADDRESS_ZERO);
const ethUsdc = v4Pool(eth, usdc, 500, 10, ADDRESS_ZERO);
const volatilePair = new V4Pool(
  eth,
  usdc,
  0,
  1,
  VOLATILE_PAIR_HOOK_ON_MAINNET,
  1000n,
  '0x98316e8405502774a5d0a0761276b5d26505a8195c1905169864008d5e7a3eea',
  1000n,
  0n
);
const v3WethUsdt = new V3Pool(
  weth,
  usdt,
  500,
  new Address('0x11b815efb8f581194ae79006d24e0d814b7697f6'),
  1000n,
  1000n,
  0n
);
const v2UsdcWeth = new V2Pool(
  usdc,
  weth,
  new Address('0xb4e16d0168e52d35cacd2c6185b44281ec28c9dc'),
  1000n,
  1000n
);

describe('zeroCrossingQuoterGas', () => {
  it('adds the extra-hop reference for each V4 hop after the first', () => {
    expect(
      zeroCrossingQuoterGas([usdcUsdt], ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(41_400n);
    expect(
      zeroCrossingQuoterGas([ethUsdc, usdcUsdt], ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(41_400n + 36_600n);
    expect(
      zeroCrossingQuoterGas(
        [ethUsdc, usdcUsdt],
        ChainId.MAINNET,
        'amsterdam',
        'v4'
      )
    ).toBe(63_000n + 58_200n);
  });

  it('adds the quoter overhead of a hook that has one', () => {
    expect(
      zeroCrossingQuoterGas([volatilePair], ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(41_400n + 26_000n);
  });

  it('is undefined for a hook without a quoter overhead', () => {
    for (const hooks of [
      UNREGISTERED_HOOK,
      LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET,
    ]) {
      const hooked = v4Pool(usdc, usdt, 0, 1, hooks);
      expect(
        zeroCrossingQuoterGas(
          [usdcUsdt, hooked],
          ChainId.MAINNET,
          'osaka',
          'v4'
        )
      ).toBeUndefined();
    }
  });

  it('is undefined for a registered hook on a chain where it is not registered', () => {
    expect(
      zeroCrossingQuoterGas([volatilePair], ChainId.BASE, 'osaka', 'v4')
    ).toBeUndefined();
  });

  it('prices each mixed hop kind and the ETH/WETH wrap step', () => {
    const wrap = getV4EthWethFakePool(ChainId.MAINNET);
    expect(wrap).not.toBeNull();
    const path: Pool[] = [v2UsdcWeth, v3WethUsdt, usdcUsdt];
    if (wrap) path.push(wrap);
    expect(zeroCrossingQuoterGas(path, ChainId.MAINNET, 'osaka', 'mixed')).toBe(
      0n + 74_400n + 41_400n + 20_000n
    );
  });

  it('is undefined for a route without a real V4 hop', () => {
    expect(
      zeroCrossingQuoterGas(
        [v2UsdcWeth, v3WethUsdt],
        ChainId.MAINNET,
        'osaka',
        'mixed'
      )
    ).toBeUndefined();
  });

  it('is undefined for a V3 hop on the V4Quoter path', () => {
    expect(
      zeroCrossingQuoterGas(
        [v3WethUsdt, usdcUsdt],
        ChainId.MAINNET,
        'osaka',
        'v4'
      )
    ).toBeUndefined();
  });
});

describe('v4CrossingGas', () => {
  it('is zero without quoter gas or with zero quoter gas', () => {
    for (const quoterGas of [undefined, 0n]) {
      expect(
        v4CrossingGas([usdcUsdt], quoterGas, ChainId.MAINNET, 'osaka', 'v4')
      ).toBe(0n);
    }
  });

  it('is zero at and below the zero-crossing reference', () => {
    expect(
      v4CrossingGas([usdcUsdt], 41_400n, ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(0n);
    expect(
      v4CrossingGas([usdcUsdt], 39_757n, ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(0n);
  });

  it('scales the quoter gas above the reference per regime', () => {
    expect(
      v4CrossingGas([usdcUsdt], 141_400n, ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(106_000n);
    expect(
      v4CrossingGas([usdcUsdt], 163_000n, ChainId.MAINNET, 'amsterdam', 'v4')
    ).toBe(108_000n);
  });

  it('is zero when a hop has a hook without a quoter overhead', () => {
    const hooked = v4Pool(usdc, usdt, 0, 1, UNREGISTERED_HOOK);
    expect(
      v4CrossingGas([hooked], 1_000_000n, ChainId.MAINNET, 'osaka', 'v4')
    ).toBe(0n);
  });
});

// Rows measured on a mainnet fork at block 26,251,620 with the patched
// anvil: the production V4Quoter or MixedQuoterV2 gasEstimate (second call of
// a multicall batch) of the swap.
interface MeasuredRow {
  name: string;
  protocol: Protocol.V4 | Protocol.MIXED;
  path: Pool[];
  regime: 'osaka' | 'amsterdam';
  quoterGas: bigint;
}

const measured: MeasuredRow[] = [
  {
    name: 'USDC/USDT, 10 initialized ticks crossed',
    protocol: Protocol.V4,
    path: [usdcUsdt],
    regime: 'osaka',
    quoterGas: 209_895n,
  },
  {
    name: 'USDC/USDT, 10 initialized ticks crossed',
    protocol: Protocol.V4,
    path: [usdcUsdt],
    regime: 'amsterdam',
    quoterGas: 382_695n,
  },
  {
    name: 'ETH/USDC then USDC/USDT, 10 and 5 ticks crossed',
    protocol: Protocol.V4,
    path: [ethUsdc, usdcUsdt],
    regime: 'amsterdam',
    quoterGas: 607_086n,
  },
  {
    name: 'VolatilePair 100,000 USDC, 7 ticks crossed',
    protocol: Protocol.V4,
    path: [volatilePair],
    regime: 'osaka',
    quoterGas: 217_386n,
  },
  {
    name: 'VolatilePair 100,000 USDC, 7 ticks crossed',
    protocol: Protocol.V4,
    path: [volatilePair],
    regime: 'amsterdam',
    quoterGas: 313_586n,
  },
  {
    name: 'mixed USDC -V4-> USDT -V3-> WETH, no V4 crossing',
    protocol: Protocol.MIXED,
    path: [usdcUsdt, v3WethUsdt],
    regime: 'amsterdam',
    quoterGas: 157_264n,
  },
  {
    name: 'mixed WETH -V3-> USDT -V4-> USDC, 50 WETH',
    protocol: Protocol.MIXED,
    path: [v3WethUsdt, usdcUsdt],
    regime: 'osaka',
    quoterGas: 610_361n,
  },
];

describe('estimates of measured crossing swaps', () => {
  const providers: ConstructorParameters<typeof MixedGasEstimator>[0] =
    new Map();
  const freshPools = new FakeFreshPoolDetailsWrapper();

  function estimator(row: MeasuredRow, quoterBase = false) {
    const chainFeatures = forcedChainFeatures(row.regime);
    return row.protocol === Protocol.V4
      ? new V4GasEstimator(
          providers,
          freshPools,
          chainFeatures,
          true,
          quoterBase
        )
      : new MixedGasEstimator(
          providers,
          freshPools,
          chainFeatures,
          true,
          quoterBase
        );
  }

  function quote(row: MeasuredRow, quoterGas: bigint | undefined) {
    return new QuoteBasic(
      new RouteBasic(row.protocol, row.path),
      1000n,
      quoterGas === undefined
        ? undefined
        : new V3QuoterResponseDetails(undefined, undefined, quoterGas),
      undefined
    );
  }

  it.each(measured)(
    '$name ($regime) adds the crossing term only when the quote has quoter gas',
    async row => {
      const withQuoter = await estimator(row).estimateRouteGas(
        quote(row, row.quoterGas),
        ChainId.MAINNET,
        1
      );
      const withoutQuoter = await estimator(row).estimateRouteGas(
        quote(row, undefined),
        ChainId.MAINNET,
        1
      );
      const kind = row.protocol === Protocol.V4 ? 'v4' : 'mixed';
      expect(withQuoter.gasUse - withoutQuoter.gasUse).toBe(
        v4CrossingGas(
          row.path,
          row.quoterGas,
          ChainId.MAINNET,
          row.regime,
          kind
        )
      );
    }
  );

  it.each(measured)(
    '$name ($regime) adds no crossing term on the quoter-gas base path',
    async row => {
      const gas = await estimator(row, true).estimateRouteGas(
        quote(row, row.quoterGas),
        ChainId.MAINNET,
        1
      );
      expect(gas.gasUse).toBe(row.quoterGas);
    }
  );
});

describe('mainnet gate', () => {
  const crossingQuoterGas = 141_400n;

  it('adds the term on mainnet', () => {
    expect(
      v4CrossingGas(
        [usdcUsdt],
        crossingQuoterGas,
        ChainId.MAINNET,
        'osaka',
        'v4'
      )
    ).toBe(106_000n);
  });

  it.each([ChainId.BASE, ChainId.TEMPO, ChainId.MEGAETH])(
    'is zero on chain %s, whose zero-crossing references were not measured',
    chainId => {
      // A hookless route has a reference on every chain, so only the gate
      // keeps the term off here.
      expect(
        zeroCrossingQuoterGas([usdcUsdt], chainId, 'osaka', 'v4')
      ).toBeDefined();
      for (const regime of ['osaka', 'amsterdam'] as const) {
        expect(
          v4CrossingGas([usdcUsdt], crossingQuoterGas, chainId, regime, 'v4')
        ).toBe(0n);
      }
    }
  );

  it.each([ChainId.BASE, ChainId.TEMPO, ChainId.MEGAETH])(
    'leaves the V4 estimate on chain %s unchanged by the quoter gas',
    async chainId => {
      const estimator = new V4GasEstimator(
        new Map(),
        new FakeFreshPoolDetailsWrapper(),
        forcedChainFeatures('osaka'),
        true,
        false
      );
      const route = new RouteBasic(Protocol.V4, [usdcUsdt]);
      const withQuoter = await estimator.estimateRouteGas(
        new QuoteBasic(
          route,
          1000n,
          new V3QuoterResponseDetails(undefined, undefined, 1_000_000n)
        ),
        chainId,
        1
      );
      const withoutQuoter = await estimator.estimateRouteGas(
        new QuoteBasic(route, 1000n, undefined),
        chainId,
        1
      );
      expect(withQuoter.gasUse).toBe(withoutQuoter.gasUse);
    }
  );
});

// With the crossing term at 0, the base arithmetic is the arithmetic of the
// estimators without the term (the V4 hop on the V3 constants). The expected
// values are their gasUse for the same quotes, less the ZLCA hook overhead,
// which the hook calibration sets separately.
describe('estimates without a crossing term', () => {
  const litePsm = v4Pool(
    usdc,
    usdt,
    0,
    1,
    LITEPSM_AGGREGATOR_HOOK_USDS_ON_MAINNET
  );
  const v3TicksCrossed = [3, 0];

  interface UnchangedRoute {
    name: string;
    protocol: Protocol.V4 | Protocol.MIXED;
    path: Pool[];
    ticks?: number[];
    baseGasUse: Record<GasRegime, bigint>;
  }

  const routes: UnchangedRoute[] = [
    {
      name: 'hookless single hop',
      protocol: Protocol.V4,
      path: [usdcUsdt],
      baseGasUse: {osaka: 97_000n, amsterdam: 182_000n},
    },
    {
      name: 'hookless two hops',
      protocol: Protocol.V4,
      path: [ethUsdc, usdcUsdt],
      baseGasUse: {osaka: 162_000n, amsterdam: 332_000n},
    },
    {
      name: 'VolatilePair, a hook with a quoter overhead',
      protocol: Protocol.V4,
      path: [volatilePair],
      baseGasUse: {osaka: 97_000n, amsterdam: 182_000n},
    },
    {
      name: 'LitePSM USDS, a hook without a quoter overhead',
      protocol: Protocol.V4,
      path: [litePsm],
      baseGasUse: {osaka: 97_000n, amsterdam: 182_000n},
    },
    {
      name: 'mixed V3 then V4, V3 ticks crossed',
      protocol: Protocol.MIXED,
      path: [v3WethUsdt, usdcUsdt],
      ticks: v3TicksCrossed,
      baseGasUse: {osaka: 256_000n, amsterdam: 456_000n},
    },
    {
      name: 'mixed V2, V3 and V4',
      protocol: Protocol.MIXED,
      path: [v2UsdcWeth, v3WethUsdt, usdcUsdt],
      baseGasUse: {osaka: 329_000n, amsterdam: 542_000n},
    },
  ];

  const cases = routes.flatMap(route =>
    (['osaka', 'amsterdam'] as const).map(regime => ({...route, regime}))
  );

  // Quoter gas values that give no crossing term: none, zero, the
  // zero-crossing reference and just below it. A route through a hook
  // without a quoter overhead has no reference and gets no term at any
  // quoter gas.
  function termlessQuoterGas(
    route: UnchangedRoute,
    regime: GasRegime
  ): (bigint | undefined)[] {
    const kind = route.protocol === Protocol.V4 ? 'v4' : 'mixed';
    const reference = zeroCrossingQuoterGas(
      route.path,
      ChainId.MAINNET,
      regime,
      kind
    );
    if (reference === undefined) return [undefined, 0n, 1_000_000n];
    return [undefined, 0n, reference, reference - 1n];
  }

  it.each(cases)('$name ($regime) is unchanged', async ({regime, ...route}) => {
    const chainFeatures = forcedChainFeatures(regime);
    const estimator =
      route.protocol === Protocol.V4
        ? new V4GasEstimator(
            new Map(),
            new FakeFreshPoolDetailsWrapper(),
            chainFeatures,
            true,
            false
          )
        : new MixedGasEstimator(
            new Map(),
            new FakeFreshPoolDetailsWrapper(),
            chainFeatures,
            true,
            false
          );
    for (const quoterGas of termlessQuoterGas(route, regime)) {
      const details =
        quoterGas === undefined && route.ticks === undefined
          ? undefined
          : new V3QuoterResponseDetails(undefined, route.ticks, quoterGas);
      const gas = await estimator.estimateRouteGas(
        new QuoteBasic(
          new RouteBasic(route.protocol, route.path),
          1000n,
          details
        ),
        ChainId.MAINNET,
        1
      );
      expect(
        gas.gasUse - zlcaHookGasAdjustment(route.path, ChainId.MAINNET, regime)
      ).toBe(route.baseGasUse[regime]);
    }
  });
});
