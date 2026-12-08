import {describe, expect, it} from 'vitest';
import {ChainId} from '../../../lib/config';
import {
  AMSTERDAM_FIRST_TIME_HOLDER_GAS,
  AMSTERDAM_UPPER_SWAP_GAS_LIMIT,
  CHAIN_TO_GAS_LIMIT_MAP,
  simulationFailedGasUse,
} from './gasLimit';

const chainIds = Object.keys(CHAIN_TO_GAS_LIMIT_MAP).map(
  id => Number(id) as ChainId
);

describe('simulationFailedGasUse', () => {
  describe('osaka', () => {
    it.each(chainIds)(
      'chain %i returns the flat chain limit for any heuristic',
      chainId => {
        const chainLimit = CHAIN_TO_GAS_LIMIT_MAP[chainId].toBigInt();
        for (const heuristic of [0n, 150000n, 3_816_000n]) {
          expect(simulationFailedGasUse(chainId, 'osaka', heuristic)).toBe(
            chainLimit
          );
        }
      }
    );

    it('keeps 200000 on mainnet', () => {
      expect(simulationFailedGasUse(ChainId.MAINNET, 'osaka', 378000n)).toBe(
        200000n
      );
    });
  });

  describe('amsterdam', () => {
    it('uses the 390000 floor when the heuristic is small or missing', () => {
      expect(AMSTERDAM_UPPER_SWAP_GAS_LIMIT).toBe(390000n);
      expect(simulationFailedGasUse(ChainId.MAINNET, 'amsterdam', 0n)).toBe(
        390000n
      );
      expect(
        simulationFailedGasUse(ChainId.MAINNET, 'amsterdam', 182000n)
      ).toBe(390000n);
    });

    it('adds one first-time holder slot and 10 percent to a larger heuristic', () => {
      // 378000 is the Amsterdam V3 two hop heuristic for USDC->WETH->UNI.
      expect(
        simulationFailedGasUse(ChainId.MAINNET, 'amsterdam', 378000n)
      ).toBe(((378000n + AMSTERDAM_FIRST_TIME_HOLDER_GAS) * 11n) / 10n);
    });

    it('never goes below the chain limit', () => {
      expect(simulationFailedGasUse(ChainId.ZKSYNC, 'amsterdam', 0n)).toBe(
        6000000n
      );
      expect(simulationFailedGasUse(ChainId.LINEA, 'amsterdam', 0n)).toBe(
        500000n
      );
    });
  });
});
