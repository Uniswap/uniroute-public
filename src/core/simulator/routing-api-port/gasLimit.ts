import {BigNumber} from '@ethersproject/bignumber';
import {ChainId} from '../../../lib/config';
import type {GasRegime} from '../../gas/gas-costs';

export const ZKSYNC_UPPER_SWAP_GAS_LIMIT = BigNumber.from(6000000);
// CELO high gas limit from SOR https://github.com/Uniswap/smart-order-router/blob/main/src/routers/alpha-router/alpha-router.ts#L670
export const CELO_UPPER_SWAP_GAS_LIMIT = BigNumber.from(5000000);
// https://github.com/Uniswap/routing-api/blob/fe410751985995cb2904837e24f22da7dca1f518/lib/util/onChainQuoteProviderConfigs.ts#L340 divide by 10
export const WORLDCHAIN_UPPER_SWAP_GAS_LIMIT = BigNumber.from(300000);
// https://github.com/Uniswap/routing-api/blob/fe410751985995cb2904837e24f22da7dca1f518/lib/util/onChainQuoteProviderConfigs.ts#L344 divide by 10
export const UNICHAIN_SEPOLIA_UPPER_SWAP_GAS_LIMIT = BigNumber.from(300000);
export const UNICHAIN_UPPER_SWAP_GAS_LIMIT = BigNumber.from(300000);
// https://github.com/Uniswap/smart-order-router/blob/c77d04d334cc1c6694bd74d88287cc5b6e3a7425/src/util/onchainQuoteProviderConfigs.ts#L83 divide by 10
export const BNB_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
// https://github.com/Uniswap/smart-order-router/blob/c77d04d334cc1c6694bd74d88287cc5b6e3a7425/src/util/onchainQuoteProviderConfigs.ts#L83 divide by 10
export const ZORA_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const MONAD_UPPER_SWAP_GAS_LIMIT = BigNumber.from(500000);
export const MAINNET_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const OPTIMISM_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const ARBITRUM_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const POLYGON_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const BASE_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const BASE_SEPOLIA_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const SONIUM_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const XLAYER_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const ARBITRUM_GOERLI_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const ARBITRUM_SEPOLIA_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const POLYGON_MUMBAI_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const TEMPO_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const LINEA_UPPER_SWAP_GAS_LIMIT = BigNumber.from(500000);
export const ARC_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
export const MEGAETH_UPPER_SWAP_GAS_LIMIT = BigNumber.from(500000);
export const ROBINHOOD_UPPER_SWAP_GAS_LIMIT = BigNumber.from(500000);
// Ink is an OP-stack L2; use the same 200k limit as Optimism/Base.
export const INK_UPPER_SWAP_GAS_LIMIT = BigNumber.from(200000);
// Elysium is an Arbitrum Orbit chain; use the same 500k limit as Robinhood.
export const ELYSIUM_UPPER_SWAP_GAS_LIMIT = BigNumber.from(500000);

export const CHAIN_TO_GAS_LIMIT_MAP: {[chainId in ChainId]: BigNumber} = {
  [ChainId.MAINNET]: MAINNET_UPPER_SWAP_GAS_LIMIT,
  [ChainId.SEPOLIA]: BigNumber.from(200000),
  [ChainId.OPTIMISM]: OPTIMISM_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ARBITRUM]: ARBITRUM_UPPER_SWAP_GAS_LIMIT,
  [ChainId.POLYGON]: POLYGON_UPPER_SWAP_GAS_LIMIT,
  [ChainId.CELO]: CELO_UPPER_SWAP_GAS_LIMIT,
  [ChainId.BNB]: BNB_UPPER_SWAP_GAS_LIMIT,
  [ChainId.AVAX]: BigNumber.from(200000),
  [ChainId.BASE_SEPOLIA]: BASE_SEPOLIA_UPPER_SWAP_GAS_LIMIT,
  [ChainId.BASE]: BASE_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ZORA]: ZORA_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ZKSYNC]: ZKSYNC_UPPER_SWAP_GAS_LIMIT,
  [ChainId.WORLDCHAIN]: WORLDCHAIN_UPPER_SWAP_GAS_LIMIT,
  [ChainId.UNICHAIN_SEPOLIA]: UNICHAIN_SEPOLIA_UPPER_SWAP_GAS_LIMIT,
  [ChainId.UNICHAIN]: UNICHAIN_UPPER_SWAP_GAS_LIMIT,
  [ChainId.SONEIUM]: SONIUM_UPPER_SWAP_GAS_LIMIT,
  [ChainId.XLAYER]: XLAYER_UPPER_SWAP_GAS_LIMIT,
  [ChainId.MONAD_TESTNET]: MONAD_UPPER_SWAP_GAS_LIMIT,
  [ChainId.MONAD]: MONAD_UPPER_SWAP_GAS_LIMIT,
  [ChainId.TEMPO]: TEMPO_UPPER_SWAP_GAS_LIMIT,
  [ChainId.LINEA]: LINEA_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ARC]: ARC_UPPER_SWAP_GAS_LIMIT,
  [ChainId.MEGAETH]: MEGAETH_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ROBINHOOD]: ROBINHOOD_UPPER_SWAP_GAS_LIMIT,
  [ChainId.INK]: INK_UPPER_SWAP_GAS_LIMIT,
  [ChainId.ELYSIUM]: ELYSIUM_UPPER_SWAP_GAS_LIMIT,
};

// Amsterdam floor for the fallback. Today 200,000 is 1.375x the Osaka V3 single
// hop receipt for a first-time output token holder (145,414). The same ratio on
// the Amsterdam receipt (280,034) is 385,152, rounded up. Receipts are from a
// Glamsterdam mainnet fork at block 26,007,350.
export const AMSTERDAM_UPPER_SWAP_GAS_LIMIT = 390000n;
// EIP-8037 new storage slot. A first-time output token holder pays it once per
// swap: 280,034 - 182,114 measured on the V3 single hop.
export const AMSTERDAM_FIRST_TIME_HOLDER_GAS = 97920n;
// Covers the V2/V3 heuristic fit error and the gap between receipt gas and
// the gas limit a transaction needs.
const AMSTERDAM_HEURISTIC_HEADROOM_PERCENT = 110n;

// Gas use reported when the simulation fails. Osaka keeps the flat per-chain
// value. Under Amsterdam the flat value is below most multi-hop and split
// receipts, so the fork-aware route heuristic also sets a lower bound.
export function simulationFailedGasUse(
  chainId: ChainId,
  regime: GasRegime,
  heuristicGasUse: bigint
): bigint {
  const chainLimit = CHAIN_TO_GAS_LIMIT_MAP[chainId].toBigInt();
  switch (regime) {
    case 'osaka':
      return chainLimit;
    case 'amsterdam':
      return [
        chainLimit,
        AMSTERDAM_UPPER_SWAP_GAS_LIMIT,
        ((heuristicGasUse + AMSTERDAM_FIRST_TIME_HOLDER_GAS) *
          AMSTERDAM_HEURISTIC_HEADROOM_PERCENT) /
          100n,
      ].reduce((max, value) => (value > max ? value : max));
  }
}
