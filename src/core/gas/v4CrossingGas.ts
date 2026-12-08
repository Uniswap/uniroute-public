import {ADDRESS_ZERO} from '@uniswap/v3-sdk';
import {ChainId} from '../../lib/config';
import {ZLCA_HOOKS_PER_CHAIN} from '../../lib/poolCaching/util/hooksAddressesAllowlist';
import {FAKE_TICK_SPACING} from '../../lib/poolUtils';
import {Pool} from '../../models/pool/Pool';
import {Protocol} from '../../models/pool/Protocol';
import {V4Pool} from '../../models/pool/V4Pool';
import {
  GasRegime,
  MIXED_QUOTER_ZERO_CROSSING_GAS,
  V4_CROSSING_GAS_PER_QUOTER_GAS,
  V4_CROSSING_TERM_CHAINS,
  V4_QUOTER_ZERO_CROSSING_GAS,
} from './gas-costs';

export type CrossingQuoter = 'v4' | 'mixed';

/**
 * Gas for the initialized ticks that the V4 hops of a route cross, for the
 * heuristic estimate.
 *
 * V4 quotes carry no tick list: the V4Quoter and the MixedQuoterV2 return
 * only the amount and a `gasEstimate`, and the pool cache holds no tick
 * bitmap. The quoter's `gasEstimate` is the gas of the swap inside the
 * PoolManager, without token transfers, so it rises with every tick that the
 * swap crosses (cold tick and bitmap reads, the two `feeGrowthOutside`
 * writes). This term is that rise: the quoter gas above the quoter gas of
 * the same route with no crossing, scaled to transaction gas by
 * `V4_CROSSING_GAS_PER_QUOTER_GAS`. It needs no extra RPC call.
 *
 * The zero-crossing references were measured on mainnet only, so the term
 * applies only on the chains in `V4_CROSSING_TERM_CHAINS` and is 0 on every
 * other chain.
 *
 * Returns 0 when the quote has no quoter gas (agg-hook direct quotes, cached
 * or SDK quotes), when the route has no V4 hop, or when a hooked V4 hop's
 * hook has no `quoterGasOverheadPerHop` in `ZLCA_HOOKS_PER_CHAIN`. For such a
 * hook the quoter gas also contains hook work that the term cannot separate
 * from crossings. The MixedQuoterV2 also includes V3 crossings in its
 * `gasEstimate` and returns no V3 tick list, so for a mixed route the term
 * covers the V3 crossings too.
 */
export function v4CrossingGas(
  path: Pool[],
  quoterGas: bigint | undefined,
  chainId: ChainId,
  regime: GasRegime,
  quoter: CrossingQuoter
): bigint {
  if (!V4_CROSSING_TERM_CHAINS.has(chainId)) return 0n;
  if (quoterGas === undefined || quoterGas <= 0n) return 0n;
  const reference = zeroCrossingQuoterGas(path, chainId, regime, quoter);
  if (reference === undefined || quoterGas <= reference) return 0n;
  const {numerator, denominator} = V4_CROSSING_GAS_PER_QUOTER_GAS(regime);
  return ((quoterGas - reference) * numerator) / denominator;
}

/**
 * The quoter gas of the route when no hop crosses an initialized tick.
 * Undefined when the term does not apply to the route.
 */
export function zeroCrossingQuoterGas(
  path: Pool[],
  chainId: ChainId,
  regime: GasRegime,
  quoter: CrossingQuoter
): bigint | undefined {
  const v4 = V4_QUOTER_ZERO_CROSSING_GAS(regime);
  const mixed = MIXED_QUOTER_ZERO_CROSSING_GAS(regime);
  let reference = 0n;
  let realV4Hops = 0;
  for (const pool of path) {
    if (pool instanceof V4Pool) {
      if (pool.tickSpacing === FAKE_TICK_SPACING) {
        // ETH/WETH wrap or unwrap step, a fixed charge in the MixedQuoterV2.
        // The V4Quoter cannot quote it, so a pure V4 route never has one.
        if (quoter === 'v4') return undefined;
        reference += mixed.wrapHop;
        continue;
      }
      const hookGas = hookQuoterGas(pool, chainId);
      if (hookGas === undefined) return undefined;
      if (quoter === 'v4') {
        reference += realV4Hops === 0 ? v4.firstHop : v4.extraHop;
      } else {
        // The MixedQuoterV2 unlocks the PoolManager once per V4 hop.
        reference += mixed.v4Hop;
      }
      reference += hookGas;
      realV4Hops++;
    } else if (pool.protocol === Protocol.V3) {
      if (quoter === 'v4') return undefined;
      reference += mixed.v3Hop;
    } else if (pool.protocol === Protocol.V2) {
      if (quoter === 'v4') return undefined;
      // The MixedQuoterV2 computes V2 hops from reserves and adds no gas.
      reference += mixed.v2Hop;
    } else {
      return undefined;
    }
  }
  return realV4Hops === 0 ? undefined : reference;
}

function hookQuoterGas(pool: V4Pool, chainId: ChainId): bigint | undefined {
  const hooks = pool.hooks.toLowerCase();
  if (hooks === ADDRESS_ZERO) return 0n;
  return ZLCA_HOOKS_PER_CHAIN[chainId]?.[hooks]?.quoterGasOverheadPerHop;
}
