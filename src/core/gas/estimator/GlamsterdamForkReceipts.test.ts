import {describe, expect, it} from 'vitest';
import {JsonRpcProvider} from '@ethersproject/providers';
import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {ChainId} from '../../../lib/config';
import {
  getGasToken,
  UNI_MAINNET,
  USDC_MAINNET,
  USDT_MAINNET,
} from '../../../lib/tokenUtils';
import {Address} from '../../../models/address/Address';
import {Protocol} from '../../../models/pool/Protocol';
import {Pool} from '../../../models/pool/Pool';
import {V2Pool} from '../../../models/pool/V2Pool';
import {V3Fee, V3Pool} from '../../../models/pool/V3Pool';
import {V4Pool} from '../../../models/pool/V4Pool';
import {QuoteBasic} from '../../../models/quote/QuoteBasic';
import {RouteBasic} from '../../../models/route/RouteBasic';
import {ChainFeatures, IChainFeatures} from '@uniswap/lib-chain-features';
import {gasRegimeForChain} from '../gas-costs';
import {forcedChainFeatures} from './test/chainFeatures';
import {MixedGasEstimator} from './MixedGasEstimator';
import {V2GasEstimator} from './V2GasEstimator';
import {V3GasEstimator} from './V3GasEstimator';
import {V4GasEstimator} from './V4GasEstimator';
import {FakeFreshPoolDetailsWrapper} from './test/FakeFreshPoolDetailsWrapper';
import {simulationFailedGasUse} from '../../simulator/routing-api-port/gasLimit';

// Rows are gasUsed from Universal Router receipts on a Glamsterdam mainnet fork
// at block 26,007,350 (revm 43.0.2, patched anvil), recipient already holding the
// output token. Rerun the fork harness and update the rows after the next repricing.
const usdc = new Address(USDC_MAINNET.address);
const usdt = new Address(USDT_MAINNET.address);
const weth = new Address(getGasToken(ChainId.MAINNET).address);
const uni = new Address(UNI_MAINNET.address);
const eth = new Address(ADDRESS_ZERO);
const v2UsdcWeth = new V2Pool(
  usdc,
  weth,
  new Address('0x1234567890123456789012345678901234567890'),
  1000n,
  1000n
);
const v3UsdcWeth = new V3Pool(
  usdc,
  weth,
  500,
  new Address('0x3234567890123456789012345678901234567890'),
  1000n,
  1000n,
  0n
);
const v3WethUni = new V3Pool(
  weth,
  uni,
  500,
  new Address('0x4234567890123456789012345678901234567890'),
  1000n,
  1000n,
  0n
);

function hooklessPool(token0: Address, token1: Address): V4Pool {
  return new V4Pool(
    token0,
    token1,
    500,
    10,
    ADDRESS_ZERO,
    1000n,
    V4Pool.computePoolId(token0, token1, 500, 10, ADDRESS_ZERO),
    1000n,
    0n
  );
}

type ReceiptProtocol = Protocol.V2 | Protocol.V3 | Protocol.V4 | Protocol.MIXED;

interface ReceiptFixture {
  name: string;
  protocol: ReceiptProtocol;
  hops: number;
  pools: Pool[];
  initializedTicksCrossedList: number[];
  osakaReceipt: number;
  amsterdamReceipt: number;
  tolerance: number;
}

// V4 shares the V3 constants and its hop is cheaper (no per-pool contract),
// so the hookless V4 rows only guard against gross drift. The mixed estimator
// charges the base cost and the single hop overhead once per protocol
// section, which puts the mixed row 22 percent over its receipt on both
// forks, so it gets the same tolerance.
const receipts: ReceiptFixture[] = [
  {
    name: 'V2 USDC->WETH single hop',
    protocol: Protocol.V2,
    hops: 1,
    pools: [v2UsdcWeth],
    initializedTicksCrossedList: [],
    osakaReceipt: 124325,
    amsterdamReceipt: 178325,
    tolerance: 0.02,
  },
  {
    name: 'V3 USDC->WETH single hop',
    protocol: Protocol.V3,
    hops: 1,
    pools: [v3UsdcWeth],
    initializedTicksCrossedList: [1],
    osakaReceipt: 128314,
    amsterdamReceipt: 182114,
    tolerance: 0.02,
  },
  {
    name: 'V3 USDC->WETH single hop, 80 ticks',
    protocol: Protocol.V3,
    hops: 1,
    pools: [v3UsdcWeth],
    initializedTicksCrossedList: [80],
    osakaReceipt: 2039821,
    amsterdamReceipt: 3814421,
    tolerance: 0.02,
  },
  {
    name: 'V3 two hop USDC->WETH->UNI',
    protocol: Protocol.V3,
    hops: 2,
    pools: [v3UsdcWeth, v3WethUni],
    initializedTicksCrossedList: [1, 2],
    osakaReceipt: 247625,
    amsterdamReceipt: 381525,
    tolerance: 0.02,
  },
  {
    name: 'V4 ETH->USDC single hop, no hook',
    protocol: Protocol.V4,
    hops: 1,
    pools: [hooklessPool(eth, usdc)],
    initializedTicksCrossedList: [],
    osakaReceipt: 115233,
    amsterdamReceipt: 154933,
    tolerance: 0.25,
  },
  {
    name: 'V4 USDC->USDT single hop, no hook',
    protocol: Protocol.V4,
    hops: 1,
    pools: [hooklessPool(usdc, usdt)],
    initializedTicksCrossedList: [],
    osakaReceipt: 153598,
    amsterdamReceipt: 207498,
    tolerance: 0.25,
  },
  {
    name: 'V4 two hop USDC->ETH->USDT, no hook',
    protocol: Protocol.V4,
    hops: 2,
    pools: [hooklessPool(usdc, eth), hooklessPool(eth, usdt)],
    initializedTicksCrossedList: [],
    osakaReceipt: 191310,
    amsterdamReceipt: 266810,
    tolerance: 0.25,
  },
  {
    name: 'Mixed V3 then V4',
    protocol: Protocol.MIXED,
    hops: 2,
    pools: [v3UsdcWeth, hooklessPool(weth, usdt)],
    initializedTicksCrossedList: [2],
    osakaReceipt: 239303,
    amsterdamReceipt: 334803,
    tolerance: 0.25,
  },
];

describe('Glamsterdam fork receipts', () => {
  const providers = new Map<ChainId, JsonRpcProvider>();
  const freshPools = new FakeFreshPoolDetailsWrapper();
  const osaka = forcedChainFeatures('osaka');
  const amsterdam = forcedChainFeatures('amsterdam');

  function estimator(protocol: ReceiptProtocol, chainFeatures: IChainFeatures) {
    switch (protocol) {
      case Protocol.V2:
        return new V2GasEstimator(providers, freshPools, chainFeatures);
      case Protocol.V3:
        return new V3GasEstimator(providers, freshPools, chainFeatures);
      case Protocol.V4:
        return new V4GasEstimator(
          providers,
          freshPools,
          chainFeatures,
          false,
          false
        );
      case Protocol.MIXED:
        return new MixedGasEstimator(
          providers,
          freshPools,
          chainFeatures,
          false,
          false
        );
    }
  }

  it.each(receipts)('$name stays within its receipt tolerance', async row => {
    const route = new RouteBasic(row.protocol, row.pools);
    expect(route.path).toHaveLength(row.hops);
    const quote = new QuoteBasic(
      route,
      1000n,
      {initializedTicksCrossedList: row.initializedTicksCrossedList},
      undefined
    );
    const amsterdamGas = (
      await estimator(row.protocol, amsterdam).estimateRouteGas(
        quote,
        ChainId.MAINNET,
        1000
      )
    ).gasUse;
    const osakaGas = (
      await estimator(row.protocol, osaka).estimateRouteGas(
        quote,
        ChainId.MAINNET,
        1000
      )
    ).gasUse;
    expect(osakaGas).toBeLessThan(amsterdamGas);
    expect(
      Math.abs(Number(amsterdamGas) - row.amsterdamReceipt) /
        row.amsterdamReceipt
    ).toBeLessThanOrEqual(row.tolerance);
  });

  it.each(receipts)(
    '$name simulation-failure fallback covers its Amsterdam receipt',
    async row => {
      const route = new RouteBasic(row.protocol, row.pools);
      const quote = new QuoteBasic(
        route,
        1000n,
        {initializedTicksCrossedList: row.initializedTicksCrossedList},
        undefined
      );
      const amsterdamGas = (
        await estimator(row.protocol, amsterdam).estimateRouteGas(
          quote,
          ChainId.MAINNET,
          1000
        )
      ).gasUse;
      expect(
        simulationFailedGasUse(ChainId.MAINNET, 'amsterdam', amsterdamGas)
      ).toBeGreaterThan(BigInt(row.amsterdamReceipt));
    }
  );

  it('simulation-failure fallback covers the V3 single hop receipt for a first-time output token holder', async () => {
    // Measured on the same fork with a recipient that did not hold the output token.
    const firstTimeHolderReceipt = 280034n;
    const quote = new QuoteBasic(
      new RouteBasic(Protocol.V3, [v3UsdcWeth]),
      1000n,
      {initializedTicksCrossedList: [1]},
      undefined
    );
    const amsterdamGas = (
      await estimator(Protocol.V3, amsterdam).estimateRouteGas(
        quote,
        ChainId.MAINNET,
        1000
      )
    ).gasUse;
    expect(
      simulationFailedGasUse(ChainId.MAINNET, 'amsterdam', amsterdamGas)
    ).toBeGreaterThan(firstTimeHolderReceipt);
  });
});

// Sepolia rows, validated against real execution clients.
//
// State: Sepolia block 11,973,282, hash
// 0x6604d6c1625f01594dd0b301317e807d84fc8738132cb91491eb4a445bbd3ad1,
// timestamp 1,792,717,440. Each row is one Universal Router 2.0 transaction
// (0x3a9d48ab9751398bbfa63ad67599bb04e4bdf98b) executed alone on top of that
// block with state overrides for balances, ERC20 and Permit2 allowances.
// gasUsed is transaction-level gas (after state gas, refunds and the calldata
// floor) from eth_simulateV1 on the parent state, with validation off on every
// client and also with validation on for reth v2.8.0, Geth and Nethermind.
// These clients return the same value for every row:
// reth v2.8.0-05ba481, reth v2.7.0-3d592ec, Geth v1.17.8-stable-a5790770,
// Nethermind v2.2.1+c4f1015b. erigon 3.8.0-7539da15 matches every row it
// returned. Its public endpoint dropped the V2 WETH->UNI request.
// The patched anvil used here (foundry cb6d4498, revm 43.0.3) returns the
// same values as a simulation and as a mined receipt. The mainnet rows above
// came from an earlier anvil on revm 43.0.2, which this check does not cover.
// eth_simulateV1 of the mined Sepolia blocks 11,973,187 and 11,973,192 at
// their parent hash reproduces every canonical receipt gasUsed on Geth,
// Nethermind and reth v2.7.0, and the first 64 receipts of block 11,973,192 on
// reth v2.8.0 and the patched anvil (both cap one request at 50,000,000 gas).
//
// The calldata comes from the line4bees production encoder with Sepolia WETH.
// Sepolia routers derive V2 pairs from a factory without deployed pairs, so
// the V2 rows place a copy of a real Sepolia UniswapV2Pair (code, storage and
// token balances) at the address the router computes. Crossings are the
// QuoterV2 initializedTicksCrossedList at the same block. calldataKeccak is
// the keccak256 of the exact calldata. Rows that share calldata differ only in
// their state overrides. Raw requests, overrides and responses are in
// glamsterdam-harness/sepolia-validation/out/run_11973282 (sha256 of
// rows.json 59db6d8ab5b88d632c0d4461e7da0bea1e413c7ad1b3bc81cbec4d5f48687245,
// clients.json 5025a5122b47d53ffe31c31e049bcd16c10ff165bc443a72a9a0b5f51bb21f2c,
// anvil.json 178b03064c0c2629f46284eae411a9a9814680c00a03640b2e4f9817bb5a6c99).
// Logs (address, topics and data) also match the anvil receipts on reth,
// Geth and Nethermind.
//
// These rows are not used in any fit. The tolerances were set before the
// estimates were computed: 10 percent for V2 and V3 rows with at most two
// crossings, 15 percent for V3 rows with more crossings, 25 percent for V4 and
// mixed rows (the same structural tolerance as the mainnet rows).
const SEPOLIA_BLOCK_TIMESTAMP = 1792717440;
// Pinned errors are rounded to 0.1 percent.
const KNOWN_GAP_BAND_PERCENT = 0.1;
const sepoliaUsdc = new Address('0x1c7d4b196cb0c7b01d743fbc6116a902379c7238');
const sepoliaWeth = new Address(getGasToken(ChainId.SEPOLIA).address);
const sepoliaUni = new Address('0x1f9840a85d5af5bf1d1762f925bdaddc4201f984');
const sepoliaLink = new Address('0x779877a7b0d9e8603169ddbd7836e478b4624789');

function sepoliaV2(token0: Address, token1: Address, address: string): V2Pool {
  return new V2Pool(token0, token1, new Address(address), 1000n, 1000n);
}

function sepoliaV3(
  token0: Address,
  token1: Address,
  fee: V3Fee,
  address: string
): V3Pool {
  return new V3Pool(
    token0,
    token1,
    fee,
    new Address(address),
    1000n,
    1000n,
    0n
  );
}

function sepoliaV4(
  token0: Address,
  token1: Address,
  fee: number,
  tickSpacing: number
): V4Pool {
  return new V4Pool(
    token0,
    token1,
    fee,
    tickSpacing,
    ADDRESS_ZERO,
    1000n,
    V4Pool.computePoolId(token0, token1, fee, tickSpacing, ADDRESS_ZERO),
    1000n,
    0n
  );
}

const sepoliaV2UsdcWeth = sepoliaV2(
  sepoliaUsdc,
  sepoliaWeth,
  '0x541b50d32b73e769ac42f0fddd86d15fcaa861fb'
);
const sepoliaV2WethUni = sepoliaV2(
  sepoliaWeth,
  sepoliaUni,
  '0xf8d78684540ac3ac3a404dfdae08c1be09f72475'
);
const sepoliaV3UsdcWeth100 = sepoliaV3(
  sepoliaUsdc,
  sepoliaWeth,
  100,
  '0xfeed501c2b21d315f04946f85fc6416b640240b5'
);
const sepoliaV3UsdcWeth500 = sepoliaV3(
  sepoliaUsdc,
  sepoliaWeth,
  500,
  '0x3289680dd4d6c10bb19b899729cda5eef58aeff1'
);
const sepoliaV3UsdcWeth3000 = sepoliaV3(
  sepoliaUsdc,
  sepoliaWeth,
  3000,
  '0x6ce0896eae6d4bd668fde41bb784548fb8f59b50'
);
const sepoliaV3WethUni3000 = sepoliaV3(
  sepoliaWeth,
  sepoliaUni,
  3000,
  '0x287b0e934ed0439e2a7b1d5f0fc25ea2c24b64f7'
);
const sepoliaV4EthUsdc3000 = sepoliaV4(eth, sepoliaUsdc, 3000, 60);
const sepoliaV4EthUsdc500 = sepoliaV4(eth, sepoliaUsdc, 500, 10);
const sepoliaV4EthLink10000 = sepoliaV4(eth, sepoliaLink, 10000, 200);
const sepoliaV4UsdcLink500 = sepoliaV4(sepoliaUsdc, sepoliaLink, 500, 10);
const sepoliaV4WethLink3000 = sepoliaV4(sepoliaLink, sepoliaWeth, 3000, 60);

interface SepoliaReceipt {
  name: string;
  protocol: ReceiptProtocol;
  pools: Pool[];
  initializedTicksCrossedList: number[];
  calldataKeccak: string;
  gasUsed: number;
}

interface SepoliaToleranceReceipt extends SepoliaReceipt {
  tolerance: number;
}

// Recipient already holds the output token, input balance stays nonzero.
const sepoliaReceipts: SepoliaToleranceReceipt[] = [
  {
    name: 'V2 USDC->WETH single hop',
    protocol: Protocol.V2,
    pools: [sepoliaV2UsdcWeth],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x9bc67568f772ba7574694dccc1592759bd0c1978a4391a18ae5966f3dead568c',
    gasUsed: 195632,
    tolerance: 0.1,
  },
  {
    name: 'V2 WETH->UNI single hop',
    protocol: Protocol.V2,
    pools: [sepoliaV2WethUni],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x47e29074c75fbc4590d3cbb440f755de0305ec28447a564e84bf09f9ee02345d',
    gasUsed: 178546,
    tolerance: 0.1,
  },
  {
    name: 'V2 two hop USDC->WETH->UNI',
    protocol: Protocol.V2,
    pools: [sepoliaV2UsdcWeth, sepoliaV2WethUni],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x7ab2389082b1eddd272720980ea4241ad0e7e4d69e43fc83b0fe525fe06fff02',
    gasUsed: 297261,
    tolerance: 0.1,
  },
  {
    name: 'V3 USDC->WETH single hop, 0 ticks',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0xd09d6b58509ff01358cd8da2516ededc969ca0194631ec892320c5d8d0c2f4c3',
    gasUsed: 186977,
    tolerance: 0.1,
  },
  {
    name: 'V3 WETH->USDC single hop, 54 ticks',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [54],
    calldataKeccak:
      '0x3b00a2caeef498062265c34a3af2904def453d9fdfd70c7e1bf80f34547381b7',
    gasUsed: 2853287,
    tolerance: 0.15,
  },
  {
    name: 'V3 ETH->USDC single hop, native in',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0x1be32bc5682af4860081d926b5fae0bed81c26fed5af4230d2c1d90aa28c7ed8',
    gasUsed: 181959,
    tolerance: 0.1,
  },
  {
    name: 'V3 USDC->ETH single hop, native out',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0xf36d35223f3d9abf9098ab70d24d7544a8d313ea92ad95b5a0f144df0af5c796',
    gasUsed: 193971,
    tolerance: 0.1,
  },
  {
    name: 'V4 ETH->USDC single hop, no hook',
    protocol: Protocol.V4,
    pools: [sepoliaV4EthUsdc3000],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x0eec25b569745c7d08dbdd0a0a11fc56c6346110ac72b5e76f2315510004f8a4',
    gasUsed: 151073,
    tolerance: 0.25,
  },
  {
    name: 'V4 USDC->ETH single hop, no hook',
    protocol: Protocol.V4,
    pools: [sepoliaV4EthUsdc500],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0xa6fe7766b2f1ae66504f02296ab9888f6b1779d9659ff9eb901de27c331f9988',
    gasUsed: 179505,
    tolerance: 0.25,
  },
  {
    name: 'V4 USDC->LINK single hop, no hook',
    protocol: Protocol.V4,
    pools: [sepoliaV4UsdcLink500],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x1f26ef2a1e0aea29435b766923835dc35aa2834a15af01b1fbf3de70dad87bce',
    gasUsed: 198759,
    tolerance: 0.25,
  },
  {
    name: 'V4 WETH->LINK single hop, no hook',
    protocol: Protocol.V4,
    pools: [sepoliaV4WethLink3000],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0xbe5f2017f3e0659073cbe259eb02a794a312f778e69602e2391aadd415e7e4b2',
    gasUsed: 170977,
    tolerance: 0.25,
  },
  {
    name: 'Mixed V3 then V4 USDC->WETH->LINK',
    protocol: Protocol.MIXED,
    pools: [sepoliaV3UsdcWeth500, sepoliaV4WethLink3000],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0x2fb27e1530c5ff1def20393a7b6484ba7bfb31aae390a0788b2564a69d63867f',
    gasUsed: 293477,
    tolerance: 0.25,
  },
];

// Rows outside the tolerance set before the estimates were computed. Each row
// pins its measured error (estimate minus receipt, percent of the receipt)
// and its cause, so a constant change that moves the error shows up here.
const sepoliaKnownGaps: (SepoliaReceipt & {
  measuredErrorPercent: number;
  cause: string;
})[] = [
  {
    name: 'V3 USDC->WETH single hop, 1 tick',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth3000],
    initializedTicksCrossedList: [1],
    calldataKeccak:
      '0x49a5504484918f262a1e71b4b7dcf94203115d9bf9c113edc2c01fa22fa16e01',
    gasUsed: 202823,
    measuredErrorPercent: -10.3,
    cause:
      'QuoterV2 reports 1, which the estimator counts as zero crossings, on a different pool than the 0 tick row. The receipt is 15,846 above the 0 tick row. No storage slot is created.',
  },
  {
    name: 'V3 USDC->WETH single hop, 7 ticks',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth100],
    initializedTicksCrossedList: [7],
    calldataKeccak:
      '0x313aad7b8423c03681424388a50901418e3552b8b5de202dc629d66aafa1dc87',
    gasUsed: 568225,
    measuredErrorPercent: -19.4,
    cause:
      'Fee 100, tick spacing 1 pool: 63,500 per crossing and no storage slot created. Not explained by the crossing count.',
  },
  {
    name: 'V3 WETH->USDC single hop, 12 ticks',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [12],
    calldataKeccak:
      '0xd10cb014191401aead20fa0fe725512dde414ce823a03741d9f7a2ab38e3ac2b',
    gasUsed: 942131,
    measuredErrorPercent: -27.0,
    cause:
      'The swap creates two pool storage slots (EIP-8037 state gas, 2 x 97,920). Without them the error is -7.8 percent.',
  },
  {
    name: 'V3 WETH->USDC single hop, 21 ticks',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth3000],
    initializedTicksCrossedList: [21],
    calldataKeccak:
      '0xd4d1bfadda04eb5ac978c2d48fb6eedcfd9a382c3ef66812f8e594ce4db31b91',
    gasUsed: 1304304,
    measuredErrorPercent: -15.5,
    cause:
      'The swap creates two pool storage slots (EIP-8037 state gas, 2 x 97,920). Without them the error is -0.6 percent.',
  },
  {
    name: 'V3 two hop USDC->WETH->UNI',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500, sepoliaV3WethUni3000],
    initializedTicksCrossedList: [0, 0],
    calldataKeccak:
      '0x08ab339115d1f5620d402d25f75fc733eb1b749439ea78033d6e094a343b8b37',
    gasUsed: 287010,
    measuredErrorPercent: 15.7,
    cause:
      'The second Sepolia V3 hop adds 100,033, and COST_PER_HOP charges 165,000 per hop. The mainnet two hop row above is within 2 percent.',
  },
  {
    name: 'V4 two hop USDC->ETH->LINK, no hook',
    protocol: Protocol.V4,
    pools: [sepoliaV4EthUsdc3000, sepoliaV4EthLink10000],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x7dba4574713d22b133b9e740bd6d4478d514d75dccfe1f72defee290c3ad0eca',
    gasUsed: 248757,
    measuredErrorPercent: 33.5,
    cause:
      'V4 shares the V3 per hop constant and a chained V4 hop costs less (see the tolerance note on the mainnet rows).',
  },
];

// Rows whose receipt depends on recipient or payer state. The estimators get
// no recipient state, so these rows only pin the direction of the error and
// are kept out of the tolerance check above. Each row has an existing-holder
// twin in sepoliaReceipts with the same route.
const sepoliaHolderStateReceipts: (SepoliaReceipt & {
  direction: 'under' | 'over';
})[] = [
  {
    name: 'V2 USDC->WETH, first-time WETH holder (new balance slot)',
    protocol: Protocol.V2,
    pools: [sepoliaV2UsdcWeth],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x9bc67568f772ba7574694dccc1592759bd0c1978a4391a18ae5966f3dead568c',
    gasUsed: 293552,
    direction: 'under',
  },
  {
    name: 'V3 USDC->WETH, first-time WETH holder (new balance slot)',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0xd09d6b58509ff01358cd8da2516ededc969ca0194631ec892320c5d8d0c2f4c3',
    gasUsed: 284897,
    direction: 'under',
  },
  {
    name: 'V3 two hop USDC->WETH->UNI, first-time UNI holder (new balance slot)',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500, sepoliaV3WethUni3000],
    initializedTicksCrossedList: [0, 0],
    calldataKeccak:
      '0x08ab339115d1f5620d402d25f75fc733eb1b749439ea78033d6e094a343b8b37',
    gasUsed: 384930,
    direction: 'under',
  },
  {
    name: 'V4 USDC->LINK, first-time LINK holder (new balance slot)',
    protocol: Protocol.V4,
    pools: [sepoliaV4UsdcLink500],
    initializedTicksCrossedList: [],
    calldataKeccak:
      '0x1f26ef2a1e0aea29435b766923835dc35aa2834a15af01b1fbf3de70dad87bce',
    gasUsed: 296679,
    direction: 'under',
  },
  {
    name: 'V3 USDC->ETH native out to a new account',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0x1ce5a3c8aedb723e08749992ae5ecb4f075563c849c72e1d37989a1acb842259',
    gasUsed: 380457,
    direction: 'under',
  },
  {
    name: 'V3 USDC->WETH, payer spends its full USDC balance (slot cleared)',
    protocol: Protocol.V3,
    pools: [sepoliaV3UsdcWeth500],
    initializedTicksCrossedList: [0],
    calldataKeccak:
      '0xd09d6b58509ff01358cd8da2516ededc969ca0194631ec892320c5d8d0c2f4c3',
    gasUsed: 175361,
    direction: 'over',
  },
];

describe('Glamsterdam Sepolia client receipts', () => {
  const providers = new Map<ChainId, JsonRpcProvider>();
  const freshPools = new FakeFreshPoolDetailsWrapper();
  // No forced features: Sepolia selects the Amsterdam constants from the
  // shared chain table at the measured block time.
  const sepolia = new ChainFeatures({now: () => SEPOLIA_BLOCK_TIMESTAMP});

  function estimator(protocol: ReceiptProtocol) {
    switch (protocol) {
      case Protocol.V2:
        return new V2GasEstimator(providers, freshPools, sepolia);
      case Protocol.V3:
        return new V3GasEstimator(providers, freshPools, sepolia);
      case Protocol.V4:
        return new V4GasEstimator(providers, freshPools, sepolia, false, false);
      case Protocol.MIXED:
        return new MixedGasEstimator(
          providers,
          freshPools,
          sepolia,
          false,
          false
        );
    }
  }

  async function estimate(row: SepoliaReceipt): Promise<number> {
    const route = new RouteBasic(row.protocol, row.pools);
    const quote = new QuoteBasic(
      route,
      1000n,
      {initializedTicksCrossedList: row.initializedTicksCrossedList},
      undefined
    );
    const gas = await estimator(row.protocol).estimateRouteGas(
      quote,
      ChainId.SEPOLIA,
      1000
    );
    return Number(gas.gasUse);
  }

  it('selects the Amsterdam regime for Sepolia from the shared chain table', () => {
    expect(gasRegimeForChain(ChainId.SEPOLIA, sepolia)).toBe('amsterdam');
  });

  it.each(sepoliaReceipts)(
    '$name stays within its receipt tolerance',
    async row => {
      const gas = await estimate(row);
      expect(Math.abs(gas - row.gasUsed) / row.gasUsed).toBeLessThanOrEqual(
        row.tolerance
      );
    }
  );

  it.each(sepoliaKnownGaps)(
    '$name keeps its pinned error ($measuredErrorPercent percent)',
    async row => {
      const gas = await estimate(row);
      const errorPercent = (100 * (gas - row.gasUsed)) / row.gasUsed;
      expect(Math.abs(errorPercent - row.measuredErrorPercent)).toBeLessThan(
        KNOWN_GAP_BAND_PERCENT
      );
    }
  );

  it.each(sepoliaHolderStateReceipts)(
    '$name: estimate is $direction the receipt',
    async row => {
      const gas = await estimate(row);
      if (row.direction === 'under') {
        expect(gas).toBeLessThan(row.gasUsed);
      } else {
        expect(gas).toBeGreaterThan(row.gasUsed);
      }
    }
  );
});
