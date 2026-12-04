import {DYNAMIC_FEE_FLAG} from '@uniswap/v4-sdk';
import {computeV4PoolId} from './v4PoolIdFast';

/** The pool fields a v4 pool id is derived from (subgraph or cached pool). */
export interface V4PoolIdFields {
  id: string;
  token0: {id: string};
  token1: {id: string};
  tickSpacing: string;
  hooks: string;
}

/**
 * True when the pool's `PoolKey.fee` is the dynamic-fee flag: the snapshot's
 * pool id is reproduced with `DYNAMIC_FEE_FLAG` as the fee. Pool ids do not
 * depend on token decimals, so only the addresses and tickSpacing matter.
 *
 * Returns `undefined` when an address or the tickSpacing is outside the
 * PoolKey domain; each caller decides how to fail.
 */
export function isPoolFeeDynamic(pool: V4PoolIdFields): boolean | undefined {
  const dynamicPoolId = computeV4PoolId(
    pool.token0.id.toLowerCase(),
    pool.token1.id.toLowerCase(),
    DYNAMIC_FEE_FLAG,
    Number(pool.tickSpacing),
    pool.hooks.toLowerCase()
  );
  return dynamicPoolId === undefined
    ? undefined
    : dynamicPoolId === pool.id.toLowerCase();
}
