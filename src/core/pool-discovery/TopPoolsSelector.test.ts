import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import {
  AggHooksTopPoolsSelector,
  BasicTopPoolsSelector,
  getPoolTVL,
  buildTokenPoolIndex,
  findTopUnselectedPoolsForPairs,
  getLowercasedPoolIdSet,
  getMaxFilteredPoolCount,
  MAX_MANUAL_DIRECT_PAIRS_FALLBACK,
  METRIC_BLOCKED_ROUTING_TOKEN_POOL,
  METRIC_NON_CANONICAL_POOL,
  SELECTION_VIEW_BUILD_CHUNK_SIZE,
} from './TopPoolsSelector';
import {defaultPoolSelectionConfig} from '../../lib/config';
import {
  AGG_HOOKS_ON_MAINNET,
  FLUID_DEX_LITE,
  STABLE_SWAP_NG,
} from '../../lib/poolCaching/util/aggHooksAddressesAllowlist';
import {
  DUALPOOL_HOOK_ON_MAINNET,
  LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
} from '../../lib/poolCaching/util/hooksAddressesAllowlist';
import {buildMetricKey, ChainId} from '../../lib/config';
import {Context} from '@uniswap/lib-uni/context';
import {Address} from '../../models/address/Address';
import {IChainRepository} from '../../stores/chain/IChainRepository';
import {
  markPoolsArrayMemoStable,
  PoolsForTokensCacheSkipReason,
  UniPoolInfo,
  V2PoolInfo,
  V3PoolInfo,
  V4PoolInfo,
} from './interface';
import {HardcodedChainRepository} from '../../stores/chain/hardcoded/HardcodedChainRepository';
import {
  createNamespaceContext,
  EMPTY_NAMESPACE_CONTEXT,
  ExperimentalHooksNamespace,
  PermissionedHooksNamespace,
} from '../../models/hooks/namespaces';
import {
  BASE_TOKENS_PER_CHAIN,
  WRAPPED_NATIVE_CURRENCY,
} from '../../lib/tokenUtils';
import {HooksOptions} from 'src/models/hooks/HooksOptions';
import {EXPERIMENT_HOOKS, Experiment} from 'src/models/hooks/Experiment';
import {ADDRESS_ZERO} from '@uniswap/router-sdk';
import {
  poolSelectionConfig,
  aggHooksPoolSelectionPerChainConfig,
  IPoolSelectionConfig,
} from 'src/lib/config';
import {Protocol} from 'src/models/pool/Protocol';
import {FeatureGatedTokensRepository} from '../../stores/compliance/FeatureGatedTokensRepository';
import {
  CanonicalPools,
  CanonicalPoolsCondition,
} from '../../lib/CanonicalPools';
import {
  createUsdtV3Pools,
  USDT,
  WETH_USDT_FEE_100_POOL_ID,
  WETH_USDT_FEE_3000_POOL_ID,
} from '../../../tests/fixtures/v3UsdtBaseTokenPools';
import {V4Pool} from '../../models/pool/V4Pool';
import {FeatureGatedTokensFetcher} from '../../stores/compliance/FeatureGatedTokensFetcher';
import {S3FeatureGatedTokensFetcher} from '../../stores/compliance/S3FeatureGatedTokensFetcher';
import {
  buildTestContext,
  TestContext,
  TestLogger,
  TestMetric,
} from '@uniswap/lib-testhelpers';
import {MetricOptions} from '@uniswap/lib-uni';
import {Context as UniContext} from '@uniswap/lib-uni/context';
import {EventLoopSlicer} from '../../lib/eventLoopSlicer';
import {createErc4626RegistrySnapshot} from '../registry/Erc4626WrapperRegistry';
import {FakeCanonicalPoolsConditionReader} from '../../../tests/test-utils/FakeCanonicalPoolsConditionReader';
import {
  createSendToUsdtV4Pools,
  ETH_USDT_FEE_100_POOL_ID,
  SEND,
  USDT,
} from '../../../tests/fixtures/v4NativeBasePools';

describe('BasicTopPoolsSelector', () => {
  let chainRepository: IChainRepository;
  let selector: BasicTopPoolsSelector;
  let ctx: Context;
  let mockV2Pool: V2PoolInfo;
  let mockV3Pool: V3PoolInfo;
  let mockV4Pool: V4PoolInfo;
  let mockV4PoolWithHooks: V4PoolInfo;

  beforeEach(() => {
    chainRepository = new HardcodedChainRepository();
    selector = new BasicTopPoolsSelector(
      chainRepository,
      poolSelectionConfig,
      FeatureGatedTokensRepository.empty()
    );

    ctx = buildTestContext();

    mockV2Pool = {
      id: '0x123',
      token0: {id: '0x0000000000000000000000000000000000000001'},
      token1: {id: '0x0000000000000000000000000000000000000002'},
      reserveUSD: 1000,
      supply: 10000,
      reserve: 10000,
    } as V2PoolInfo;

    mockV3Pool = {
      id: '0x456',
      token0: {id: '0x0000000000000000000000000000000000000001'},
      token1: {id: '0x0000000000000000000000000000000000000002'},
      tvlUSD: 2000,
      feeTier: '3000',
      liquidity: '10000',
      tvlETH: 10000,
    } as V3PoolInfo;

    mockV4Pool = {
      id: '0x789',
      token0: {id: '0x0000000000000000000000000000000000000001'},
      token1: {id: '0x0000000000000000000000000000000000000002'},
      tvlUSD: 3000,
      feeTier: '3000',
      tickSpacing: '60',
      hooks: '0x0000000000000000000000000000000000000000',
      liquidity: '10000',
      tvlETH: 10000,
    } as V4PoolInfo;

    mockV4PoolWithHooks = {
      id: '0x890',
      token0: {id: '0x0000000000000000000000000000000000000001'},
      token1: {id: '0x0000000000000000000000000000000000000002'},
      tvlUSD: 3000,
      feeTier: '3000',
      tickSpacing: '60',
      hooks: '0x1234567890123456789012345678901234567890',
      liquidity: '10000',
      tvlETH: 10000,
    } as V4PoolInfo;
  });

  // Several blocks below inject canonical-pools entries; one reset here
  // keeps a leaked entry from silently dropping pools in unrelated tests.
  afterEach(() => {
    CanonicalPools.__TEST_ONLY__injectTestData();
  });

  describe('getPoolTVL', () => {
    it('should return reserve for V2 pools', () => {
      expect(getPoolTVL(mockV2Pool)).toBe(1000);
    });

    it('should return tvlUSD for V3/V4 pools', () => {
      expect(getPoolTVL(mockV3Pool)).toBe(2000);
      expect(getPoolTVL(mockV4Pool)).toBe(3000);
    });
  });

  describe('buildTokenPoolIndex', () => {
    it('should build correct token-to-pool index for single pool', () => {
      const pools = [mockV2Pool];
      const index = buildTokenPoolIndex(pools);

      const token0Id = mockV2Pool.token0.id.toLowerCase();
      const token1Id = mockV2Pool.token1.id.toLowerCase();

      // Check token-to-pools mapping
      expect(index.tokenToPools.has(token0Id)).toBe(true);
      expect(index.tokenToPools.has(token1Id)).toBe(true);
      expect(index.tokenToPools.get(token0Id)).toEqual([mockV2Pool]);
      expect(index.tokenToPools.get(token1Id)).toEqual([mockV2Pool]);
    });

    it('should build correct token-to-pool index for multiple pools', () => {
      const pool1 = {
        ...mockV2Pool,
        id: '0x123',
        token0: {id: '0x0000000000000000000000000000000000000001'},
        token1: {id: '0x0000000000000000000000000000000000000002'},
      };
      const pool2 = {
        ...mockV3Pool,
        id: '0x456',
        token0: {id: '0x0000000000000000000000000000000000000001'}, // Same as pool1
        token1: {id: '0x0000000000000000000000000000000000000003'},
      };
      const pool3 = {
        ...mockV4Pool,
        id: '0x789',
        token0: {id: '0x0000000000000000000000000000000000000002'}, // Same as pool1
        token1: {id: '0x0000000000000000000000000000000000000003'}, // Same as pool2
      };

      const pools = [pool1, pool2, pool3];
      const index = buildTokenPoolIndex(pools);

      const token1Id =
        '0x0000000000000000000000000000000000000001'.toLowerCase();
      const token2Id =
        '0x0000000000000000000000000000000000000002'.toLowerCase();
      const token3Id =
        '0x0000000000000000000000000000000000000003'.toLowerCase();

      // Check token-to-pools mapping
      expect(index.tokenToPools.get(token1Id)).toEqual([pool1, pool2]);
      expect(index.tokenToPools.get(token2Id)).toEqual([pool1, pool3]);
      expect(index.tokenToPools.get(token3Id)).toEqual([pool2, pool3]);
    });

    it('should handle case-insensitive token addresses', () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: '0xABCDEF1234567890ABCDEF1234567890ABCDEF12'},
        token1: {id: '0xabcdef1234567890abcdef1234567890abcdef12'}, // Same address, different case
      };
      const pools = [pool];
      const index = buildTokenPoolIndex(pools);

      const tokenId = '0xabcdef1234567890abcdef1234567890abcdef12';

      // Both tokens should map to the same pools since they're the same address
      expect(index.tokenToPools.get(tokenId)).toEqual([pool, pool]);
      expect(index.tokenToPools.size).toBe(1); // Only one unique token
    });

    it('should handle empty pools array', () => {
      const index = buildTokenPoolIndex([]);

      expect(index.tokenToPools.size).toBe(0);
    });

    it('should handle pools with duplicate tokens', () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: '0x0000000000000000000000000000000000000001'},
        token1: {id: '0x0000000000000000000000000000000000000001'}, // Same as token0
      };
      const pools = [pool];
      const index = buildTokenPoolIndex(pools);

      const tokenId =
        '0x0000000000000000000000000000000000000001'.toLowerCase();

      // Token should appear twice in its own pool list
      expect(index.tokenToPools.get(tokenId)).toEqual([pool, pool]);
      expect(index.tokenToPools.size).toBe(1); // Only one unique token
    });

    it('should handle mixed pool types (V2, V3, V4)', () => {
      const v2Pool = {
        ...mockV2Pool,
        id: '0x123',
        token0: {id: '0x0000000000000000000000000000000000000001'},
        token1: {id: '0x0000000000000000000000000000000000000002'},
      };
      const v3Pool = {
        ...mockV3Pool,
        id: '0x456',
        token0: {id: '0x0000000000000000000000000000000000000002'}, // Same as v2Pool token1
        token1: {id: '0x0000000000000000000000000000000000000003'},
      };
      const v4Pool = {
        ...mockV4Pool,
        id: '0x789',
        token0: {id: '0x0000000000000000000000000000000000000001'}, // Same as v2Pool token0
        token1: {id: '0x0000000000000000000000000000000000000003'}, // Same as v3Pool token1
      };

      const pools = [v2Pool, v3Pool, v4Pool];
      const index = buildTokenPoolIndex(pools);

      const token1Id =
        '0x0000000000000000000000000000000000000001'.toLowerCase();
      const token2Id =
        '0x0000000000000000000000000000000000000002'.toLowerCase();
      const token3Id =
        '0x0000000000000000000000000000000000000003'.toLowerCase();

      // Check that all pool types are handled correctly
      expect(index.tokenToPools.get(token1Id)).toEqual([v2Pool, v4Pool]);
      expect(index.tokenToPools.get(token2Id)).toEqual([v2Pool, v3Pool]);
      expect(index.tokenToPools.get(token3Id)).toEqual([v3Pool, v4Pool]);
    });
  });

  describe('findTopUnselectedPoolsForPairs', () => {
    const tokenA = '0x000000000000000000000000000000000000000a';
    const tokenB = '0x000000000000000000000000000000000000000b';
    const tokenC = '0x000000000000000000000000000000000000000c';
    const pairAB = {tokenALower: tokenA, tokenBLower: tokenB};
    const admitAll = () => true;

    const v3PoolWith = (
      id: string,
      token0: string,
      token1: string,
      tvlUSD: number
    ): V3PoolInfo => ({
      ...mockV3Pool,
      id,
      token0: {id: token0},
      token1: {id: token1},
      tvlUSD,
    });

    it('returns the highest-TVL pool containing both tokens in either order', () => {
      const low = v3PoolWith('0xa1', tokenA, tokenB, 100);
      const high = v3PoolWith('0xa2', tokenB, tokenA, 500);
      const otherPair = v3PoolWith('0xa3', tokenA, tokenC, 10_000);

      expect(
        findTopUnselectedPoolsForPairs(
          [low, otherPair, high],
          [pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([high]);
    });

    it('ranks V2 pools by reserveUSD', () => {
      const low = {
        ...mockV2Pool,
        id: '0xb1',
        token0: {id: tokenA},
        token1: {id: tokenB},
        reserveUSD: 100,
      };
      const high = {...low, id: '0xb2', reserveUSD: 900};

      expect(
        findTopUnselectedPoolsForPairs(
          [low, high],
          [pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([high]);
    });

    it('skips pools whose lowercased id is already selected', () => {
      const selected = v3PoolWith('0xAbC1', tokenA, tokenB, 500);
      const fallback = v3PoolWith('0xabc2', tokenA, tokenB, 100);

      expect(
        findTopUnselectedPoolsForPairs(
          [selected, fallback],
          [pairAB],
          new Set(['0xabc1']),
          admitAll
        )
      ).toStrictEqual([fallback]);
    });

    it('matches checksummed pool token ids against lowercase query tokens', () => {
      const checksummed = v3PoolWith(
        '0xa1',
        '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
        '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
        100
      );

      expect(
        findTopUnselectedPoolsForPairs(
          [checksummed],
          [
            {
              tokenALower: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
              tokenBLower: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2',
            },
          ],
          new Set(),
          admitAll
        )
      ).toStrictEqual([checksummed]);
    });

    it('keeps the earliest pool on equal TVL', () => {
      const first = v3PoolWith('0xa1', tokenA, tokenB, 100);
      const second = v3PoolWith('0xa2', tokenA, tokenB, 100);

      expect(
        findTopUnselectedPoolsForPairs(
          [first, second],
          [pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([first]);
    });

    it('ranks a non-finite TVL below every finite one', () => {
      const unpriced = v3PoolWith('0xa1', tokenA, tokenB, Number.NaN);
      const priced = v3PoolWith('0xa2', tokenA, tokenB, 1);

      expect(
        findTopUnselectedPoolsForPairs(
          [unpriced, priced],
          [pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([priced]);
      // Still selectable when it is the only match.
      expect(
        findTopUnselectedPoolsForPairs(
          [unpriced],
          [pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([unpriced]);
    });

    it('answers each pair independently in one call', () => {
      const poolAB = v3PoolWith('0xa1', tokenA, tokenB, 100);
      const poolAC = v3PoolWith('0xa2', tokenA, tokenC, 200);

      expect(
        findTopUnselectedPoolsForPairs(
          [poolAB, poolAC],
          [pairAB, {tokenALower: tokenC, tokenBLower: tokenA}, pairAB],
          new Set(),
          admitAll
        )
      ).toStrictEqual([poolAB, poolAC, poolAB]);
    });

    it('returns undefined for a pair no unselected pool contains', () => {
      const onlyAC = v3PoolWith('0xa1', tokenA, tokenC, 100);
      const selected = v3PoolWith('0xa2', tokenA, tokenB, 100);

      expect(
        findTopUnselectedPoolsForPairs(
          [onlyAC, selected],
          [pairAB],
          new Set(['0xa2']),
          admitAll
        )
      ).toStrictEqual([undefined]);
      expect(
        findTopUnselectedPoolsForPairs([onlyAC], [], new Set(), admitAll)
      ).toStrictEqual([]);
    });

    it('skips pools the eligibility check rejects', () => {
      const higherRejected = v3PoolWith('0xa1', tokenA, tokenB, 500);
      const lowerAdmitted = v3PoolWith('0xa2', tokenA, tokenB, 100);

      expect(
        findTopUnselectedPoolsForPairs(
          [higherRejected, lowerAdmitted],
          [pairAB],
          new Set(),
          pool => pool !== higherRejected
        )
      ).toStrictEqual([lowerAdmitted]);
    });

    it('checks eligibility only for matching unselected pools, once each', () => {
      const matchesBothPairs = v3PoolWith('0xa1', tokenA, tokenB, 100);
      const matchesNeither = v3PoolWith('0xa2', tokenA, tokenC, 100);
      const selected = v3PoolWith('0xa3', tokenA, tokenB, 900);
      const checked: string[] = [];

      findTopUnselectedPoolsForPairs(
        [matchesBothPairs, matchesNeither, selected],
        // The same pair twice: one pool answering two lookups.
        [pairAB, {tokenALower: tokenB, tokenBLower: tokenA}],
        new Set(['0xa3']),
        pool => {
          checked.push(pool.id);
          return true;
        }
      );

      expect(checked).toStrictEqual(['0xa1']);
    });

    it('picks the same pools as intersecting a token index over the snapshot', () => {
      // Deterministic 31-bit LCG. `Math.imul` keeps the product's low 32 bits
      // exact (a float multiply loses them past 2^53), which is all a mod-2^31
      // LCG needs. The high bits are used because a power-of-two LCG's low
      // bits cycle with a short period.
      let seed = 42;
      const nextInt = (bound: number) => {
        seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
        return (seed >>> 16) % bound;
      };
      // Random per-character casing, so the lowercase normalization on token
      // and pool ids is exercised rather than passed through.
      const randomlyCased = (hex: string) =>
        hex.replace(/[a-f]/g, char =>
          nextInt(2) === 0 ? char : char.toUpperCase()
        );
      const tokensLower = Array.from(
        {length: 12},
        (_, index) => `0x${(index + 0xa0).toString(16).padStart(40, 'c')}`
      );
      const pools = Array.from({length: 400}, (_, index) =>
        v3PoolWith(
          randomlyCased(`0x${(index + 0xabc).toString(16)}`),
          randomlyCased(tokensLower[nextInt(tokensLower.length)]),
          randomlyCased(tokensLower[nextInt(tokensLower.length)]),
          // Few distinct TVLs so ties are exercised alongside ranking.
          nextInt(8) * 100
        )
      );
      // Guards the fixture itself: a degenerate generator would leave the
      // ranking untested while the sweep still passed.
      expect(new Set(pools.map(getPoolTVL)).size).toBe(8);
      // Each side on its own: a degenerate token1 draw would otherwise hide
      // behind a healthy token0 one.
      expect(
        new Set(pools.map(pool => pool.token0.id.toLowerCase())).size
      ).toBe(tokensLower.length);
      expect(
        new Set(pools.map(pool => pool.token1.id.toLowerCase())).size
      ).toBe(tokensLower.length);

      const selectedPoolIdsLower = new Set(
        pools
          .filter((_, index) => index % 5 === 0)
          .map(pool => pool.id.toLowerCase())
      );
      const index = buildTokenPoolIndex(pools);
      // The removed algorithm: intersect the two tokens' pool lists by
      // lowercased id, drop selected ids, stable-sort by TVL, take the first.
      const expectedFor = (first: string, second: string) => {
        const secondPoolIdsLower = new Set(
          (index.tokenToPools.get(second) ?? []).map(pool =>
            pool.id.toLowerCase()
          )
        );
        return (index.tokenToPools.get(first) ?? [])
          .filter(pool => {
            const poolIdLower = pool.id.toLowerCase();
            return (
              !selectedPoolIdsLower.has(poolIdLower) &&
              secondPoolIdsLower.has(poolIdLower)
            );
          })
          .sort((a, b) => getPoolTVL(b) - getPoolTVL(a))[0];
      };

      const pairs = tokensLower.flatMap(first =>
        tokensLower.map(second => ({tokenALower: first, tokenBLower: second}))
      );
      const expected = pairs.map(pair =>
        expectedFor(pair.tokenALower, pair.tokenBLower)
      );
      expect(
        expected.filter(pool => pool !== undefined).length
      ).toBeGreaterThan(pairs.length / 2);
      // Every pair answered in a single pass, as the caller does.
      expect(
        findTopUnselectedPoolsForPairs(
          pools,
          pairs,
          selectedPoolIdsLower,
          admitAll
        )
      ).toStrictEqual(expected);
    });
  });

  describe('filterPools', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should filter and return pools for V2 protocol', async () => {
      const pools = [mockV2Pool];
      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V2,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    describe('routing block list on every hop', () => {
      const hookr = '0x18e674231a58c239dc7daedcffe15ec3a24cff5c';
      const wHookrChecksummed = '0x0cB7b36476d577C683f7Ec03994ddC0e006a97bd';
      const weth = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
      const hookrWethPoolId = '0xd8b750f564321ce68b4b3d8498616da96fad798d';
      const v3Pool = (
        id: string,
        token0: string,
        token1: string,
        tvlUSD: number
      ): V3PoolInfo => ({
        id,
        token0: {id: token0},
        token1: {id: token1},
        tvlUSD,
        feeTier: '100',
        liquidity: '10000',
        tvlETH: tvlUSD,
      });
      // The wrapper's pools outrank the direct pool on TVL, so only the
      // block list keeps them out of the tokenIn, tokenOut and top-TVL picks.
      // wHOOKR appears checksummed in one pool and lowercase in the other.
      const buildUniverse = () => [
        v3Pool(
          '0xdd0ebece3c0cca47a21e552da73a8a0a1f14f613',
          hookr,
          wHookrChecksummed,
          1_000_000
        ),
        v3Pool(
          '0x7aa37359d6d6ed87f6762b91ba3d57bcac91dac3',
          wHookrChecksummed.toLowerCase(),
          weth,
          1_000_000
        ),
        v3Pool(hookrWethPoolId, hookr, weth, 1_000),
      ];
      const carriesWHookr = (pool: UniPoolInfo) =>
        [pool.token0.id, pool.token1.id].some(
          token => token.toLowerCase() === wHookrChecksummed.toLowerCase()
        );

      it.each([
        ['legacy path', false],
        ['selection view', true],
      ])(
        'never selects a pool through wHOOKR on Robinhood (%s)',
        async (_label, snapshotMemoEnabled) => {
          const robinhoodSelector = new BasicTopPoolsSelector(
            chainRepository,
            poolSelectionConfig,
            FeatureGatedTokensRepository.empty(),
            snapshotMemoEnabled
          );
          const pools = buildUniverse();
          markPoolsArrayMemoStable(pools);
          const metricCtx = buildTestContext();

          const result = await robinhoodSelector.filterPools(
            pools,
            ChainId.ROBINHOOD,
            new Address(hookr),
            new Address(weth),
            Protocol.V3,
            undefined,
            EMPTY_NAMESPACE_CONTEXT,
            metricCtx,
            {shouldUseCache: true}
          );

          expect(result.filter(carriesWHookr)).toEqual([]);
          expect(result.map(pool => pool.id)).toContain(hookrWethPoolId);
          expect(
            metricCtx.metrics.countStore[METRIC_BLOCKED_ROUTING_TOKEN_POOL]
          ).toBe(2);
        }
      );

      it('generates no direct-pair probes for a pair with a blocked token', async () => {
        const generated = await selector['manuallyGenerateDirectPairs'](
          Protocol.V3,
          ChainId.ROBINHOOD,
          wHookrChecksummed,
          weth,
          new Set<string>()
        );
        const control = await selector['manuallyGenerateDirectPairs'](
          Protocol.V3,
          ChainId.ROBINHOOD,
          hookr,
          weth,
          new Set<string>()
        );

        expect(generated).toEqual([]);
        expect(control.length).toBeGreaterThan(0);
      });

      it('selects the same wrapper pools on a chain where wHOOKR is not listed', async () => {
        const metricCtx = buildTestContext();
        const result = await selector.filterPools(
          buildUniverse(),
          ChainId.MAINNET,
          new Address(hookr),
          new Address(weth),
          Protocol.V3,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          metricCtx,
          {shouldUseCache: true}
        );

        expect(result.filter(carriesWHookr)).toHaveLength(2);
        expect(
          metricCtx.metrics.countStore[METRIC_BLOCKED_ROUTING_TOKEN_POOL]
        ).toBeUndefined();
      });
    });

    it('drops a direct pair that is non-canonical for a listed token and keeps the canonical one', async () => {
      // Both V4 mocks pair token ...01 with ...02; only the hookless one is
      // canonical, so the hooked one must not survive selection.
      CanonicalPools.__TEST_ONLY__injectTestData({
        [ChainId.MAINNET]: {
          '0x0000000000000000000000000000000000000001': [mockV4Pool.id],
        },
      });

      const result = await selector.filterPools(
        [mockV4PoolWithHooks, mockV4Pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.HOOKS_INCLUSIVE,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result.map(pool => pool.id)).toEqual([mockV4Pool.id]);
      expect(
        (ctx as TestContext).metrics.countStore[METRIC_NON_CANONICAL_POOL]
      ).toBe(1);
    });

    it('should filter and return pools for V3 protocol', async () => {
      const otherV3Pool = {
        id: '0x345',
        token0: {id: '0x0000000000000000000000000000000000000003'},
        token1: {id: '0x0000000000000000000000000000000000000004'},
        tvlUSD: 2000,
        feeTier: '3000',
        liquidity: '10000',
        tvlETH: 10000,
      } as V3PoolInfo;
      const pools = [otherV3Pool];
      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V3,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(5);
      expect(result[0].id).toBe('0x345');
      expect(result[1].id).toBe('0x9257e4FDc64790015E8e372348a8069EDf95807c');
    });

    it('should filter and return pools for V4 protocol', async () => {
      const pools = [mockV4Pool];
      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x789');
    });

    it('should not generate direct pairs when no direct pools are provided', async () => {
      const result = await selector.filterPools(
        [mockV2Pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V2,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect(result[0].token0.id).toBe(
        '0x0000000000000000000000000000000000000001'
      );
      expect(result[0].token1.id).toBe(
        '0x0000000000000000000000000000000000000002'
      );
      expect(result[0].id).toBe(mockV2Pool.id);
    });

    it('should generate empty set when no pools are provided', async () => {
      const result = await selector.filterPools(
        [],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V2,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(0);
    });

    it('should not filter any pools when hooksOptions is HOOKS_INCLUSIVE', async () => {
      const pools = [
        {
          ...mockV4PoolWithHooks,
        },
        {
          ...mockV4Pool,
          hooks: ADDRESS_ZERO, // Zero hooks address
        },
      ];

      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.HOOKS_INCLUSIVE,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(2);
      expect((result[0] as V4PoolInfo).hooks).toBe(
        '0x1234567890123456789012345678901234567890'
      );
      expect((result[1] as V4PoolInfo).hooks).toBe(ADDRESS_ZERO);
    });

    it('should filter out pools with hooks when hooksOptions is NO_HOOKS', async () => {
      const pools = [
        {
          ...mockV4PoolWithHooks,
        },
        {
          ...mockV4Pool,
          hooks: ADDRESS_ZERO, // Zero hooks address
        },
      ];

      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.NO_HOOKS,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect((result[0] as V4PoolInfo).hooks).toBe(ADDRESS_ZERO);
    });

    it('should filter out pools with hooks when hooksOptions is HOOKS_ONLY', async () => {
      const pools = [
        {
          ...mockV4PoolWithHooks,
        },
        {
          ...mockV4Pool,
          hooks: ADDRESS_ZERO, // Zero hooks address
        },
      ];

      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.HOOKS_ONLY,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect((result[0] as V4PoolInfo).hooks).toBe(
        '0x1234567890123456789012345678901234567890'
      );
    });

    describe('native base-token pools', () => {
      const ETH_USDT_FEE_90000_POOL_ID =
        '0x727aeec5b86306d701bf6713433b52b72036a706fa9ec85669aa227a868540e6';
      const ETH_USDT_FEE_60000_POOL_ID =
        '0x4b416dfe2e393b028bdb3faa7160e178938d7279ed8fb5919bb1eb8a1203d380';

      it('selects the native ETH/USDT fee 100 pool for a SEND -> USDT request', async () => {
        const result = await selector.filterPools(
          createSendToUsdtV4Pools(),
          ChainId.MAINNET,
          new Address(SEND),
          new Address(USDT),
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );
        const resultIds = result.map(pool => pool.id);

        // The earlier stages take ETH/USDT fee 3000, 500 and 20000. The
        // native allotment appends the next three by TVL after them.
        expect(resultIds.slice(-3)).toEqual([
          ETH_USDT_FEE_100_POOL_ID,
          ETH_USDT_FEE_90000_POOL_ID,
          ETH_USDT_FEE_60000_POOL_ID,
        ]);
        expect(resultIds.slice(0, -3)).not.toContain(ETH_USDT_FEE_100_POOL_ID);
        expect(new Set(resultIds).size).toBe(resultIds.length);
      });
    });

    describe('agg hook exclusion', () => {
      const aggHookAddress = FLUID_DEX_LITE[0].toLowerCase();
      const nonAggHookAddress = '0x1234567890123456789012345678901234567890';

      it('should exclude V4 pools whose hook is an agg hook address', async () => {
        const aggHookPool: V4PoolInfo = {
          id: '0xagg',
          token0: {id: tokenIn.address},
          token1: {id: tokenOut.address},
          hooks: aggHookAddress,
          feeTier: '3000',
          tickSpacing: '60',
          liquidity: '10000',
          tvlETH: 9999,
          tvlUSD: 9999,
        } as V4PoolInfo;

        const result = await selector.filterPools(
          [aggHookPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const ids = result.map(p => p.id);
        expect(ids).not.toContain('0xagg');
        expect(ids).toContain(mockV4Pool.id);
      });

      it('should exclude all agg hook families (FLUID_DEX_LITE and STABLE_SWAP_NG)', async () => {
        const fluidPool: V4PoolInfo = {
          ...mockV4Pool,
          id: '0xfluid',
          hooks: FLUID_DEX_LITE[0].toLowerCase(),
        } as V4PoolInfo;
        const stablePool: V4PoolInfo = {
          ...mockV4Pool,
          id: '0xstable',
          hooks: STABLE_SWAP_NG[0].toLowerCase(),
        } as V4PoolInfo;

        const result = await selector.filterPools(
          [fluidPool, stablePool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const ids = result.map(p => p.id);
        expect(ids).not.toContain('0xfluid');
        expect(ids).not.toContain('0xstable');
        expect(ids).toContain(mockV4Pool.id);
      });

      it('should keep V4 pools with non-agg hook addresses', async () => {
        const nonAggPool: V4PoolInfo = {
          ...mockV4Pool,
          id: '0xnonagg',
          hooks: nonAggHookAddress,
        } as V4PoolInfo;

        const result = await selector.filterPools(
          [nonAggPool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain('0xnonagg');
      });

      it('should exclude agg hook pools even when hooksOptions is HOOKS_INCLUSIVE', async () => {
        const aggHookPool: V4PoolInfo = {
          ...mockV4Pool,
          id: '0xagg_inclusive',
          hooks: aggHookAddress,
        } as V4PoolInfo;

        const result = await selector.filterPools(
          [aggHookPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const ids = result.map(p => p.id);
        expect(ids).not.toContain('0xagg_inclusive');
        expect(ids).toContain(mockV4Pool.id);
      });

      it('should exclude agg hook pools even when hooksOptions is HOOKS_ONLY', async () => {
        const aggHookPool: V4PoolInfo = {
          ...mockV4Pool,
          id: '0xagg_hooks_only',
          hooks: aggHookAddress,
        } as V4PoolInfo;

        const result = await selector.filterPools(
          [aggHookPool, mockV4PoolWithHooks],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_ONLY,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const ids = result.map(p => p.id);
        expect(ids).not.toContain('0xagg_hooks_only');
        // mockV4PoolWithHooks has a non-agg non-zero hook → survives HOOKS_ONLY
        expect(ids).toContain(mockV4PoolWithHooks.id);
      });

      it('should not affect non-V4 protocols', async () => {
        // V2/V3 pools have no hooks field — agg hook exclusion must not touch them
        const result = await selector.filterPools(
          [mockV2Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V2,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain(mockV2Pool.id);
      });
    });

    describe('permissioned hook drop', () => {
      // Sepolia is the only chain with permissionedHookAddress configured.
      const SEPOLIA_PERMISSIONED_HOOK =
        '0x2435accb60e5feead7b670c35a02b0de101a4880';
      const sepoliaTokenIn = new Address(
        '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14'
      );
      const sepoliaTokenOut = new Address(
        '0x41C0d18d34C61e36145491a6e5cf971819f14159'
      );

      const makePermissionedPool = (id = '0xperm'): V4PoolInfo =>
        ({
          id,
          token0: {id: sepoliaTokenIn.address.toLowerCase()},
          token1: {id: sepoliaTokenOut.address.toLowerCase()},
          hooks: SEPOLIA_PERMISSIONED_HOOK,
          feeTier: '3000',
          tickSpacing: '60',
          liquidity: '10000',
          tvlETH: 5000,
          tvlUSD: 5000,
        }) as V4PoolInfo;

      const makeNonPermissionedPool = (id = '0xnorm'): V4PoolInfo =>
        ({
          id,
          token0: {id: sepoliaTokenIn.address.toLowerCase()},
          token1: {id: sepoliaTokenOut.address.toLowerCase()},
          hooks: ADDRESS_ZERO,
          feeTier: '3000',
          tickSpacing: '60',
          liquidity: '10000',
          tvlETH: 5000,
          tvlUSD: 5000,
        }) as V4PoolInfo;

      it('drops permissioned pool when namespace is inactive', async () => {
        const permPool = makePermissionedPool();
        const normalPool = makeNonPermissionedPool();

        const result = await selector.filterPools(
          [permPool, normalPool],
          ChainId.SEPOLIA,
          sepoliaTokenIn,
          sepoliaTokenOut,
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const ids = result.map(p => p.id);
        expect(ids).not.toContain('0xperm');
        expect(ids).toContain('0xnorm');
      });

      it('keeps permissioned pool when namespace is active', async () => {
        const permPool = makePermissionedPool();
        const nsCtx = createNamespaceContext([
          new PermissionedHooksNamespace(),
        ]);

        const result = await selector.filterPools(
          [permPool],
          ChainId.SEPOLIA,
          sepoliaTokenIn,
          sepoliaTokenOut,
          Protocol.V4,
          undefined,
          nsCtx,
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain('0xperm');
      });

      it('does not affect chains without permissionedHookAddress configured', async () => {
        // Mainnet chain doesn't set permissionedHookAddress, so a pool
        // with the same hook address shouldn't be dropped on Mainnet.
        const poolWithSepoliaHook = makePermissionedPool();
        // Override token addresses to mainnet (avoid unsupported-token filter).
        const mainnetPool: V4PoolInfo = {
          ...poolWithSepoliaHook,
          token0: {id: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'}, // WETH
          token1: {id: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'}, // USDC
        };

        const result = await selector.filterPools(
          [mainnetPool],
          ChainId.MAINNET,
          new Address('0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'),
          new Address('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'),
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain('0xperm');
      });
    });

    describe('experiment manual append', () => {
      // The registry ships empty (no live experiment), so register a fixture
      // hook for the duration of this block to exercise the append path.
      const experimentHookAddress =
        '0x00000000000000000000000000000000000000c0';
      beforeAll(() => {
        EXPERIMENT_HOOKS[Experiment.GuideStar_Stable_Stable] = [
          experimentHookAddress,
        ];
      });
      afterAll(() => {
        delete EXPERIMENT_HOOKS[Experiment.GuideStar_Stable_Stable];
      });

      const makeExperimentPool = (
        id: string,
        hooks: string,
        tvlUSD = 0
      ): V4PoolInfo =>
        ({
          id,
          token0: {id: '0x0000000000000000000000000000000000000099'},
          token1: {id: '0x0000000000000000000000000000000000000098'},
          hooks,
          feeTier: '3000',
          tickSpacing: '60',
          liquidity: '10000',
          tvlETH: tvlUSD / 1000,
          tvlUSD,
        }) as V4PoolInfo;

      it('appends a V4 pool with matching experiment hook even when TVL is tiny', async () => {
        const tinyExperimentPool = makeExperimentPool(
          '0xexp',
          experimentHookAddress,
          /* tvlUSD= */ 1
        );

        const result = await selector.filterPools(
          [tinyExperimentPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          createNamespaceContext([
            new ExperimentalHooksNamespace(Experiment.GuideStar_Stable_Stable),
          ]),
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain('0xexp');
      });

      it('does not append an experiment pool that is non-canonical for its token', async () => {
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {
            '0x0000000000000000000000000000000000000099': ['0xcanonical'],
          },
        });
        const tinyExperimentPool = makeExperimentPool(
          '0xexp',
          experimentHookAddress,
          /* tvlUSD= */ 1
        );

        const result = await selector.filterPools(
          [tinyExperimentPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          createNamespaceContext([
            new ExperimentalHooksNamespace(Experiment.GuideStar_Stable_Stable),
          ]),
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).not.toContain('0xexp');
        expect(result.map(p => p.id)).toContain(mockV4Pool.id);
      });

      describe('routing block list', () => {
        const hookr = '0x18e674231a58c239dc7daedcffe15ec3a24cff5c';
        const wHookrChecksummed = '0x0cB7b36476d577C683f7Ec03994ddC0e006a97bd';
        const weth = '0x0bd7d308f8e1639fab988df18a8011f41eacad73';
        const experimentPoolWith = (
          id: string,
          token0: string,
          token1: string
        ): V4PoolInfo => ({
          ...makeExperimentPool(id, experimentHookAddress, /* tvlUSD= */ 1),
          token0: {id: token0},
          token1: {id: token1},
        });
        const filterWithExperiment = (
          pools: UniPoolInfo[],
          chainId: ChainId,
          metricCtx: Context
        ) =>
          selector.filterPools(
            pools,
            chainId,
            tokenIn,
            tokenOut,
            Protocol.V4,
            HooksOptions.HOOKS_INCLUSIVE,
            createNamespaceContext([
              new ExperimentalHooksNamespace(
                Experiment.GuideStar_Stable_Stable
              ),
            ]),
            metricCtx,
            {shouldUseCache: true}
          );

        it('does not append an experiment pool through wHOOKR on Robinhood', async () => {
          // wHOOKR is checksummed here; the block list stores it lowercase.
          const wrapperPool = experimentPoolWith(
            '0xexp_whookr',
            hookr,
            wHookrChecksummed
          );
          const controlPool = experimentPoolWith('0xexp_hookr', hookr, weth);
          const metricCtx = buildTestContext();

          const result = await filterWithExperiment(
            [wrapperPool, controlPool, mockV4Pool],
            ChainId.ROBINHOOD,
            metricCtx
          );

          expect(result.map(p => p.id)).not.toContain('0xexp_whookr');
          expect(result.map(p => p.id)).toContain('0xexp_hookr');
          // One drop from the selection filter, one from the append.
          expect(
            metricCtx.metrics.countStore[METRIC_BLOCKED_ROUTING_TOKEN_POOL]
          ).toBe(2);
        });

        it('appends the same experiment pool on a chain where wHOOKR is not listed', async () => {
          const wrapperPool = experimentPoolWith(
            '0xexp_whookr',
            hookr,
            wHookrChecksummed
          );
          const metricCtx = buildTestContext();

          const result = await filterWithExperiment(
            [wrapperPool, mockV4Pool],
            ChainId.MAINNET,
            metricCtx
          );

          expect(result.map(p => p.id)).toContain('0xexp_whookr');
          expect(
            metricCtx.metrics.countStore[METRIC_BLOCKED_ROUTING_TOKEN_POOL]
          ).toBeUndefined();
        });
      });

      it('is a no-op when experiment is undefined', async () => {
        // Assert directly on the manual-append debug log since the experiment
        // pool may still be pulled in via the generic top-N path regardless
        // of the append branch. Absence of the debug line is the ground truth
        // for "the append branch did not execute".
        const tinyExperimentPool = makeExperimentPool(
          '0xexp',
          experimentHookAddress,
          /* tvlUSD= */ 1
        );
        await selector.filterPools(
          [tinyExperimentPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

        const appendedOutputs = (ctx as TestContext).logger.outputs.filter(
          entry => entry.msg === 'Manually appended experiment pools'
        );
        expect(appendedOutputs).toHaveLength(0);
      });

      it('does not append for non-V4 protocols even when experiment is set', async () => {
        const result = await selector.filterPools(
          [mockV2Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V2,
          undefined,
          createNamespaceContext([
            new ExperimentalHooksNamespace(Experiment.GuideStar_Stable_Stable),
          ]),
          ctx,
          {shouldUseCache: true}
        );

        // Result is exactly the V2 pool, no duplicate, no extra appended entry.
        expect(result).toHaveLength(1);
        expect(result[0].id).toBe(mockV2Pool.id);
      });

      it('deduplicates: does not re-append a pool already selected by the TopN path', async () => {
        // Give the experiment pool high TVL so it lands in the normal selection.
        const hiTvlExperimentPool = makeExperimentPool(
          '0xexp_hi',
          experimentHookAddress,
          /* tvlUSD= */ 100_000_000
        );
        // Make the token pair match tokenIn/tokenOut so it goes into directPairs.
        hiTvlExperimentPool.token0 = {id: tokenIn.address};
        hiTvlExperimentPool.token1 = {id: tokenOut.address};

        const result = await selector.filterPools(
          [hiTvlExperimentPool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          createNamespaceContext([
            new ExperimentalHooksNamespace(Experiment.GuideStar_Stable_Stable),
          ]),
          ctx,
          {shouldUseCache: true}
        );

        const occurrences = result.filter(p => p.id === '0xexp_hi').length;
        expect(occurrences).toBe(1);
      });

      it('matches experiment hook addresses case-insensitively', async () => {
        // Hook stored in UPPERCASE — must still match the lowercase entry in
        // EXPERIMENT_HOOKS.
        const upperCaseHookPool = makeExperimentPool(
          '0xexp_case',
          experimentHookAddress.toUpperCase(),
          /* tvlUSD= */ 1
        );

        const result = await selector.filterPools(
          [upperCaseHookPool, mockV4Pool],
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          HooksOptions.HOOKS_INCLUSIVE,
          createNamespaceContext([
            new ExperimentalHooksNamespace(Experiment.GuideStar_Stable_Stable),
          ]),
          ctx,
          {shouldUseCache: true}
        );

        expect(result.map(p => p.id)).toContain('0xexp_case');
      });
    });
  });

  describe('filterUnsupportedPools', () => {
    it('should filter out pools with unsupported tokens', () => {
      // 0xd233d1f6fd11640081abb8db125f722b5dc729dc is a real unsupported token on MAINNET
      const unsupportedToken = '0xd233d1f6fd11640081abb8db125f722b5dc729dc';
      const pools = [
        {
          ...mockV2Pool,
          token0: {id: unsupportedToken},
          token1: {id: '0x0000000000000000000000000000000000000002'},
        },
        mockV2Pool,
      ];

      const result = BasicTopPoolsSelector['filterUnsupportedPools'](
        pools,
        ChainId.MAINNET,
        new Set<string>([unsupportedToken])
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    describe('canonical pools', () => {
      it('counts drops when given a context, even when no canonical pool survives', () => {
        // No pool in the universe is the canonical one: every token-...01
        // pool goes, and the failure reason fires once for the token.
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {
            '0x0000000000000000000000000000000000000001': ['0xnotinuniverse'],
          },
        });
        const metricCtx = buildTestContext();

        const result = BasicTopPoolsSelector['filterUnsupportedPools'](
          [mockV2Pool, mockV3Pool],
          ChainId.MAINNET,
          new Set<string>(),
          metricCtx
        );

        expect(result).toEqual([]);
        // 2 dropped (status:success); no per-call failure signal, since a
        // protocol-scoped universe legitimately lacks the canonical pool.
        expect(metricCtx.metrics.countStore[METRIC_NON_CANONICAL_POOL]).toBe(2);
        expect(
          metricCtx.logger.outputs.filter(entry => entry.prefix === 'WARN:')
        ).toHaveLength(0);
      });

      it('drops pools that carry a listed token without being one of its canonical pools', () => {
        // Token ...01 sits in every mock pool; only the V2 pool is canonical.
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {
            '0x0000000000000000000000000000000000000001': [mockV2Pool.id],
          },
        });

        const result = BasicTopPoolsSelector['filterUnsupportedPools'](
          [mockV2Pool, mockV3Pool, mockV4Pool, mockV4PoolWithHooks],
          ChainId.MAINNET,
          new Set<string>()
        );

        expect(result.map(pool => pool.id)).toEqual(['0x123']);
      });

      it('only constrains the chain the entry is registered on', () => {
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {
            '0x0000000000000000000000000000000000000001': [mockV2Pool.id],
          },
        });

        const result = BasicTopPoolsSelector['filterUnsupportedPools'](
          [mockV3Pool, mockV4Pool],
          ChainId.OPTIMISM,
          new Set<string>()
        );

        expect(result).toHaveLength(2);
      });
    });
  });

  describe('filterAndAddPools', () => {
    it('should filter and add pools without duplicates', () => {
      const pools = [mockV2Pool, mockV2Pool];
      const seenPoolIds = new Set<string>();

      const result = BasicTopPoolsSelector['filterAndAddPools'](
        pools,
        () => true,
        2,
        seenPoolIds
      );

      expect(result).toHaveLength(1);
      expect(seenPoolIds.has('0x123')).toBe(true);
    });

    it('should force-include ZLCA hook pools (LitePSM and dualpool) past the limit despite zero TVL, when chainId is passed', () => {
      const zlcaPool = {
        ...mockV4PoolWithHooks,
        id: '0xzlca',
        hooks: LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
        liquidity: '0',
        tvlUSD: 0,
        tvlETH: 0,
      } as V4PoolInfo;
      const dualpoolPool = {
        ...mockV4PoolWithHooks,
        id: '0xdualpool',
        hooks: DUALPOOL_HOOK_ON_MAINNET,
        liquidity: '0',
        tvlUSD: 0,
        tvlETH: 0,
      } as V4PoolInfo;
      const highTvlPools = [0, 1].map(
        i =>
          ({
            ...mockV4Pool,
            id: `0xhightvl${i}`,
            tvlUSD: 5000,
          }) as V4PoolInfo
      );
      const seenPoolIds = new Set<string>();

      const result = BasicTopPoolsSelector['filterAndAddPools'](
        [...highTvlPools, zlcaPool, dualpoolPool],
        () => true,
        2, // limit smaller than the total pool count
        seenPoolIds,
        ChainId.MAINNET
      );

      expect(result.map(pool => pool.id)).toEqual(
        expect.arrayContaining([
          '0xzlca',
          '0xdualpool',
          '0xhightvl0',
          '0xhightvl1',
        ])
      );
      expect(result).toHaveLength(4);
    });

    it('should not force-include pools with a non-ZLCA hook address', () => {
      const seenPoolIds = new Set<string>();

      const result = BasicTopPoolsSelector['filterAndAddPools'](
        [mockV4Pool, mockV4PoolWithHooks],
        () => true,
        1,
        seenPoolIds,
        ChainId.MAINNET
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockV4Pool.id);
    });

    it('should not force-include ZLCA hook pools when chainId is omitted', () => {
      const zlcaPool = {
        ...mockV4PoolWithHooks,
        id: '0xzlca',
        hooks: LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
        liquidity: '0',
        tvlUSD: 0,
      } as V4PoolInfo;
      const seenPoolIds = new Set<string>();

      const result = BasicTopPoolsSelector['filterAndAddPools'](
        [mockV4Pool, zlcaPool],
        () => true,
        1,
        seenPoolIds
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe(mockV4Pool.id);
    });
  });

  describe('poolContainsToken', () => {
    it('should return true if pool contains token', () => {
      const result = BasicTopPoolsSelector['poolContainsToken'](
        mockV2Pool,
        '0x0000000000000000000000000000000000000001'
      );
      expect(result).toBe(true);
    });

    it('should return false if pool does not contain token', () => {
      const result = BasicTopPoolsSelector['poolContainsToken'](
        mockV2Pool,
        '0x0000000000000000000000000000000000000004'
      );
      expect(result).toBe(false);
    });
  });

  describe('getDirectPairs', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should return direct pairs for V2 protocol', () => {
      const pools = [mockV2Pool];
      const selectedPoolIds = new Set<string>();

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex(pools);

      const result = BasicTopPoolsSelector['getDirectPairs'](
        pools,
        ChainId.MAINNET,
        Protocol.V2,
        tokenIn,
        tokenOut,
        selectedPoolIds,
        tokenPoolIndex,
        poolSelectionConfig
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    it('should include a ZLCA hook direct pair pool even when outranked by topNDirectPairs on TVL', () => {
      // poolSelectionConfig[ChainId.MAINNET].topNDirectPairs is 2 — three
      // competing high-TVL pools would normally squeeze the zero-TVL ZLCA
      // hook pool out entirely.
      const zlcaPool = {
        ...mockV4PoolWithHooks,
        id: '0xzlca',
        hooks: LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
        liquidity: '0',
        tvlUSD: 0,
        tvlETH: 0,
      } as V4PoolInfo;
      const highTvlPools = [0, 1, 2].map(
        i =>
          ({
            ...mockV4Pool,
            id: `0xhightvl${i}`,
            tvlUSD: 5000,
          }) as V4PoolInfo
      );
      const pools = [...highTvlPools, zlcaPool];
      const selectedPoolIds = new Set<string>();
      const tokenPoolIndex = buildTokenPoolIndex(pools);

      const result = BasicTopPoolsSelector['getDirectPairs'](
        pools,
        ChainId.MAINNET,
        Protocol.V4,
        tokenIn,
        tokenOut,
        selectedPoolIds,
        tokenPoolIndex,
        poolSelectionConfig
      );

      expect(result.map(pool => pool.id)).toContain('0xzlca');
    });
  });

  describe('getTokenInOnlyPairs', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should return pools containing only tokenIn', () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: '0x0000000000000000000000000000000000000001'}, // tokenIn
        token1: {id: '0x0000000000000000000000000000000000000003'}, // different token
      };
      const selectedPoolIds = new Set<string>();

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex([pool]);

      const result = BasicTopPoolsSelector['getTokenInOnlyPairs'](
        tokenIn,
        tokenOut,
        selectedPoolIds,
        tokenPoolIndex,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });
  });

  describe('getTokenOutOnlyPairs', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should return pools containing only tokenOut', () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: '0x0000000000000000000000000000000000000003'}, // different token
        token1: {id: '0x0000000000000000000000000000000000000002'}, // tokenOut
      };
      const selectedPoolIds = new Set<string>();

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex([pool]);

      const result = BasicTopPoolsSelector['getTokenOutOnlyPairs'](
        tokenIn,
        tokenOut,
        selectedPoolIds,
        tokenPoolIndex,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });
  });

  describe('getIntermediaryTokenIds', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should return intermediary token IDs', () => {
      const tokenInOnlyPairs = [
        {
          ...mockV2Pool,
          token0: {id: '0x0000000000000000000000000000000000000001'}, // tokenIn
          token1: {id: '0x0000000000000000000000000000000000000003'}, // third token
        },
      ];
      const tokenOutOnlyPairs = [
        {
          ...mockV2Pool,
          token0: {id: '0x0000000000000000000000000000000000000003'}, // third token
          token1: {id: '0x0000000000000000000000000000000000000002'}, // tokenOut
        },
      ];

      const result = BasicTopPoolsSelector['getIntermediaryTokenIds'](
        tokenInOnlyPairs,
        tokenOutOnlyPairs,
        tokenIn,
        tokenOut
      );

      expect(result.length).toBe(1);
      expect(result[0]).toBe('0x0000000000000000000000000000000000000003');
    });
  });

  describe('getTopNPoolsForIntermediaryToken', () => {
    it('should return top N pools for intermediary token', () => {
      const intermediaryTokenIds = [
        '0x0000000000000000000000000000000000000002',
      ];
      const selectedPoolIds = new Set<string>();

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex([mockV2Pool]);

      const result = BasicTopPoolsSelector['getTopNPoolsForIntermediaryToken'](
        intermediaryTokenIds,
        selectedPoolIds,
        tokenPoolIndex,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    it('should always include top 1 WETH and ETH pools for each intermediary token', () => {
      const intermediaryToken = '0x0000000000000000000000000000000000000003';
      const intermediaryTokenIds = [intermediaryToken];
      const selectedPoolIds = new Set<string>();

      const wethAddress =
        WRAPPED_NATIVE_CURRENCY[ChainId.MAINNET].address.toLowerCase();
      const ethAddress = ADDRESS_ZERO.toLowerCase();

      // Create pools for the intermediary token with higher TVL than WETH/ETH pools
      // to ensure they get selected in top N, while WETH/ETH are added separately
      const intermediaryPool1 = {
        ...mockV3Pool,
        id: '0xintermediary1',
        token0: {id: intermediaryToken},
        token1: {id: '0x0000000000000000000000000000000000000004'},
        tvlUSD: 10000,
      } as V3PoolInfo;

      const intermediaryPool2 = {
        ...mockV3Pool,
        id: '0xintermediary2',
        token0: {id: intermediaryToken},
        token1: {id: '0x0000000000000000000000000000000000000005'},
        tvlUSD: 8000,
      } as V3PoolInfo;

      // Create WETH pool with lower TVL (so it won't be in top N, but will be added separately)
      const wethPoolHigh = {
        ...mockV3Pool,
        id: '0xwethHigh',
        token0: {id: intermediaryToken},
        token1: {id: wethAddress},
        tvlUSD: 5000,
      } as V3PoolInfo;

      // Create WETH pool with even lower TVL (should not be selected)
      const wethPoolLow = {
        ...mockV3Pool,
        id: '0xwethLow',
        token0: {id: intermediaryToken},
        token1: {id: wethAddress},
        tvlUSD: 1000,
      } as V3PoolInfo;

      // Create ETH pool with lower TVL (so it won't be in top N, but will be added separately)
      const ethPool = {
        ...mockV3Pool,
        id: '0xethPool',
        token0: {id: intermediaryToken},
        token1: {id: ethAddress},
        tvlUSD: 3000,
      } as V3PoolInfo;

      const allPools = [
        intermediaryPool1,
        intermediaryPool2,
        wethPoolHigh,
        wethPoolLow,
        ethPool,
      ];

      // Build token pool index
      const tokenPoolIndex = buildTokenPoolIndex(allPools);

      const result = BasicTopPoolsSelector['getTopNPoolsForIntermediaryToken'](
        intermediaryTokenIds,
        selectedPoolIds,
        tokenPoolIndex,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      // Should include:
      // 1. Top N pools for intermediary token (intermediaryPool1, intermediaryPool2 - highest TVL)
      // 2. Top 1 WETH pool (wethPoolHigh - highest WETH TVL, added separately)
      // 3. Top 1 ETH pool (ethPool - added separately)
      const resultIds = result.map(p => p.id.toLowerCase());
      expect(resultIds).toContain('0xintermediary1');
      expect(resultIds).toContain('0xintermediary2');
      expect(resultIds).toContain('0xwethhigh'); // Top WETH pool (added separately)
      expect(resultIds).toContain('0xethpool'); // ETH pool (added separately)
      // Should NOT include the lower TVL WETH pool
      expect(resultIds).not.toContain('0xwethlow');
    });

    it('should handle multiple intermediary tokens and include ETH/WETH pools for each', () => {
      const intermediaryToken1 = '0x0000000000000000000000000000000000000003';
      const intermediaryToken2 = '0x0000000000000000000000000000000000000004';
      const intermediaryTokenIds = [intermediaryToken1, intermediaryToken2];
      const selectedPoolIds = new Set<string>();

      const wethAddress =
        WRAPPED_NATIVE_CURRENCY[ChainId.MAINNET].address.toLowerCase();
      const ethAddress = ADDRESS_ZERO.toLowerCase();

      // Create pools for first intermediary token
      // Regular pools have higher TVL so they get selected in top N
      const token1Pool = {
        ...mockV3Pool,
        id: '0xtoken1pool',
        token0: {id: intermediaryToken1},
        token1: {id: '0x0000000000000000000000000000000000000005'},
        tvlUSD: 10000,
      } as V3PoolInfo;

      // WETH/ETH pools have lower TVL so they're added separately
      const token1WethPool = {
        ...mockV3Pool,
        id: '0xtoken1weth',
        token0: {id: intermediaryToken1},
        token1: {id: wethAddress},
        tvlUSD: 2000,
      } as V3PoolInfo;

      const token1EthPool = {
        ...mockV3Pool,
        id: '0xtoken1eth',
        token0: {id: intermediaryToken1},
        token1: {id: ethAddress},
        tvlUSD: 1500,
      } as V3PoolInfo;

      // Create pools for second intermediary token
      // Regular pools have higher TVL so they get selected in top N
      const token2Pool = {
        ...mockV3Pool,
        id: '0xtoken2pool',
        token0: {id: intermediaryToken2},
        token1: {id: '0x0000000000000000000000000000000000000006'},
        tvlUSD: 8000,
      } as V3PoolInfo;

      // WETH/ETH pools have lower TVL so they're added separately
      const token2WethPool = {
        ...mockV3Pool,
        id: '0xtoken2weth',
        token0: {id: intermediaryToken2},
        token1: {id: wethAddress},
        tvlUSD: 3000,
      } as V3PoolInfo;

      const token2EthPool = {
        ...mockV3Pool,
        id: '0xtoken2eth',
        token0: {id: intermediaryToken2},
        token1: {id: ethAddress},
        tvlUSD: 2500,
      } as V3PoolInfo;

      const allPools = [
        token1Pool,
        token1WethPool,
        token1EthPool,
        token2Pool,
        token2WethPool,
        token2EthPool,
      ];

      // Build token pool index
      const tokenPoolIndex = buildTokenPoolIndex(allPools);

      const result = BasicTopPoolsSelector['getTopNPoolsForIntermediaryToken'](
        intermediaryTokenIds,
        selectedPoolIds,
        tokenPoolIndex,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      const resultIds = result.map(p => p.id.toLowerCase());

      // Should include pools for both intermediary tokens
      expect(resultIds).toContain('0xtoken1pool');
      expect(resultIds).toContain('0xtoken2pool');

      // Should include WETH pools for both tokens
      expect(resultIds).toContain('0xtoken1weth');
      expect(resultIds).toContain('0xtoken2weth');

      // Should include ETH pools for both tokens
      expect(resultIds).toContain('0xtoken1eth');
      expect(resultIds).toContain('0xtoken2eth');
    });
  });

  describe('getTopNPairs', () => {
    it('should return top N pairs by liquidity', () => {
      const filteredPools = [mockV2Pool];
      const selectedPoolIds = new Set<string>();

      const result = BasicTopPoolsSelector['getTopNPairs'](
        filteredPools,
        selectedPoolIds,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    it('should NOT force-include a ZLCA hook pool — this bucket is the whole chain, not scoped to a request', () => {
      // Regression test: getTopNPairs operates on the entire chain-wide pool
      // universe (not tokenIn/tokenOut-scoped), so force-selecting a ZLCA
      // hook pool here would inject it as a route candidate for every quote
      // on the chain, not just requests where it's actually relevant.
      const zlcaPool = {
        ...mockV4PoolWithHooks,
        id: '0xzlca',
        hooks: LITEPSM_AGGREGATOR_HOOK_DAI_ON_MAINNET,
        liquidity: '0',
        tvlUSD: 0,
        tvlETH: 0,
      } as V4PoolInfo;
      const highTvlPools = [0, 1].map(
        i =>
          ({
            ...mockV4Pool,
            id: `0xhightvl${i}`,
            tvlUSD: 5000,
          }) as V4PoolInfo
      );
      const filteredPools = [...highTvlPools, zlcaPool];
      const selectedPoolIds = new Set<string>();
      // poolSelectionConfig[ChainId.MAINNET].topNPairs — set a limit smaller
      // than the pool count so the zero-TVL ZLCA pool would only survive
      // if force-selection were (incorrectly) applied here.
      const configWithSmallLimit: typeof poolSelectionConfig = {
        ...poolSelectionConfig,
        [ChainId.MAINNET]: {
          ...poolSelectionConfig[ChainId.MAINNET],
          topNPairs: 2,
        },
      };

      const result = BasicTopPoolsSelector['getTopNPairs'](
        filteredPools,
        selectedPoolIds,
        ChainId.MAINNET,
        configWithSmallLimit
      );

      expect(result.map(pool => pool.id)).not.toContain('0xzlca');
      expect(result).toHaveLength(2);
    });
  });

  describe('getTopBaseTokenPools', () => {
    it('should select top base token pools based on TVL', () => {
      // Mock pools with different TVL values
      const pools = [
        {
          id: 'pool1',
          token0: {id: BASE_TOKENS_PER_CHAIN[ChainId.MAINNET]![0].address},
          token1: {id: '0xTOKEN_IN'},
          tvlUSD: 1000,
          feeTier: '3000',
          liquidity: '10000',
          tvlETH: 10000,
        },
        {
          id: 'pool2',
          token0: {id: BASE_TOKENS_PER_CHAIN[ChainId.MAINNET]![0].address},
          token1: {id: '0xTOKEN_IN'},
          tvlUSD: 3000,
          feeTier: '3000',
          liquidity: '10000',
          tvlETH: 30000,
        },
        {
          id: 'pool3',
          token0: {id: BASE_TOKENS_PER_CHAIN[ChainId.MAINNET]![0].address},
          token1: {id: '0xTOKEN_IN'},
          tvlUSD: 2000,
          feeTier: '3000',
          liquidity: '10000',
          tvlETH: 20000,
        },
        {
          id: 'pool4',
          token0: {id: BASE_TOKENS_PER_CHAIN[ChainId.MAINNET]![0].address},
          token1: {id: '0xTOKEN_IN'},
          tvlUSD: 500,
          feeTier: '3000',
          liquidity: '10000',
          tvlETH: 500,
        },
      ] as V3PoolInfo[];

      const selectedPoolIds = new Set<string>();

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex(pools);

      const result = BasicTopPoolsSelector['getTopBaseTokenPools'](
        selectedPoolIds,
        ChainId.MAINNET,
        '0xTOKEN_IN',
        tokenPoolIndex,
        poolSelectionConfig
      );

      // Should return pools sorted by TVL (highest first)
      expect(result).toHaveLength(3); // TOP_N_WITH_BASE_TOKEN_EACH = 2
      expect(result[0].id).toBe('pool2'); // Highest TVL
      expect(result[1].id).toBe('pool3'); // Second highest TVL
      expect(result[2].id).toBe('pool1'); // Third highest TVL
    });

    describe('pools cut by the topNWithBaseToken cap', () => {
      // An earlier stage of a real request takes the largest WETH/USDT pool.
      const selectAfterEarlierStage = () => {
        const selectedPoolIds = new Set([WETH_USDT_FEE_3000_POOL_ID]);
        const tokenPoolIndex = buildTokenPoolIndex(createUsdtV3Pools());
        const basePools = BasicTopPoolsSelector.getTopBaseTokenPools(
          selectedPoolIds,
          ChainId.MAINNET,
          USDT,
          tokenPoolIndex,
          poolSelectionConfig
        );
        return {selectedPoolIds, tokenPoolIndex, basePools};
      };

      it('marks only the pools it returns as selected', () => {
        const {selectedPoolIds, basePools} = selectAfterEarlierStage();

        expect(basePools).toHaveLength(
          poolSelectionConfig[ChainId.MAINNET].topNWithBaseToken
        );
        expect([...selectedPoolIds].sort()).toEqual(
          [WETH_USDT_FEE_3000_POOL_ID, ...basePools.map(pool => pool.id)].sort()
        );
      });

      it('leaves a cut pool for the top WETH pool stage', () => {
        const {selectedPoolIds, tokenPoolIndex, basePools} =
          selectAfterEarlierStage();

        // WETH/USDT fee 100 ($3.8M) ranks below the six pools the cap keeps.
        expect(basePools.map(pool => pool.id)).not.toContain(
          WETH_USDT_FEE_100_POOL_ID
        );
        const topWethPool = BasicTopPoolsSelector.getTopPoolForTokens(
          selectedPoolIds,
          WRAPPED_NATIVE_CURRENCY[ChainId.MAINNET].address,
          USDT,
          tokenPoolIndex
        );
        expect(topWethPool.map(pool => pool.id)).toEqual([
          WETH_USDT_FEE_100_POOL_ID,
        ]);
      });
    });

    it('should handle empty base tokens list', () => {
      const selectedPoolIds = new Set<string>();

      // Build empty token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex([]);

      const result = BasicTopPoolsSelector['getTopBaseTokenPools'](
        selectedPoolIds,
        ChainId.MAINNET,
        '0xTOKEN_IN',
        tokenPoolIndex,
        poolSelectionConfig
      );

      expect(result).toHaveLength(0);
    });
  });

  describe('getTopNativeBaseTokenPools', () => {
    const nativeUsdtPoolIdsByTvl = createSendToUsdtV4Pools()
      .filter(
        pool => pool.token0.id === ADDRESS_ZERO && pool.token1.id === USDT
      )
      .sort((a, b) => b.tvlUSD - a.tvlUSD)
      .map(pool => pool.id);

    const select = (selectedPoolIds: Set<string>, tokenAddress: string) =>
      BasicTopPoolsSelector.getTopNativeBaseTokenPools(
        selectedPoolIds,
        ChainId.MAINNET,
        tokenAddress,
        buildTokenPoolIndex(createSendToUsdtV4Pools()),
        poolSelectionConfig
      );

    it('picks the top topNWithBaseTokenEach native pools of the token by TVL', () => {
      const selectedPoolIds = new Set<string>();

      const result = select(selectedPoolIds, USDT);

      expect(result.map(pool => pool.id)).toEqual(
        nativeUsdtPoolIdsByTvl.slice(
          0,
          poolSelectionConfig[ChainId.MAINNET].topNWithBaseTokenEach
        )
      );
      expect([...selectedPoolIds]).toEqual(result.map(pool => pool.id));
    });

    it('skips pools an earlier stage selected', () => {
      const selectedPoolIds = new Set(nativeUsdtPoolIdsByTvl.slice(0, 3));

      const result = select(selectedPoolIds, USDT.toUpperCase());

      expect(result.map(pool => pool.id)).toEqual(
        nativeUsdtPoolIdsByTvl.slice(3, 6)
      );
    });

    it('returns nothing for the native currency itself', () => {
      expect(select(new Set<string>(), ADDRESS_ZERO)).toEqual([]);
    });

    it('returns nothing for a token without native pools', () => {
      // syrupUSDT trades only against USDT in the fixture.
      expect(
        select(new Set<string>(), '0x356b8d89c1e1239cbbb9de4815c39a1474d5ba7d')
      ).toEqual([]);
    });
  });

  describe('getTopPoolForTokens', () => {
    it('should return top pool for two tokens', () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2'}, // WETH
        token1: {id: '0x0000000000000000000000000000000000000003'}, // different token
      };
      const selectedPoolIds = new Set<string>();
      const tokenInAddress = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
      const tokenOutAddress = '0x0000000000000000000000000000000000000003';

      // Build token pool index using the helper function
      const tokenPoolIndex = buildTokenPoolIndex([pool]);

      const result = BasicTopPoolsSelector['getTopPoolForTokens'](
        selectedPoolIds,
        tokenInAddress,
        tokenOutAddress,
        tokenPoolIndex
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0x123');
    });

    // The WETH-side id set is memoized per index list; these pin that the
    // memo carries no selection state and cannot go stale across indexes.
    const WETH_MAINNET = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
    const OTHER = '0x0000000000000000000000000000000000000003';
    const wethPool = (id: string, tvl: number): UniPoolInfo => ({
      ...mockV2Pool,
      id,
      token0: {id: WETH_MAINNET},
      token1: {id: OTHER},
      reserveUSD: tvl,
      reserve: tvl,
    });

    it('applies each call its own selected set over a shared index', () => {
      const index = buildTokenPoolIndex([
        wethPool('0xAA', 200),
        wethPool('0xbb', 100),
      ]);
      const first = BasicTopPoolsSelector.getTopPoolForTokens(
        new Set<string>(),
        WETH_MAINNET,
        OTHER,
        index
      );
      const second = BasicTopPoolsSelector.getTopPoolForTokens(
        new Set<string>(['0xaa']),
        WETH_MAINNET,
        OTHER,
        index
      );
      expect(first.map(pool => pool.id)).toEqual(['0xAA']);
      expect(second.map(pool => pool.id)).toEqual(['0xbb']);
    });

    it('sees pools added in a newer index (no stale id set)', () => {
      const older = buildTokenPoolIndex([wethPool('0xbb', 100)]);
      BasicTopPoolsSelector.getTopPoolForTokens(
        new Set<string>(),
        WETH_MAINNET,
        OTHER,
        older
      );
      const newer = buildTokenPoolIndex([
        wethPool('0xbb', 100),
        wethPool('0xcc', 300),
      ]);
      const result = BasicTopPoolsSelector.getTopPoolForTokens(
        new Set<string>(),
        WETH_MAINNET,
        OTHER,
        newer
      );
      expect(result.map(pool => pool.id)).toEqual(['0xcc']);
    });
  });

  describe('getLowercasedPoolIdSet', () => {
    it('returns the lowercased ids, memoized per list', () => {
      const list: UniPoolInfo[] = [
        {...mockV2Pool, id: '0xAbC'},
        {...mockV2Pool, id: '0xdef'},
      ];
      const ids = getLowercasedPoolIdSet(list);
      expect([...ids]).toEqual(['0xabc', '0xdef']);
      expect(getLowercasedPoolIdSet(list)).toBe(ids);
    });

    it('does not share a set between distinct lists with equal contents', () => {
      const first: UniPoolInfo[] = [{...mockV2Pool, id: '0x1'}];
      const second: UniPoolInfo[] = [{...mockV2Pool, id: '0x1'}];
      expect(getLowercasedPoolIdSet(first)).not.toBe(
        getLowercasedPoolIdSet(second)
      );
      expect(getLowercasedPoolIdSet([]).size).toBe(0);
    });
  });

  describe('manuallyGenerateDirectPairs', () => {
    const tokenIn = new Address('0x0000000000000000000000000000000000000001');
    const tokenOut = new Address('0x0000000000000000000000000000000000000002');

    it('should generate direct pairs for V2 protocol', async () => {
      const selectedPoolIds = new Set<string>();

      const result = await selector['manuallyGenerateDirectPairs'](
        Protocol.V2,
        ChainId.MAINNET,
        tokenIn.address,
        tokenOut.address,
        selectedPoolIds
      );

      expect(result).toHaveLength(1);
      expect(result[0].token0.id).toBe(
        '0x0000000000000000000000000000000000000001'
      );
      expect(result[0].token1.id).toBe(
        '0x0000000000000000000000000000000000000002'
      );
    });

    it('should generate direct pairs for V3 protocol', async () => {
      const selectedPoolIds = new Set<string>();

      const result = await selector['manuallyGenerateDirectPairs'](
        Protocol.V3,
        ChainId.MAINNET,
        tokenIn.address,
        tokenOut.address,
        selectedPoolIds
      );

      expect(result.length).toBeGreaterThan(0);
      expect(result[0].token0.id).toBe(
        '0x0000000000000000000000000000000000000001'
      );
      expect(result[0].token1.id).toBe(
        '0x0000000000000000000000000000000000000002'
      );
    });

    it('should throw error for unsupported protocol', async () => {
      const selectedPoolIds = new Set<string>();

      await expect(
        selector['manuallyGenerateDirectPairs'](
          'UNSUPPORTED' as Protocol,
          ChainId.MAINNET,
          tokenIn.address,
          tokenOut.address,
          selectedPoolIds
        )
      ).rejects.toThrow('Unsupported protocol UNSUPPORTED');
    });

    it('unions V4 PoolKey-registry entries with the canonical grid', async () => {
      const registrySelector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        FeatureGatedTokensRepository.empty(),
        false,
        {
          // A key outside the canonical grid — 375/4 became canonical when
          // the grid learned the interface-default tiers.
          getPoolKeysForPair: async () => [
            {fee: 1234, tickSpacing: 7, hooks: ADDRESS_ZERO},
          ],
        }
      );

      const result = (await registrySelector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.MAINNET,
        tokenIn.address,
        tokenOut.address,
        new Set<string>()
      )) as V4PoolInfo[];

      expect(result.map(pool => pool.feeTier)).toEqual([
        '75',
        '100',
        '375',
        '500',
        '2500',
        '3000',
        '9000',
        '10000',
        '1234',
      ]);
      const registryPool = result[result.length - 1]!;
      expect(registryPool.tickSpacing).toBe('7');
      expect(registryPool.hooks).toBe(ADDRESS_ZERO);
      // Every entry must carry a distinct computed pool id.
      expect(new Set(result.map(pool => pool.id)).size).toBe(result.length);
    });

    it('generates only hooked registry pools for HOOKS_ONLY (no canonical grid)', async () => {
      // The fallback bypasses filterPools' matchesHooksOptions pass, so it
      // must self-gate: HOOKS_ONLY output containing a hookless pool would
      // leak straight into route candidates.
      const hookedKey = '0xa4e6f5500e88691fdcb289aa0e99067481434880';
      const registrySelector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        FeatureGatedTokensRepository.empty(),
        false,
        {
          getPoolKeysForPair: async () => [
            {fee: 1234, tickSpacing: 7, hooks: ADDRESS_ZERO},
            {fee: 8388608, tickSpacing: 5, hooks: hookedKey},
          ],
        }
      );

      const result = (await registrySelector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.BASE,
        tokenIn.address,
        tokenOut.address,
        new Set<string>(),
        HooksOptions.HOOKS_ONLY
      )) as V4PoolInfo[];

      expect(result.map(pool => [pool.feeTier, pool.hooks])).toEqual([
        ['8388608', hookedKey],
      ]);
    });

    it('drops hooked registry keys for NO_HOOKS', async () => {
      const registrySelector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        FeatureGatedTokensRepository.empty(),
        false,
        {
          getPoolKeysForPair: async () => [
            {fee: 1234, tickSpacing: 7, hooks: ADDRESS_ZERO},
            {
              fee: 8388608,
              tickSpacing: 5,
              hooks: '0xa4e6f5500e88691fdcb289aa0e99067481434880',
            },
          ],
        }
      );

      const result = (await registrySelector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.BASE,
        tokenIn.address,
        tokenOut.address,
        new Set<string>(),
        HooksOptions.NO_HOOKS
      )) as V4PoolInfo[];

      expect(result.every(pool => pool.hooks === ADDRESS_ZERO)).toBe(true);
      expect(result.map(pool => pool.feeTier)).toContain('1234');
      expect(result.map(pool => pool.feeTier)).not.toContain('8388608');
    });

    it('keeps the canonical grid alone when the registry is empty', async () => {
      const result = (await selector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.MAINNET,
        tokenIn.address,
        tokenOut.address,
        new Set<string>()
      )) as V4PoolInfo[];
      expect(result.map(pool => pool.feeTier)).toEqual([
        '75',
        '100',
        '375',
        '500',
        '2500',
        '3000',
        '9000',
        '10000',
      ]);
    });

    describe('canonical pools', () => {
      it('keeps only the canonical combo of the V4 grid for a listed token', async () => {
        const canonicalPoolId = V4Pool.computePoolId(
          tokenIn,
          tokenOut,
          3000,
          60,
          ADDRESS_ZERO
        );
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {[tokenIn.address]: [canonicalPoolId]},
        });

        const result = (await selector['manuallyGenerateDirectPairs'](
          Protocol.V4,
          ChainId.MAINNET,
          tokenIn.address,
          tokenOut.address,
          new Set<string>()
        )) as V4PoolInfo[];

        expect(result.map(pool => [pool.id, pool.feeTier])).toEqual([
          [canonicalPoolId, '3000'],
        ]);
      });

      it('generates no V2 pair when the listed token has no canonical V2 pool', async () => {
        CanonicalPools.__TEST_ONLY__injectTestData({
          [ChainId.MAINNET]: {
            [tokenIn.address]: [
              '0xc73f3cd3fb68288e63f008e08ef69caa0437224e420963c6aeb4526178e87ad9',
            ],
          },
        });

        const result = await selector['manuallyGenerateDirectPairs'](
          Protocol.V2,
          ChainId.MAINNET,
          tokenIn.address,
          tokenOut.address,
          new Set<string>()
        );

        expect(result).toEqual([]);
      });
    });
  });

  // Exercises the shipped mainnet list, not injected data. BASE is Base
  // Protocol's token, not the chain.
  describe.each([
    ['AMPL', '0xD46bA6D942050d489DBd938a2C909A5d5039A161'],
    ['BASE', '0x07150e919B4De5fD6a63DE1F9384828396f25fDC'],
  ])('direct-swap block list (mainnet %s)', (symbol, LISTED) => {
    const eth = new Address(ADDRESS_ZERO);
    const listed = new Address(LISTED);

    const directPairsOf = (
      pools: UniPoolInfo[],
      protocol: Protocol,
      tokenIn: Address,
      tokenOut: Address
    ) =>
      BasicTopPoolsSelector['getDirectPairs'](
        pools,
        ChainId.MAINNET,
        protocol,
        tokenIn,
        tokenOut,
        new Set<string>(),
        buildTokenPoolIndex(pools),
        poolSelectionConfig
      );

    it(`drops a V4 ETH/${symbol} direct pair`, () => {
      const pool = {
        ...mockV4Pool,
        id: '0xlistedpool',
        token0: {id: ADDRESS_ZERO},
        token1: {id: LISTED.toLowerCase()},
      } as V4PoolInfo;

      expect(directPairsOf([pool], Protocol.V4, eth, listed)).toEqual([]);
    });

    it(`drops a V3 ${symbol} direct pair`, () => {
      const pool = {
        ...mockV3Pool,
        token0: {id: LISTED},
        token1: {id: '0x0000000000000000000000000000000000000002'},
      } as V3PoolInfo;

      expect(
        directPairsOf(
          [pool],
          Protocol.V3,
          listed,
          new Address('0x0000000000000000000000000000000000000002')
        )
      ).toEqual([]);
    });

    it(`keeps a V2 ${symbol} direct pair`, () => {
      const pool = {
        ...mockV2Pool,
        token0: {id: LISTED.toLowerCase()},
        token1: {id: '0x0000000000000000000000000000000000000002'},
      } as V2PoolInfo;

      expect(
        directPairsOf(
          [pool],
          Protocol.V2,
          listed,
          new Address('0x0000000000000000000000000000000000000002')
        ).map(p => p.id)
      ).toEqual(['0x123']);
    });

    it(`keeps a V4 direct pair without ${symbol}`, () => {
      expect(
        directPairsOf(
          [mockV4Pool],
          Protocol.V4,
          new Address('0x0000000000000000000000000000000000000001'),
          new Address('0x0000000000000000000000000000000000000002')
        ).map(p => p.id)
      ).toEqual(['0x789']);
    });

    it(`generates no V4 ETH/${symbol} pool in the manual direct-pair fallback`, async () => {
      const result = await selector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.MAINNET,
        ADDRESS_ZERO,
        LISTED,
        new Set<string>()
      );

      expect(result).toEqual([]);
    });

    it(`still generates the V4 grid for a pair without ${symbol}`, async () => {
      const result = await selector['manuallyGenerateDirectPairs'](
        Protocol.V4,
        ChainId.MAINNET,
        ADDRESS_ZERO,
        '0x0000000000000000000000000000000000000002',
        new Set<string>()
      );

      expect(result).toHaveLength(8);
    });

    it(`still generates the V2 ${symbol} pair in the manual direct-pair fallback`, async () => {
      const result = await selector['manuallyGenerateDirectPairs'](
        Protocol.V2,
        ChainId.MAINNET,
        ADDRESS_ZERO,
        LISTED,
        new Set<string>()
      );

      expect(result).toHaveLength(1);
    });
  });
});

// Pick one address from each family so tests are readable and deterministic
const AGG_HOOK_FLUID_LITE = FLUID_DEX_LITE[0].toLowerCase(); // 0xf37c...
const AGG_HOOK_STABLE_SWAP = STABLE_SWAP_NG[0].toLowerCase(); // 0xc24c...
const NON_AGG_HOOK = '0x1234567890123456789012345678901234567890';

function makeAggV4Pool(
  id: string,
  token0Id: string,
  token1Id: string,
  hooks = AGG_HOOK_FLUID_LITE,
  tvlUSD = 5000
): V4PoolInfo {
  return {
    id,
    token0: {id: token0Id},
    token1: {id: token1Id},
    hooks,
    feeTier: '3000',
    tickSpacing: '60',
    liquidity: '10000',
    tvlETH: tvlUSD,
    tvlUSD,
  } as V4PoolInfo;
}

describe('AggHooksTopPoolsSelector', () => {
  const TOKEN_IN = '0x0000000000000000000000000000000000000001';
  const TOKEN_OUT = '0x0000000000000000000000000000000000000002';
  const TOKEN_OTHER = '0x0000000000000000000000000000000000000003';
  const TOKEN_INTERMEDIARY = '0x0000000000000000000000000000000000000004';
  const WETH = WRAPPED_NATIVE_CURRENCY[ChainId.MAINNET].address.toLowerCase();

  const tokenIn = new Address(TOKEN_IN);
  const tokenOut = new Address(TOKEN_OUT);

  // Config with all heuristics enabled (non-zero limits) for multi-hop tests.
  const fullHeuristicsConfig: Record<ChainId, IPoolSelectionConfig> =
    Object.fromEntries(
      Object.keys(poolSelectionConfig).map(k => [
        Number(k),
        {
          topNDirectPairs: 2,
          topNOneHopPairs: 3,
          topNSecondHopPairs: 2,
          topNPairs: 2,
          topNWithBaseTokenEach: 2,
          topNWithBaseToken: 4,
        },
      ])
    ) as Record<ChainId, IPoolSelectionConfig>;

  let selector: AggHooksTopPoolsSelector;
  let selectorDefault: AggHooksTopPoolsSelector;
  let ctx: Context;

  beforeEach(() => {
    selector = new AggHooksTopPoolsSelector(
      fullHeuristicsConfig,
      FeatureGatedTokensRepository.empty()
    );
    selectorDefault = new AggHooksTopPoolsSelector(
      aggHooksPoolSelectionPerChainConfig,
      FeatureGatedTokensRepository.empty()
    );
    ctx = buildTestContext();
  });

  it('sanity: AGG_HOOKS_ON_MAINNET contains the addresses used in these tests', () => {
    const lower = AGG_HOOKS_ON_MAINNET.map(h => h.toLowerCase());
    expect(lower).toContain(AGG_HOOK_FLUID_LITE);
    expect(lower).toContain(AGG_HOOK_STABLE_SWAP);
    expect(lower).not.toContain(NON_AGG_HOOK);
  });

  it('should defensively flip cacheDirective to skip the cache write with reason AggHooksSelector', async () => {
    // The AGG_HOOKS-only output shares the V4 POOLSFORTOKENS cache key, so
    // writing it would pollute the regular-V4 cache. Callers normally pass
    // skipPoolsForTokensCache=true to prevent this — but the selector flips
    // the directive itself as a backstop for any future caller that forgets.
    const cacheDirective = {shouldUseCache: true};
    const pool = makeAggV4Pool('0xagg_direct', TOKEN_IN, TOKEN_OUT);
    await selector.filterPools(
      [pool],
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      cacheDirective
    );
    expect(cacheDirective).toEqual({
      shouldUseCache: false,
      skipReason: PoolsForTokensCacheSkipReason.AggHooksSelector,
    });
  });

  describe('agg hooks pre-filter', () => {
    it('should return a direct pair when the pool has an agg hook address', async () => {
      const pool = makeAggV4Pool('0xagg_direct', TOKEN_IN, TOKEN_OUT);
      const result = await selector.filterPools(
        [pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0xagg_direct');
    });

    it('should exclude pools whose hook address is not in AGG_HOOKS_PER_CHAIN for the chain', async () => {
      const nonAggPool = makeAggV4Pool(
        '0xnon_agg',
        TOKEN_IN,
        TOKEN_OUT,
        NON_AGG_HOOK
      );
      const result = await selector.filterPools(
        [nonAggPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(0);
    });

    it('should exclude regular V4 pools with ADDRESS_ZERO hooks', async () => {
      const regularPool = makeAggV4Pool(
        '0xzero_hooks',
        TOKEN_IN,
        TOKEN_OUT,
        ADDRESS_ZERO
      );
      const result = await selector.filterPools(
        [regularPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(0);
    });

    it('should accept pools from multiple agg hook families in a single call', async () => {
      const fluidPool = makeAggV4Pool(
        '0xfluid',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_FLUID_LITE
      );
      const stablePool = makeAggV4Pool(
        '0xstable',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_STABLE_SWAP,
        4000
      );
      const result = await selector.filterPools(
        [fluidPool, stablePool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(2);
      expect(result.map(p => p.id)).toContain('0xfluid');
      expect(result.map(p => p.id)).toContain('0xstable');
    });
  });

  describe('multi-hop pool selection (with non-zero config limits)', () => {
    it('includes direct pairs, tokenIn-only, and tokenOut-only pools', async () => {
      const directPool = makeAggV4Pool('0xdirect', TOKEN_IN, TOKEN_OUT);
      const tokenInOnlyPool = makeAggV4Pool('0xin_only', TOKEN_IN, TOKEN_OTHER);
      const tokenOutOnlyPool = makeAggV4Pool(
        '0xout_only',
        TOKEN_OTHER,
        TOKEN_OUT
      );

      const result = await selector.filterPools(
        [directPool, tokenInOnlyPool, tokenOutOnlyPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).toContain('0xdirect');
      expect(ids).toContain('0xin_only');
      expect(ids).toContain('0xout_only');
    });

    it('includes tokenIn-only pools even when no direct pair exists', async () => {
      const tokenInOnlyPool = makeAggV4Pool('0xin_only', TOKEN_IN, TOKEN_OTHER);
      const result = await selector.filterPools(
        [tokenInOnlyPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0xin_only');
    });

    it('discovers intermediary tokens and selects second-hop pools', async () => {
      // tokenIn → intermediary (first hop)
      const firstHop = makeAggV4Pool(
        '0xfirst_hop',
        TOKEN_IN,
        TOKEN_INTERMEDIARY
      );
      // intermediary → tokenOut (second hop)
      const secondHop = makeAggV4Pool(
        '0xsecond_hop',
        TOKEN_INTERMEDIARY,
        TOKEN_OUT
      );
      // intermediary → other (second-hop pool for the intermediary token)
      const secondHopOther = makeAggV4Pool(
        '0xsecond_hop_other',
        TOKEN_INTERMEDIARY,
        TOKEN_OTHER
      );

      const result = await selector.filterPools(
        [firstHop, secondHop, secondHopOther],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).toContain('0xfirst_hop');
      expect(ids).toContain('0xsecond_hop');
      // secondHopOther may or may not be included depending on topNSecondHopPairs
      // and dedup logic, but the key point is that intermediary token was discovered
    });

    it('selects top N pools by TVL when more pools than limit', async () => {
      // Create more pools than the topNPairs limit (2)
      const pools = [
        makeAggV4Pool(
          '0xhigh_tvl',
          TOKEN_IN,
          TOKEN_OUT,
          AGG_HOOK_FLUID_LITE,
          9000
        ),
        makeAggV4Pool(
          '0xmed_tvl',
          TOKEN_OTHER,
          TOKEN_INTERMEDIARY,
          AGG_HOOK_FLUID_LITE,
          5000
        ),
        makeAggV4Pool(
          '0xlow_tvl_1',
          TOKEN_INTERMEDIARY,
          TOKEN_IN,
          AGG_HOOK_FLUID_LITE,
          1000
        ),
        makeAggV4Pool(
          '0xlow_tvl_2',
          TOKEN_INTERMEDIARY,
          TOKEN_OUT,
          AGG_HOOK_FLUID_LITE,
          500
        ),
        makeAggV4Pool(
          '0xlow_tvl_3',
          TOKEN_OTHER,
          TOKEN_IN,
          AGG_HOOK_FLUID_LITE,
          200
        ),
      ];

      const result = await selector.filterPools(
        pools,
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      // Should include pools — higher TVL pools should be preferred in each category
      expect(result.length).toBeGreaterThan(0);
      // The highest TVL direct pair should always be included
      expect(result.map(p => p.id)).toContain('0xhigh_tvl');
    });

    it('includes WETH pools for tokenIn and tokenOut when available', async () => {
      const directPool = makeAggV4Pool('0xdirect', TOKEN_IN, TOKEN_OUT);
      const wethTokenInPool = makeAggV4Pool('0xweth_in', WETH, TOKEN_IN);
      const wethTokenOutPool = makeAggV4Pool('0xweth_out', WETH, TOKEN_OUT);

      const result = await selector.filterPools(
        [directPool, wethTokenInPool, wethTokenOutPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).toContain('0xdirect');
      expect(ids).toContain('0xweth_in');
      expect(ids).toContain('0xweth_out');
    });

    it('should return empty array when no pools are provided', async () => {
      const result = await selector.filterPools(
        [],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(0);
    });
  });

  describe('default aggHooksPoolSelectionConfig (direct + one-hop only)', () => {
    it('returns direct and one-hop pairs with default config', async () => {
      const directPool = makeAggV4Pool('0xdirect', TOKEN_IN, TOKEN_OUT);
      const tokenInOnlyPool = makeAggV4Pool('0xin_only', TOKEN_IN, TOKEN_OTHER);
      const tokenOutOnlyPool = makeAggV4Pool(
        '0xout_only',
        TOKEN_OTHER,
        TOKEN_OUT
      );

      const result = await selectorDefault.filterPools(
        [directPool, tokenInOnlyPool, tokenOutOnlyPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      // With topNOneHopPairs=5, direct pairs + one-hop pairs should be returned.
      expect(result).toHaveLength(3);
      const ids = result.map(p => p.id);
      expect(ids).toContain('0xdirect');
      expect(ids).toContain('0xin_only');
      expect(ids).toContain('0xout_only');
    });

    it('returns one-hop pairs even when no direct pair exists', async () => {
      const tokenInOnlyPool = makeAggV4Pool('0xin_only', TOKEN_IN, TOKEN_OTHER);
      const result = await selectorDefault.filterPools(
        [tokenInOnlyPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      // topNOneHopPairs=5 allows one-hop pools through
      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0xin_only');
    });
  });

  describe('hooksOptions filtering', () => {
    it('should return agg hook pools when hooksOptions is undefined', async () => {
      const pool = makeAggV4Pool('0xpool', TOKEN_IN, TOKEN_OUT);
      const result = await selector.filterPools(
        [pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(1);
    });

    it('should return agg hook pools when hooksOptions is HOOKS_INCLUSIVE', async () => {
      const pool = makeAggV4Pool('0xpool', TOKEN_IN, TOKEN_OUT);
      const result = await selector.filterPools(
        [pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.HOOKS_INCLUSIVE,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(1);
    });

    it('should return agg hook pools when hooksOptions is HOOKS_ONLY (all agg pools have non-zero hooks)', async () => {
      const pool = makeAggV4Pool('0xpool', TOKEN_IN, TOKEN_OUT);
      const result = await selector.filterPools(
        [pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.HOOKS_ONLY,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(1);
    });

    it('should return no pools when hooksOptions is NO_HOOKS (all agg pools have non-zero hooks)', async () => {
      const pool = makeAggV4Pool('0xpool', TOKEN_IN, TOKEN_OUT);
      const result = await selector.filterPools(
        [pool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        HooksOptions.NO_HOOKS,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );
      expect(result).toHaveLength(0);
    });
  });

  describe('protocol-specific pre-filter', () => {
    it('returns only FluidDexLite pools when protocol is FLUIDDEXLITE', async () => {
      const fluidPool = makeAggV4Pool(
        '0xfluid',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_FLUID_LITE
      );
      const stablePool = makeAggV4Pool(
        '0xstable',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_STABLE_SWAP
      );

      const result = await selector.filterPools(
        [fluidPool, stablePool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.FLUIDDEXLITE,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).toContain('0xfluid');
      expect(ids).not.toContain('0xstable');
    });

    it('returns only CurveStableSwapNG pools when protocol is CURVESTABLESWAPNG', async () => {
      const fluidPool = makeAggV4Pool(
        '0xfluid',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_FLUID_LITE
      );
      const stablePool = makeAggV4Pool(
        '0xstable',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_STABLE_SWAP
      );

      const result = await selector.filterPools(
        [fluidPool, stablePool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.CURVESTABLESWAPNG,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).not.toContain('0xfluid');
      expect(ids).toContain('0xstable');
    });

    it('includes pools from all agg hook protocols when protocol is V4 (fallback)', async () => {
      const fluidPool = makeAggV4Pool(
        '0xfluid',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_FLUID_LITE
      );
      const stablePool = makeAggV4Pool(
        '0xstable',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_STABLE_SWAP
      );

      const result = await selector.filterPools(
        [fluidPool, stablePool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      const ids = result.map(p => p.id);
      expect(ids).toContain('0xfluid');
      expect(ids).toContain('0xstable');
    });

    it('returns empty when no pools match the specific protocol address list', async () => {
      // AGG_HOOK_STABLE_SWAP belongs to CURVESTABLESWAPNG, not FLUIDDEXLITE
      const stablePool = makeAggV4Pool(
        '0xstable',
        TOKEN_IN,
        TOKEN_OUT,
        AGG_HOOK_STABLE_SWAP
      );

      const result = await selector.filterPools(
        [stablePool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.FLUIDDEXLITE,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(0);
    });
  });

  describe('unsupported token filtering', () => {
    it('should exclude pools whose tokens are on the routing block list', async () => {
      const unsupportedToken = '0xd233d1f6fd11640081abb8db125f722b5dc729dc';
      const badPool = makeAggV4Pool(
        '0xbad',
        unsupportedToken,
        TOKEN_OUT,
        AGG_HOOK_FLUID_LITE
      );
      const goodPool = makeAggV4Pool('0xgood', TOKEN_IN, TOKEN_OUT);

      // Build a selector wired to a repo whose bootstrap fallback contains
      // the unsupported token — exercises the deny-list filter end-to-end
      // through the cold-start path (compliance fetch fails → bootstrap
      // S3 fetch succeeds with our denied token).
      const denyListedRepo = new FeatureGatedTokensRepository(
        {
          fetchAll: async () => {
            throw new Error('test: forcing cold-start path');
          },
        } as unknown as FeatureGatedTokensFetcher,
        {
          fetch: async () => [
            {
              chainId: ChainId.MAINNET,
              address: unsupportedToken.toLowerCase(),
            },
          ],
        } as unknown as S3FeatureGatedTokensFetcher
      );
      const selectorWithDenyList = new AggHooksTopPoolsSelector(
        fullHeuristicsConfig,
        denyListedRepo
      );

      const result = await selectorWithDenyList.filterPools(
        [badPool, goodPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('0xgood');
    });
  });

  describe('no manuallyGenerateDirectPairs fallback', () => {
    it('does not generate synthetic direct pairs when none exist in pool universe', async () => {
      // Only non-direct pools — BasicTopPoolsSelector would fall back to
      // manuallyGenerateDirectPairs, but AggHooksTopPoolsSelector should not.
      const tokenInOnlyPool = makeAggV4Pool('0xin_only', TOKEN_IN, TOKEN_OTHER);

      const result = await selector.filterPools(
        [tokenInOnlyPool],
        ChainId.MAINNET,
        tokenIn,
        tokenOut,
        Protocol.V4,
        undefined,
        EMPTY_NAMESPACE_CONTEXT,
        ctx,
        {shouldUseCache: true}
      );

      // tokenIn-only pool is included via one-hop heuristic, but no synthetic
      // direct pair (tokenIn ↔ tokenOut) should be fabricated.
      const ids = result.map(p => p.id);
      expect(ids).toContain('0xin_only');
      // No pool with both tokenIn AND tokenOut should appear
      const directPools = result.filter(
        p =>
          (p.token0.id.toLowerCase() === TOKEN_IN.toLowerCase() &&
            p.token1.id.toLowerCase() === TOKEN_OUT.toLowerCase()) ||
          (p.token0.id.toLowerCase() === TOKEN_OUT.toLowerCase() &&
            p.token1.id.toLowerCase() === TOKEN_IN.toLowerCase())
      );
      expect(directPools).toHaveLength(0);
    });
  });
});

// Regression tests pinning the upper-bound formula. The cache-size guardrail
// in BaseCachingPoolDiscoverer derives its limit from getMaxFilteredPoolCount,
// so any drift here changes the cache write threshold. If you bump a
// poolSelectionConfig limit or add a fee tier, expect these to fail and update
// both the formula and these pinned values together.
describe('getMaxFilteredPoolCount', () => {
  it('returns 98 for defaultPoolSelectionConfig', () => {
    // 24 (max(topNDirectPairs=2, MAX_MANUAL_DIRECT_PAIRS_FALLBACK=24))
    // + 10 (2 × topNOneHopPairs=5)
    // + 40 (10 intermediaries × (topNSecondHopPairs=2 + WETH + ETH))
    // + 2  (topNPairs)
    // + 12 (2 × topNWithBaseToken=6)
    // + 4  (top WETH/ETH × {tokenIn, tokenOut})
    // + 6  (2 × topNWithBaseTokenEach=3 native base-token pools)
    // = 98
    expect(getMaxFilteredPoolCount(defaultPoolSelectionConfig)).toBe(98);
  });

  it('MAX_MANUAL_DIRECT_PAIRS_FALLBACK matches the V4 grid + registry caps', () => {
    // V4 is the worst case for manuallyGenerateDirectPairs: the canonical
    // grid (V4FeeAmounts.length = 8) plus up to MAX_REGISTRY_ENTRIES_PER_PAIR
    // hookless (8) and hooked (8) PoolKey-registry entries. If a fee tier is
    // added anywhere or either registry cap moves, this constant should grow
    // and the pinned value above must be updated.
    expect(MAX_MANUAL_DIRECT_PAIRS_FALLBACK).toBe(24);
  });
});

describe('snapshot memoization (SnapshotMemoEnabled)', () => {
  const TOKEN_A = '0x00000000000000000000000000000000000000a1';
  const TOKEN_B = '0x00000000000000000000000000000000000000b2';
  const TOKEN_C = '0x00000000000000000000000000000000000000c3';
  const TOKEN_D = '0x00000000000000000000000000000000000000d4';
  const WETH = WRAPPED_NATIVE_CURRENCY[ChainId.MAINNET].address.toLowerCase();
  const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const HOOK = '0x1234567890123456789012345678901234567890';

  let chainRepository: IChainRepository;
  let legacySelector: BasicTopPoolsSelector;
  let memoSelector: BasicTopPoolsSelector;
  let ctx: Context;
  const featureGatedTokensRepository = FeatureGatedTokensRepository.empty();

  const makeV4Pool = (
    id: string,
    token0: string,
    token1: string,
    tvlUSD: number,
    hooks: string = ADDRESS_ZERO
  ): V4PoolInfo =>
    ({
      id,
      token0: {id: token0},
      token1: {id: token1},
      tvlUSD,
      tvlETH: tvlUSD,
      feeTier: '3000',
      tickSpacing: '60',
      hooks,
      liquidity: '10000',
    }) as V4PoolInfo;

  // Universe engaging every stage: direct pairs with TVL ties, one-hop pools,
  // second-hop via intermediary, base-token (USDC) pools, WETH/ETH pools,
  // hooked pools, and an agg-hook pool that Basic must exclude.
  const buildV4Universe = (): V4PoolInfo[] => [
    makeV4Pool('0xd1', TOKEN_A, TOKEN_B, 500),
    makeV4Pool('0xd2', TOKEN_A, TOKEN_B, 500), // TVL tie with 0xd1
    makeV4Pool('0xd1', TOKEN_A, TOKEN_B, 450), // duplicate id, different TVL
    makeV4Pool('0xd3', TOKEN_A, TOKEN_B, 900, HOOK),
    makeV4Pool('0xh1', TOKEN_A, TOKEN_C, 800),
    makeV4Pool('0xh2', TOKEN_B, TOKEN_C, 700, HOOK),
    makeV4Pool('0xh3', TOKEN_C, TOKEN_D, 600),
    makeV4Pool('0xw1', TOKEN_A, WETH, 1200),
    makeV4Pool('0xw2', TOKEN_B, WETH, 1100),
    makeV4Pool('0xe1', TOKEN_A, ADDRESS_ZERO, 300),
    makeV4Pool('0xu1', TOKEN_A, USDC, 1000),
    makeV4Pool('0xu2', TOKEN_B, USDC, 950),
    makeV4Pool('0xt1', TOKEN_C, WETH, 2000),
    makeV4Pool('0xt2', TOKEN_D, USDC, 1900),
    makeV4Pool('0xagg', TOKEN_A, TOKEN_B, 5000, FLUID_DEX_LITE[0]),
  ];

  const buildV3Universe = (): V3PoolInfo[] =>
    buildV4Universe().map(
      pool =>
        ({
          id: pool.id,
          token0: pool.token0,
          token1: pool.token1,
          tvlUSD: pool.tvlUSD,
          tvlETH: pool.tvlETH,
          feeTier: '3000',
          liquidity: '10000',
        }) as V3PoolInfo
    );

  const buildV2Universe = (): V2PoolInfo[] =>
    buildV4Universe().map(
      pool =>
        ({
          id: pool.id,
          token0: pool.token0,
          token1: pool.token1,
          reserveUSD: pool.tvlUSD,
          reserve: pool.tvlUSD,
          supply: 10000,
        }) as V2PoolInfo
    );

  beforeEach(() => {
    chainRepository = new HardcodedChainRepository();
    legacySelector = new BasicTopPoolsSelector(
      chainRepository,
      poolSelectionConfig,
      featureGatedTokensRepository
    );
    memoSelector = new BasicTopPoolsSelector(
      chainRepository,
      poolSelectionConfig,
      featureGatedTokensRepository,
      true
    );
    ctx = buildTestContext();
  });

  const HOOKS_VARIANTS: Array<HooksOptions | undefined> = [
    undefined,
    HooksOptions.HOOKS_INCLUSIVE,
    HooksOptions.HOOKS_ONLY,
    HooksOptions.NO_HOOKS,
  ];

  const PAIRS: Array<[Address, Address]> = [
    [new Address(TOKEN_A), new Address(TOKEN_B)],
    [new Address(TOKEN_A), new Address(TOKEN_D)],
    [new Address(TOKEN_C), new Address(USDC)],
  ];

  // The selection-view memo only engages for arrays the discoverer marked
  // identity-stable; tests mark their universes to exercise the fast path.
  const stable = <T extends UniPoolInfo[]>(pools: T): T => {
    markPoolsArrayMemoStable(pools);
    return pools;
  };

  it('produces output identical to the legacy path across protocols, hooksOptions, and pairs', async () => {
    const universes: Array<[Protocol, UniPoolInfo[]]> = [
      [Protocol.V2, stable(buildV2Universe())],
      [Protocol.V3, stable(buildV3Universe())],
      [Protocol.V4, stable(buildV4Universe())],
    ];
    for (const [protocol, pools] of universes) {
      for (const hooksOptions of HOOKS_VARIANTS) {
        for (const [tokenIn, tokenOut] of PAIRS) {
          const legacyResult = await legacySelector.filterPools(
            pools,
            ChainId.MAINNET,
            tokenIn,
            tokenOut,
            protocol,
            hooksOptions,
            EMPTY_NAMESPACE_CONTEXT,
            ctx,
            {shouldUseCache: true}
          );
          const memoResult = await memoSelector.filterPools(
            pools,
            ChainId.MAINNET,
            tokenIn,
            tokenOut,
            protocol,
            hooksOptions,
            EMPTY_NAMESPACE_CONTEXT,
            ctx,
            {shouldUseCache: true}
          );
          expect(memoResult, `${protocol} ${hooksOptions} ${tokenIn}`).toEqual(
            legacyResult
          );
        }
      }
    }
  });

  it('stays consistent on repeated calls against the same pools array (memoized view reuse)', async () => {
    const pools = stable(buildV4Universe());
    const [tokenIn, tokenOut] = PAIRS[0];
    const args = [
      pools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true},
    ] as const;

    const first = await memoSelector.filterPools(...args);
    const second = await memoSelector.filterPools(...args);
    expect(second).toEqual(first);
  });

  it('keeps legacy behavior (and output parity) for arrays not marked memo-stable', async () => {
    // Direct/Static discoverers pass fresh per-request arrays; the fast
    // path must not engage for them, and output must still match legacy.
    const unmarkedPools = buildV4Universe();
    const [tokenIn, tokenOut] = PAIRS[0];

    const legacyResult = await legacySelector.filterPools(
      unmarkedPools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true}
    );
    const memoResult = await memoSelector.filterPools(
      unmarkedPools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true}
    );

    expect(memoResult).toEqual(legacyResult);
  });

  it('rebuilds the view when a new pools array is supplied', async () => {
    const pools = stable(buildV4Universe());
    const [tokenIn, tokenOut] = PAIRS[0];
    // Warm the memo with the original universe.
    await memoSelector.filterPools(
      pools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true}
    );

    const grownPools = stable([
      ...pools,
      makeV4Pool('0xnew', TOKEN_A, TOKEN_B, 99999),
    ]);
    const legacyResult = await legacySelector.filterPools(
      grownPools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true}
    );
    const memoResult = await memoSelector.filterPools(
      grownPools,
      ChainId.MAINNET,
      tokenIn,
      tokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      {shouldUseCache: true}
    );

    expect(memoResult.map(p => p.id)).toContain('0xnew');
    expect(memoResult).toEqual(legacyResult);
  });

  it('bypasses the fast path on permissioned-hook chains and matches legacy behavior', async () => {
    const SEPOLIA_PERMISSIONED_HOOK =
      '0x2435accb60e5feead7b670c35a02b0de101a4880';
    const sepoliaTokenIn = new Address(
      '0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14'
    );
    const sepoliaTokenOut = new Address(
      '0x41C0d18d34C61e36145491a6e5cf971819f14159'
    );
    const permPool = makeV4Pool(
      '0xperm',
      sepoliaTokenIn.address.toLowerCase(),
      sepoliaTokenOut.address.toLowerCase(),
      5000,
      SEPOLIA_PERMISSIONED_HOOK
    );
    const normalPool = makeV4Pool(
      '0xnorm',
      sepoliaTokenIn.address.toLowerCase(),
      sepoliaTokenOut.address.toLowerCase(),
      5000
    );

    const sepoliaPools = stable([permPool, normalPool]);
    const legacyDirective = {shouldUseCache: true};
    const memoDirective = {shouldUseCache: true};
    const legacyResult = await legacySelector.filterPools(
      sepoliaPools,
      ChainId.SEPOLIA,
      sepoliaTokenIn,
      sepoliaTokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      legacyDirective
    );
    const memoResult = await memoSelector.filterPools(
      sepoliaPools,
      ChainId.SEPOLIA,
      sepoliaTokenIn,
      sepoliaTokenOut,
      Protocol.V4,
      undefined,
      EMPTY_NAMESPACE_CONTEXT,
      ctx,
      memoDirective
    );

    expect(memoResult.map(p => p.id)).not.toContain('0xperm');
    expect(memoResult).toEqual(legacyResult);
    expect(memoDirective).toEqual(legacyDirective);
  });

  describe('warmSnapshot (selection-view prebuild)', () => {
    const BUILD_METRIC = buildMetricKey(
      'TopPoolsSelector.SelectionView.Build.Latency.dist'
    );
    const PREBUILD_METRIC = buildMetricKey(
      'TopPoolsSelector.SelectionView.Prebuild'
    );
    const builds = (metricsCtx: TestContext) =>
      metricsCtx.metrics.distStore.filter(
        entry => entry.metric_name === BUILD_METRIC
      ).length;
    // V4 views are bypassed on chains with permissioned hooks (mainnet and
    // Base among them), so V4 cases run on a chain without any.
    const V4_VIEW_CHAIN = ChainId.ARBITRUM;
    const select = (
      selector: BasicTopPoolsSelector,
      pools: UniPoolInfo[],
      protocol: Protocol,
      hooksOptions: HooksOptions | undefined,
      selectCtx: Context,
      pair: [Address, Address] = PAIRS[0],
      chainId: ChainId = ChainId.MAINNET
    ) =>
      selector.filterPools(
        pools,
        chainId,
        pair[0],
        pair[1],
        protocol,
        hooksOptions,
        EMPTY_NAMESPACE_CONTEXT,
        selectCtx,
        {shouldUseCache: true}
      );

    it('prebuilds the view the first request uses, with output identical to the legacy path', async () => {
      const {globalSet} = await featureGatedTokensRepository.getSnapshot(ctx);
      const universes: Array<[Protocol, UniPoolInfo[], ChainId]> = [
        [Protocol.V2, stable(buildV2Universe()), ChainId.MAINNET],
        [Protocol.V3, stable(buildV3Universe()), ChainId.MAINNET],
        [Protocol.V4, stable(buildV4Universe()), V4_VIEW_CHAIN],
      ];
      for (const [protocol, pools, chainId] of universes) {
        const warmCtx = buildTestContext();
        await memoSelector.warmSnapshot(
          pools,
          globalSet,
          chainId,
          protocol,
          warmCtx
        );
        expect(builds(warmCtx), `${protocol} warm`).toBe(1);
        for (const pair of PAIRS) {
          const requestCtx = buildTestContext();
          const warmed = await select(
            memoSelector,
            pools,
            protocol,
            undefined,
            requestCtx,
            pair,
            chainId
          );
          const legacy = await select(
            legacySelector,
            pools,
            protocol,
            undefined,
            buildTestContext(),
            pair,
            chainId
          );
          expect(builds(requestCtx), `${protocol}`).toBe(0);
          expect(warmed, `${protocol} ${pair[0]}`).toEqual(legacy);
        }
      }
    });

    it('prebuilds the hooksOptions variants requests have used for the chain and protocol', async () => {
      const {globalSet} = await featureGatedTokensRepository.getSnapshot(ctx);
      await select(
        memoSelector,
        stable(buildV4Universe()),
        Protocol.V4,
        HooksOptions.NO_HOOKS,
        buildTestContext(),
        PAIRS[0],
        V4_VIEW_CHAIN
      );

      const next = stable(buildV4Universe());
      const warmCtx = buildTestContext();
      await memoSelector.warmSnapshot(
        next,
        globalSet,
        V4_VIEW_CHAIN,
        Protocol.V4,
        warmCtx
      );
      expect(builds(warmCtx), 'warm').toBe(1);

      const noHooksCtx = buildTestContext();
      const noHooks = await select(
        memoSelector,
        next,
        Protocol.V4,
        HooksOptions.NO_HOOKS,
        noHooksCtx,
        PAIRS[0],
        V4_VIEW_CHAIN
      );
      expect(builds(noHooksCtx), 'no-hooks request').toBe(0);
      expect(noHooks).toEqual(
        await select(
          legacySelector,
          next,
          Protocol.V4,
          HooksOptions.NO_HOOKS,
          buildTestContext(),
          PAIRS[0],
          V4_VIEW_CHAIN
        )
      );

      // Never requested, so not prebuilt: built lazily as before.
      const inclusiveCtx = buildTestContext();
      await select(
        memoSelector,
        next,
        Protocol.V4,
        undefined,
        inclusiveCtx,
        PAIRS[0],
        V4_VIEW_CHAIN
      );
      expect(builds(inclusiveCtx), 'inclusive request').toBe(1);
    });

    it('builds nothing where the request path would not use a view', async () => {
      const {globalSet} = await featureGatedTokensRepository.getSnapshot(ctx);
      const cases: Array<[BasicTopPoolsSelector, UniPoolInfo[], ChainId]> = [
        // Snapshot memo disabled.
        [legacySelector, stable(buildV4Universe()), V4_VIEW_CHAIN],
        // Array not marked memo-stable (per-request discoverer output).
        [memoSelector, buildV4Universe(), V4_VIEW_CHAIN],
        // Permissioned-hook chain: V4 views are bypassed there.
        [memoSelector, stable(buildV4Universe()), ChainId.MAINNET],
      ];
      for (const [selector, pools, chainId] of cases) {
        const warmCtx = buildTestContext();
        await selector.warmSnapshot(
          pools,
          globalSet,
          chainId,
          Protocol.V4,
          warmCtx
        );
        expect(builds(warmCtx)).toBe(0);
        expect(warmCtx.metrics.countStore[PREBUILD_METRIC]).toBeUndefined();
      }
    });

    it('does not rebuild a view that already exists', async () => {
      const {globalSet} = await featureGatedTokensRepository.getSnapshot(ctx);
      const pools = stable(buildV3Universe());
      await select(
        memoSelector,
        pools,
        Protocol.V3,
        undefined,
        buildTestContext()
      );

      const warmCtx = buildTestContext();
      await memoSelector.warmSnapshot(
        pools,
        globalSet,
        ChainId.MAINNET,
        Protocol.V3,
        warmCtx
      );
      expect(builds(warmCtx)).toBe(0);
      expect(warmCtx.metrics.countStore[PREBUILD_METRIC]).toBe(0);
    });
  });

  describe('event-loop slicing', () => {
    const CHAIN = ChainId.ARBITRUM;
    const HUB_ADDRESSES = [
      ADDRESS_ZERO,
      ...BASE_TOKENS_PER_CHAIN[CHAIN].map(token => token.address),
    ];
    const BUILD_METRIC = buildMetricKey(
      'TopPoolsSelector.SelectionView.Build.Latency.dist'
    );
    const PREBUILD_METRIC = buildMetricKey(
      'TopPoolsSelector.SelectionView.Prebuild'
    );
    const builds = (metricsCtx: TestContext) =>
      metricsCtx.metrics.distStore.filter(
        entry => entry.metric_name === BUILD_METRIC
      ).length;
    const randomToken = (index: number) =>
      `0x${index.toString(16).padStart(40, '0')}`;

    class RecordingMetric extends TestMetric {
      readonly countCalls: Array<{
        name: string;
        value: number;
        tags: string[];
      }> = [];
      override async count(
        name: string,
        value: number,
        opts?: MetricOptions
      ): Promise<void> {
        this.countCalls.push({name, value, tags: opts?.tags ?? []});
        return super.count(name, value, opts);
      }
    }
    const recordingContext = () => {
      const metrics = new RecordingMetric();
      return {
        recordingCtx: new TestContext(metrics, new TestLogger()),
        metrics,
      };
    };
    const countTags = (metrics: RecordingMetric, metric: string) =>
      metrics.countCalls
        .filter(call => call.name === buildMetricKey(metric))
        .map(call => call.tags.filter(tag => !tag.startsWith('chain:')));

    // Seeded, so the universe is fixed. Hub-heavy like a production
    // snapshot (most pools pair with WETH, ETH or a base token), with
    // duplicate ids, TVL ties and hooked pools, and large enough that a
    // view build spans several slices.
    const buildHubHeavyUniverse = (): V4PoolInfo[] => {
      let seed = 7;
      const random = () =>
        (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const pick = <T>(values: T[]) =>
        values[Math.floor(random() * values.length)];
      const pools: V4PoolInfo[] = [];
      for (let index = 0; index < 3000; index++) {
        const tvlUSD = random() < 0.1 ? 1000 : Math.floor(random() * 1e6);
        if (index > 0 && random() < 0.01) {
          const original = pick(pools);
          pools.push({...original, tvlUSD, tvlETH: tvlUSD});
          continue;
        }
        const token0 =
          random() < 0.6
            ? pick(HUB_ADDRESSES).toLowerCase()
            : randomToken(1 + Math.floor(random() * 400));
        const token1 = randomToken(1 + Math.floor(random() * 400));
        pools.push(
          makeV4Pool(
            `0x${(index + 1).toString(16).padStart(64, '0')}`,
            token0,
            token0 === token1 ? randomToken(401) : token1,
            tvlUSD,
            random() < 0.2 ? HOOK : ADDRESS_ZERO
          )
        );
      }
      return pools;
    };

    const [WETH_ARB, , , USDC_ARB] = BASE_TOKENS_PER_CHAIN[CHAIN].map(
      token => new Address(token.address)
    );
    const SLICED_PAIRS: Array<[Address, Address]> = [
      [WETH_ARB, USDC_ARB],
      [new Address(randomToken(5)), WETH_ARB],
      [new Address(ADDRESS_ZERO), new Address(randomToken(99))],
      [new Address(randomToken(17)), new Address(randomToken(42))],
      [USDC_ARB, new Address(randomToken(3))],
    ];

    const selectorWithSliceMs = (snapshotMemo: boolean, sliceMs: number) =>
      new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        featureGatedTokensRepository,
        snapshotMemo,
        undefined,
        sliceMs
      );

    const select = (
      selector: BasicTopPoolsSelector,
      pools: UniPoolInfo[],
      selectCtx: Context,
      pair: [Address, Address] = SLICED_PAIRS[0],
      hooksOptions?: HooksOptions
    ) =>
      selector.filterPools(
        pools,
        CHAIN,
        pair[0],
        pair[1],
        Protocol.V4,
        hooksOptions,
        EMPTY_NAMESPACE_CONTEXT,
        selectCtx,
        {shouldUseCache: true}
      );

    it('selects the same pools in the same order as the unsliced legacy path', async () => {
      const pools = stable(buildHubHeavyUniverse());
      const slicedSelector = selectorWithSliceMs(true, 0);
      const unslicedSelector = selectorWithSliceMs(
        false,
        Number.POSITIVE_INFINITY
      );
      for (const hooksOptions of HOOKS_VARIANTS) {
        for (const pair of SLICED_PAIRS) {
          const unsliced = await select(
            unslicedSelector,
            pools,
            buildTestContext(),
            pair,
            hooksOptions
          );
          const sliced = await select(
            slicedSelector,
            pools,
            buildTestContext(),
            pair,
            hooksOptions
          );
          expect(unsliced.length, `${pair[0]} ${hooksOptions}`).toBeGreaterThan(
            0
          );
          expect(sliced, `${pair[0]} ${hooksOptions}`).toEqual(unsliced);
        }
      }
    });

    const immediateRunsBefore = async (work: () => Promise<unknown>) => {
      let immediateRan = false;
      setImmediate(() => {
        immediateRan = true;
      });
      await work();
      return immediateRan;
    };

    const yieldsWhileBuildingAndSelecting = async (sliceMs: number) => {
      const pools = stable(buildHubHeavyUniverse());
      const selector = selectorWithSliceMs(true, sliceMs);
      const {globalSet} =
        await featureGatedTokensRepository.getSnapshot(buildTestContext());
      const yieldedWhileBuilding = await immediateRunsBefore(() =>
        selector.warmSnapshot(
          pools,
          globalSet,
          CHAIN,
          Protocol.V4,
          buildTestContext()
        )
      );
      const yieldedWhileSelecting = await immediateRunsBefore(() =>
        select(selector, pools, buildTestContext())
      );
      return {yieldedWhileBuilding, yieldedWhileSelecting};
    };

    it('yields to the event loop while building a view and while selecting from it', async () => {
      expect(await yieldsWhileBuildingAndSelecting(0)).toEqual({
        yieldedWhileBuilding: true,
        yieldedWhileSelecting: true,
      });
    });

    it('runs each step to completion in one task when slicing is off', async () => {
      expect(
        await yieldsWhileBuildingAndSelecting(Number.POSITIVE_INFINITY)
      ).toEqual({yieldedWhileBuilding: false, yieldedWhileSelecting: false});
    });

    it('shares one in-flight build between concurrent requests and a prewarm', async () => {
      const pools = stable(buildHubHeavyUniverse());
      const slicedSelector = selectorWithSliceMs(true, 0);
      const {recordingCtx, metrics} = recordingContext();
      const {globalSet} =
        await featureGatedTokensRepository.getSnapshot(buildTestContext());
      const [first, second] = await Promise.all([
        select(slicedSelector, pools, recordingCtx),
        select(slicedSelector, pools, recordingCtx),
        slicedSelector.warmSnapshot(
          pools,
          globalSet,
          CHAIN,
          Protocol.V4,
          recordingCtx
        ),
      ]);
      await select(slicedSelector, pools, recordingCtx);

      expect(builds(recordingCtx)).toBe(1);
      expect(
        countTags(metrics, 'TopPoolsSelector.SelectionView.Build')
      ).toEqual([[`protocol:${Protocol.V4}`, 'status:success']]);
      const cacheResults = countTags(
        metrics,
        'TopPoolsSelector.SelectionView.Cache'
      ).map(tags => tags.find(tag => tag.startsWith('result:')));
      expect(cacheResults).toHaveLength(3);
      const [concurrentResults, laterResult] = [
        cacheResults.slice(0, 2),
        cacheResults[2],
      ];
      for (const result of concurrentResults) {
        expect(['result:miss', 'result:inflight']).toContain(result);
      }
      expect(concurrentResults).toContain('result:inflight');
      expect(laterResult).toBe('result:hit');
      const unsliced = await select(
        selectorWithSliceMs(false, Number.POSITIVE_INFINITY),
        pools,
        buildTestContext()
      );
      expect(first).toEqual(unsliced);
      expect(second).toEqual(unsliced);
    });

    it('counts a failed build, drops it, and keeps building views for the chain', async () => {
      const pools = buildHubHeavyUniverse();
      const [firstPool] = pools;
      const {token0} = firstPool;
      let failNextRead = true;
      Object.defineProperty(firstPool, 'token0', {
        get: () => {
          if (failNextRead) {
            failNextRead = false;
            throw new Error('malformed snapshot entry');
          }
          return token0;
        },
      });
      stable(pools);
      const slicedSelector = selectorWithSliceMs(true, 0);

      const {recordingCtx: failedCtx, metrics: failedMetrics} =
        recordingContext();
      await expect(select(slicedSelector, pools, failedCtx)).rejects.toThrow(
        'malformed snapshot entry'
      );
      expect(builds(failedCtx)).toBe(0);
      expect(
        countTags(failedMetrics, 'TopPoolsSelector.SelectionView.Build')
      ).toEqual([
        [
          `protocol:${Protocol.V4}`,
          'status:failure',
          'reason:selection_view_build_error',
        ],
      ]);

      // The failed build must not block later builds queued for this chain.
      const otherVariantCtx = buildTestContext();
      await select(
        slicedSelector,
        pools,
        otherVariantCtx,
        SLICED_PAIRS[0],
        HooksOptions.HOOKS_ONLY
      );
      expect(builds(otherVariantCtx)).toBe(1);

      const retryCtx = buildTestContext();
      const retried = await select(slicedSelector, pools, retryCtx);
      expect(builds(retryCtx)).toBe(1);
      expect(retried).toEqual(
        await select(
          selectorWithSliceMs(false, Number.POSITIVE_INFINITY),
          pools,
          buildTestContext()
        )
      );
    });

    it('counts non-canonical drops once per view build, with the same total as the unsliced path', async () => {
      const pools = stable(buildHubHeavyUniverse());
      const usdc = USDC_ARB.address.toLowerCase();
      const canonicalUsdcPool = pools.find(
        pool => pool.token0.id === usdc || pool.token1.id === usdc
      );
      if (canonicalUsdcPool === undefined) {
        throw new Error('fixture has no USDC pool');
      }
      CanonicalPools.__TEST_ONLY__injectTestData({
        [CHAIN]: {[usdc]: [canonicalUsdcPool.id]},
      });
      try {
        const {recordingCtx: slicedCtx, metrics: slicedMetrics} =
          recordingContext();
        const sliced = await select(
          selectorWithSliceMs(true, 0),
          pools,
          slicedCtx
        );
        const {recordingCtx: unslicedCtx, metrics: unslicedMetrics} =
          recordingContext();
        const unsliced = await select(
          selectorWithSliceMs(false, Number.POSITIVE_INFINITY),
          pools,
          unslicedCtx
        );

        const drops = (metrics: RecordingMetric) =>
          metrics.countCalls
            .filter(call => call.name === METRIC_NON_CANONICAL_POOL)
            .map(call => call.value);
        // The hub-heavy universe spreads USDC pools over every build chunk.
        expect(drops(unslicedMetrics)).toHaveLength(1);
        expect(drops(unslicedMetrics)[0]).toBeGreaterThan(100);
        expect(drops(slicedMetrics)).toEqual(drops(unslicedMetrics));
        expect(sliced).toEqual(unsliced);
      } finally {
        CanonicalPools.__TEST_ONLY__injectTestData();
      }
    });

    const emptyFetcher = {
      fetchAll: async () => ({tokens: [], skippedUnsupportedChains: 0}),
    };
    const emptyBootstrapFetcher = {fetch: async () => []};

    it('applies the deny list the same way on the view and the unsliced path', async () => {
      const usdc = USDC_ARB.address.toLowerCase();
      const gatedTokens = new Set([usdc]);
      class GatedRepository extends FeatureGatedTokensRepository {
        override async getSnapshot(snapshotCtx: UniContext) {
          return {
            ...(await super.getSnapshot(snapshotCtx)),
            globalSet: gatedTokens,
          };
        }
      }
      const repository = new GatedRepository(
        emptyFetcher,
        emptyBootstrapFetcher
      );
      const selectorFor = (snapshotMemo: boolean, sliceMs: number) =>
        new BasicTopPoolsSelector(
          chainRepository,
          poolSelectionConfig,
          repository,
          snapshotMemo,
          undefined,
          sliceMs
        );
      const pools = stable(buildHubHeavyUniverse());
      const viewSelector = selectorFor(true, 0);
      const unslicedSelector = selectorFor(false, Number.POSITIVE_INFINITY);
      const pairsWithoutUsdc = SLICED_PAIRS.filter(
        pair => !pair.some(token => token.address.toLowerCase() === usdc)
      );
      for (const pair of pairsWithoutUsdc) {
        const fromView = await select(
          viewSelector,
          pools,
          buildTestContext(),
          pair
        );
        expect(
          fromView.some(
            pool => pool.token0.id === usdc || pool.token1.id === usdc
          )
        ).toBe(false);
        expect(fromView).toEqual(
          await select(unslicedSelector, pools, buildTestContext(), pair)
        );
      }
    });

    it('starts the request slice at stage 1, after the snapshot reads', async () => {
      let fakeNow = 0;
      const snapshotRead = {advancesClockMs: 0};
      class ClockAdvancingRepository extends FeatureGatedTokensRepository {
        override async getSnapshot(snapshotCtx: UniContext) {
          const snapshot = await super.getSnapshot(snapshotCtx);
          fakeNow += snapshotRead.advancesClockMs;
          return snapshot;
        }
      }
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        new ClockAdvancingRepository(emptyFetcher, emptyBootstrapFetcher),
        true,
        undefined,
        10,
        undefined,
        () => fakeNow
      );
      const pools = stable(buildHubHeavyUniverse());
      await select(selector, pools, buildTestContext());

      snapshotRead.advancesClockMs = 1000;
      expect(
        await immediateRunsBefore(() =>
          select(selector, pools, buildTestContext())
        )
      ).toBe(false);
    });

    it('yields after the unsliced fallback filter once its slice has elapsed', async () => {
      let fakeNow = 0;
      const pools = buildHubHeavyUniverse();
      const [firstPool] = pools;
      const {token0} = firstPool;
      let filterStarted = false;
      Object.defineProperty(firstPool, 'token0', {
        get: () => {
          if (!filterStarted) {
            filterStarted = true;
            fakeNow += 1000;
          }
          return token0;
        },
      });
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        featureGatedTokensRepository,
        true,
        undefined,
        10,
        undefined,
        () => fakeNow
      );
      expect(
        await immediateRunsBefore(() =>
          select(selector, pools, buildTestContext())
        )
      ).toBe(true);
    });

    it('skips the view in the prewarm and in requests whose ERC-4626 snapshot has assets', async () => {
      const xStock = randomToken(5);
      const wxStock = randomToken(6);
      const hook = randomToken(7);
      const erc4626Snapshot = createErc4626RegistrySnapshot(
        [
          {
            xStock,
            wxStock,
            hookAddress: hook,
            poolId: `0x${'ab'.repeat(32)}`,
            feeTier: '0',
            tickSpacing: '0',
          },
        ],
        0
      );
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        featureGatedTokensRepository,
        true,
        undefined,
        0,
        {getSnapshot: async () => erc4626Snapshot}
      );
      const pools = stable(buildHubHeavyUniverse());
      const {globalSet} =
        await featureGatedTokensRepository.getSnapshot(buildTestContext());
      const warmCtx = buildTestContext();
      await selector.warmSnapshot(
        pools,
        globalSet,
        CHAIN,
        Protocol.V4,
        warmCtx
      );
      expect(builds(warmCtx)).toBe(0);

      const requestCtx = buildTestContext();
      await selector.filterPools(
        pools,
        CHAIN,
        WETH_ARB,
        USDC_ARB,
        Protocol.V4,
        undefined,
        createNamespaceContext([], erc4626Snapshot),
        requestCtx,
        {shouldUseCache: true}
      );
      expect(builds(requestCtx)).toBe(0);
    });

    it('runs one view build at a time per chain and protocol', async () => {
      const reads: string[] = [];
      class ObservedDenyList extends Set<string> {
        constructor(private readonly label: string) {
          super();
        }
        override has(token: string): boolean {
          reads.push(this.label);
          return super.has(token);
        }
      }
      const denyListByCtx = new Map<UniContext, Set<string>>();
      class PerRequestDenyListRepository extends FeatureGatedTokensRepository {
        override async getSnapshot(snapshotCtx: UniContext) {
          const snapshot = await super.getSnapshot(snapshotCtx);
          return {
            ...snapshot,
            globalSet: denyListByCtx.get(snapshotCtx) ?? snapshot.globalSet,
          };
        }
      }
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        new PerRequestDenyListRepository(emptyFetcher, emptyBootstrapFetcher),
        true,
        undefined,
        0
      );
      const pools = stable(buildHubHeavyUniverse());
      const noHooksCtx = buildTestContext();
      const hooksOnlyCtx = buildTestContext();
      denyListByCtx.set(noHooksCtx, new ObservedDenyList('no-hooks'));
      denyListByCtx.set(hooksOnlyCtx, new ObservedDenyList('hooks-only'));

      await Promise.all([
        select(
          selector,
          pools,
          noHooksCtx,
          SLICED_PAIRS[0],
          HooksOptions.NO_HOOKS
        ),
        select(
          selector,
          pools,
          hooksOnlyCtx,
          SLICED_PAIRS[0],
          HooksOptions.HOOKS_ONLY
        ),
      ]);

      const switches = reads.filter(
        (label, index) => index > 0 && label !== reads[index - 1]
      ).length;
      expect(new Set(reads)).toEqual(new Set(['no-hooks', 'hooks-only']));
      expect(switches).toBe(1);
    });

    it('counts a build queued behind another and times it from its own start', async () => {
      // Every clock read advances the clock, so a build's latency is the number
      // of reads it makes; two identical builds read it equally often.
      let ticks = 0;
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        featureGatedTokensRepository,
        true,
        undefined,
        0,
        undefined,
        () => ++ticks
      );
      const pools = stable(buildHubHeavyUniverse());
      const firstCtx = buildTestContext();
      const {recordingCtx: queuedCtx, metrics: queuedMetrics} =
        recordingContext();
      await Promise.all([
        selector.warmSnapshot(pools, new Set(), CHAIN, Protocol.V4, firstCtx),
        selector.warmSnapshot(pools, new Set(), CHAIN, Protocol.V4, queuedCtx),
      ]);
      const [firstLatency, queuedLatency] = [firstCtx, queuedCtx].flatMap(
        latencyCtx =>
          latencyCtx.metrics.distStore
            .filter(entry => entry.metric_name === BUILD_METRIC)
            .map(entry => entry.val)
      );
      expect(firstLatency).toBeGreaterThan(0);
      expect(queuedLatency).toBe(firstLatency);

      const QUEUED_METRIC = buildMetricKey(
        'TopPoolsSelector.SelectionView.Build.Queued'
      );
      expect(firstCtx.metrics.countStore[QUEUED_METRIC]).toBeUndefined();
      expect(
        queuedMetrics.countCalls.filter(call => call.name === QUEUED_METRIC)
      ).toEqual([
        {
          name: QUEUED_METRIC,
          value: 1,
          tags: [`chain:${CHAIN}`, `protocol:${Protocol.V4}`],
        },
      ]);
      // Once the queue has drained, the next build does not wait.
      const laterCtx = buildTestContext();
      await selector.warmSnapshot(
        pools,
        new Set(),
        CHAIN,
        Protocol.V4,
        laterCtx
      );
      expect(builds(laterCtx)).toBe(1);
      expect(laterCtx.metrics.countStore[QUEUED_METRIC]).toBeUndefined();
    });

    it('drops a failed build from the queue, so the next build for that key neither waits nor fails', async () => {
      const selector = selectorWithSliceMs(true, 0);
      const pools = buildHubHeavyUniverse();
      const [firstPool] = pools;
      const {token0} = firstPool;
      let failNextRead = true;
      Object.defineProperty(firstPool, 'token0', {
        get: () => {
          if (failNextRead) {
            failNextRead = false;
            throw new Error('malformed snapshot entry');
          }
          return token0;
        },
      });
      stable(pools);
      await expect(
        selector.warmSnapshot(
          pools,
          new Set(),
          CHAIN,
          Protocol.V4,
          buildTestContext()
        )
      ).rejects.toThrow('malformed snapshot entry');

      const {recordingCtx: nextCtx, metrics} = recordingContext();
      await selector.warmSnapshot(
        pools,
        new Set(),
        CHAIN,
        Protocol.V4,
        nextCtx
      );
      expect(builds(nextCtx)).toBe(1);
      expect(
        metrics.countCalls.filter(
          call =>
            call.name ===
            buildMetricKey('TopPoolsSelector.SelectionView.Build.Queued')
        )
      ).toEqual([]);
    });

    it('interleaves concurrent view builds for different protocols, one chunk each per turn', async () => {
      // The fake clock is the work done: every token0 read advances it. The
      // build reads token0 three times per kept pool.
      const TOKEN0_READS_PER_POOL = 3;
      const CHUNK_WORK =
        SELECTION_VIEW_BUILD_CHUNK_SIZE * TOKEN0_READS_PER_POOL;
      let work = 0;
      const meteredUniverse = (copies: number) => {
        const pools = Array.from(
          {length: copies},
          buildHubHeavyUniverse
        ).flat();
        for (const pool of pools) {
          const {token0} = pool;
          Object.defineProperty(pool, 'token0', {
            get: () => {
              work += 1;
              return token0;
            },
          });
        }
        return stable(pools);
      };
      const longPools = meteredUniverse(4);
      const shortPools = meteredUniverse(1);
      // A slice shorter than one chunk makes every build yield at each
      // chunk end.
      const selector = new BasicTopPoolsSelector(
        chainRepository,
        poolSelectionConfig,
        featureGatedTokensRepository,
        true,
        undefined,
        1,
        undefined,
        () => work
      );

      let workAtLastTurn = 0;
      let mostWorkInOneTurn = 0;
      let ticking = true;
      const tick = () => {
        mostWorkInOneTurn = Math.max(mostWorkInOneTurn, work - workAtLastTurn);
        workAtLastTurn = work;
        if (ticking) {
          setImmediate(tick);
        }
      };
      setImmediate(tick);
      const finished: string[] = [];
      const longBuild = selector
        .warmSnapshot(
          longPools,
          new Set(),
          CHAIN,
          Protocol.V4,
          buildTestContext()
        )
        .then(() => finished.push('long'));
      for (let turn = 0; turn < 3; turn++) {
        await new Promise(resolve => setImmediate(resolve));
      }
      expect(work).toBeGreaterThan(0);
      expect(finished).toEqual([]);
      const shortBuild = selector
        .warmSnapshot(
          shortPools,
          new Set(),
          CHAIN,
          Protocol.V3,
          buildTestContext()
        )
        .then(() => finished.push('short'));
      await Promise.all([longBuild, shortBuild]);
      ticking = false;
      tick();

      expect(finished).toEqual(['short', 'long']);
      expect(mostWorkInOneTurn).toBeLessThanOrEqual(2 * CHUNK_WORK);
    });

    it('keeps prewarming the other variants when one variant fails', async () => {
      const selector = selectorWithSliceMs(true, 0);
      const previousSnapshot = stable(buildHubHeavyUniverse());
      for (const hooksOptions of [
        HooksOptions.HOOKS_INCLUSIVE,
        HooksOptions.NO_HOOKS,
        HooksOptions.HOOKS_ONLY,
      ]) {
        await select(
          selector,
          previousSnapshot,
          buildTestContext(),
          SLICED_PAIRS[0],
          hooksOptions
        );
      }

      const pools = buildHubHeavyUniverse();
      const [firstPool] = pools;
      const {token0} = firstPool;
      let failNextRead = true;
      Object.defineProperty(firstPool, 'token0', {
        get: () => {
          if (failNextRead) {
            failNextRead = false;
            throw new Error('malformed snapshot entry');
          }
          return token0;
        },
      });
      stable(pools);
      const {globalSet} =
        await featureGatedTokensRepository.getSnapshot(buildTestContext());
      class PrebuildRejectingMetric extends RecordingMetric {
        override async count(
          name: string,
          value: number,
          opts?: MetricOptions
        ): Promise<void> {
          await super.count(name, value, opts);
          if (name === PREBUILD_METRIC) {
            throw new Error('metrics backend unavailable');
          }
        }
      }
      const metrics = new PrebuildRejectingMetric();
      const warmCtx = new TestContext(metrics, new TestLogger());
      await expect(
        selector.warmSnapshot(pools, globalSet, CHAIN, Protocol.V4, warmCtx)
      ).rejects.toThrow('malformed snapshot entry');
      expect(builds(warmCtx)).toBe(2);
      expect(
        metrics.countCalls
          .filter(call => call.name === PREBUILD_METRIC)
          .map(({value, tags}) => ({value, tags}))
      ).toEqual([
        {
          value: 2,
          tags: [`chain:${CHAIN}`, `protocol:${Protocol.V4}`, 'status:success'],
        },
      ]);

      for (const hooksOptions of [
        HooksOptions.NO_HOOKS,
        HooksOptions.HOOKS_ONLY,
      ]) {
        const requestCtx = buildTestContext();
        await select(
          selector,
          pools,
          requestCtx,
          SLICED_PAIRS[0],
          hooksOptions
        );
        expect(builds(requestCtx), `${hooksOptions}`).toBe(0);
      }
    });

    it('keeps one canonical-pool lift state for a whole sliced build', async () => {
      const liftedToken = randomToken(17);
      const pools = stable(buildHubHeavyUniverse());
      const canonicalPool = pools.find(
        pool => pool.token0.id === liftedToken || pool.token1.id === liftedToken
      );
      if (canonicalPool === undefined) {
        throw new Error('fixture has no pool for the lifted token');
      }
      CanonicalPools.__TEST_ONLY__injectTestData({
        [CHAIN]: {
          [liftedToken]: {
            symbol: 'LIFTED',
            pools: [canonicalPool.id],
            enforcedWhile: CanonicalPoolsCondition.POOL_MANAGER_NOT_DISTRIBUTOR,
          },
        },
      });
      try {
        const liftCtx = buildTestContext();
        await CanonicalPools.resolveConditions(
          CHAIN,
          new FakeCanonicalPoolsConditionReader(() => true),
          liftCtx
        );
        const pair: [Address, Address] = [new Address(liftedToken), WETH_ARB];
        const unsliced = await select(
          selectorWithSliceMs(false, Number.POSITIVE_INFINITY),
          pools,
          buildTestContext(),
          pair
        );
        // Only the lift admits more than the canonical pool for this token.
        expect(
          unsliced.filter(
            pool =>
              pool.token0.id === liftedToken || pool.token1.id === liftedToken
          ).length
        ).toBeGreaterThan(1);

        // Re-enforces the entry while the prewarm build is past its first chunk.
        const midBuildPool = pools[1000];
        const {token0} = midBuildPool;
        let flipPending = true;
        Object.defineProperty(midBuildPool, 'token0', {
          get: () => {
            if (flipPending) {
              flipPending = false;
              void CanonicalPools.resolveConditions(
                CHAIN,
                new FakeCanonicalPoolsConditionReader(() => false),
                liftCtx
              );
            }
            return token0;
          },
        });
        const slicedSelector = selectorWithSliceMs(true, 0);
        const {globalSet} =
          await featureGatedTokensRepository.getSnapshot(buildTestContext());
        await slicedSelector.warmSnapshot(
          pools,
          globalSet,
          CHAIN,
          Protocol.V4,
          buildTestContext()
        );
        expect(flipPending).toBe(false);

        // Lifted again, so only the prebuilt view can differ from the reference.
        await CanonicalPools.resolveConditions(
          CHAIN,
          new FakeCanonicalPoolsConditionReader(() => true),
          liftCtx
        );
        expect(
          await select(slicedSelector, pools, buildTestContext(), pair)
        ).toEqual(unsliced);
      } finally {
        CanonicalPools.__TEST_ONLY__injectTestData();
      }
    });

    it('rejects an invalid slice budget at construction', () => {
      expect(() => selectorWithSliceMs(true, -1)).toThrow(
        'sliceMs must be >= 0'
      );
    });
  });

  describe('getTopNPairsFromSorted', () => {
    it('matches getTopNPairs including TVL ties and pre-selected pools', async () => {
      const pools: UniPoolInfo[] = [
        makeV4Pool('0x1', TOKEN_A, TOKEN_B, 500),
        makeV4Pool('0x2', TOKEN_A, TOKEN_C, 500), // tie with 0x1
        makeV4Pool('0x3', TOKEN_B, TOKEN_C, 900),
        makeV4Pool('0x4', TOKEN_C, TOKEN_D, 900), // tie with 0x3
        makeV4Pool('0x5', TOKEN_A, TOKEN_D, 100),
      ];
      const seenLegacy = new Set<string>(['0x3']);
      const seenFast = new Set<string>(['0x3']);

      const legacy = BasicTopPoolsSelector.getTopNPairs(
        pools,
        seenLegacy,
        ChainId.MAINNET,
        poolSelectionConfig
      );
      const sorted = await BasicTopPoolsSelector.buildTvlSortedPools(
        pools,
        new EventLoopSlicer(0)
      );
      const fast = BasicTopPoolsSelector.getTopNPairsFromSorted(
        sorted,
        seenFast,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(fast).toEqual(legacy);
      expect(seenFast).toEqual(seenLegacy);
    });

    it('matches getTopNPairs when the universe has duplicate pool ids with different TVLs', async () => {
      // Legacy dedupes via the seen-set BEFORE sorting, so the first
      // occurrence (in input order) wins even when a later duplicate has
      // higher TVL. buildTvlSortedPools must preserve that.
      const pools: UniPoolInfo[] = [
        makeV4Pool('0xdup', TOKEN_A, TOKEN_B, 1),
        makeV4Pool('0xdup', TOKEN_A, TOKEN_B, 1000),
        makeV4Pool('0x9', TOKEN_B, TOKEN_C, 500),
      ];
      const seenLegacy = new Set<string>();
      const seenFast = new Set<string>();

      const legacy = BasicTopPoolsSelector.getTopNPairs(
        pools,
        seenLegacy,
        ChainId.MAINNET,
        poolSelectionConfig
      );
      const fast = BasicTopPoolsSelector.getTopNPairsFromSorted(
        await BasicTopPoolsSelector.buildTvlSortedPools(
          pools,
          new EventLoopSlicer(0)
        ),
        seenFast,
        ChainId.MAINNET,
        poolSelectionConfig
      );

      expect(fast).toEqual(legacy);
      expect(fast.map(p => getPoolTVL(p))).toContain(1); // first occurrence kept
      expect(seenFast).toEqual(seenLegacy);
    });
  });

  describe('AggHooksTopPoolsSelector subset memoization', () => {
    it('matches legacy output and stays consistent on repeated calls', async () => {
      const legacyAgg = new AggHooksTopPoolsSelector(
        aggHooksPoolSelectionPerChainConfig,
        featureGatedTokensRepository
      );
      const memoAgg = new AggHooksTopPoolsSelector(
        aggHooksPoolSelectionPerChainConfig,
        featureGatedTokensRepository,
        true
      );
      const pools = stable(buildV4Universe());
      const [tokenIn, tokenOut] = PAIRS[0];

      const run = (selector: AggHooksTopPoolsSelector) =>
        selector.filterPools(
          pools,
          ChainId.MAINNET,
          tokenIn,
          tokenOut,
          Protocol.V4,
          undefined,
          EMPTY_NAMESPACE_CONTEXT,
          ctx,
          {shouldUseCache: true}
        );

      const legacyResult = await run(legacyAgg);
      const memoFirst = await run(memoAgg);
      const memoSecond = await run(memoAgg);

      expect(memoFirst).toEqual(legacyResult);
      expect(memoSecond).toEqual(memoFirst);
      // The agg universe is restricted to agg-hook pools only.
      expect(memoFirst.map(p => p.id)).toEqual(['0xagg']);
    });
  });
});
