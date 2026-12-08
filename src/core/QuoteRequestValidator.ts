import {
  QuoteRequest,
  QuoteResponse,
  StateOverride,
  QuoteResponseSchema,
} from '../../gen/uniroute/v1/api_pb';
import {ChainId, SUPPORTED_CHAINS} from '../lib/config';
import {create} from '@bufbuild/protobuf';
import {EnumUtils} from '../lib/EnumUtils';
import {Protocol} from '../models/pool/Protocol';
import {isAddress} from 'ethers/lib/utils';
import {isNativeAddress} from '../lib/helpers';
import {QuoteErrorReason, quoteErrorData} from '../lib/quoteErrorReason';
import {IChainRepository} from '../stores/chain/IChainRepository';
import {ITokenProvider} from '../stores/token/provider/TokenProvider';
import {Context} from '@uniswap/lib-uni/context';
import {
  EIP_170_MAX_CODE_BYTES,
  IChainFeatures,
  maxContractCodeBytes,
} from '@uniswap/lib-chain-features';

const MAX_STATE_OVERRIDES = 16;
// unirpc-go caps request bodies at 1 MiB, and 256 KiB is 512 KiB as hex.
const MAX_TOTAL_CODE_OVERRIDE_BYTES = 262_144;
const MAX_STATE_DIFF_ENTRIES = 32;
const HEX_32 = /^0x[0-9a-fA-F]{64}$/;
// Bigint amounts fit comfortably in 80 decimal digits (2^256 is 78 digits).
// Any longer is either a parser bug or a probe; bound first by length to
// keep the BigInt parser from chewing on pathological inputs, then by
// numeric uint256 max so the resolver can always encode into 32 bytes.
const MAX_AMOUNT_LEN = 80;
const MAX_UINT256 = (1n << 256n) - 1n;
// The gas estimators carry the gas price as a JS number. The cap keeps the
// tip far below Number.MAX_SAFE_INTEGER (~9e6 gwei). The base fee it is
// added to comes from eth_feeHistory and is not capped here.
export const MAX_PRIORITY_FEE_PER_GAS_WEI = 1_000n * 10n ** 9n;
// BigInt() alone also accepts hex, whitespace and the empty string.
const DECIMAL_DIGITS = /^[0-9]{1,30}$/;

function isValidPriorityFeePerGasWei(value: string): boolean {
  return (
    DECIMAL_DIGITS.test(value) && BigInt(value) <= MAX_PRIORITY_FEE_PER_GAS_WEI
  );
}

export interface IQuoteRequestValidator {
  /**
   * Validates the QuoteRequest.
   * Returns a QuoteResponse with an error if the request is invalid, otherwise returns undefined.
   * @param request - The QuoteRequest to validate.
   * @param ctx - The context to use for logging and metrics.
   * @returns A QuoteResponse with an error if the request is invalid, otherwise returns undefined.
   */
  validateInputs(
    request: QuoteRequest,
    ctx: Context
  ): Promise<QuoteResponse | undefined>;
}

export class QuoteRequestValidator {
  constructor(
    private readonly chainRepository: IChainRepository,
    private readonly tokenProvider: ITokenProvider,
    private readonly chainFeatures: IChainFeatures,
    // Chains where state-override-bearing requests will reach a backend
    // that supports overrides (eth_simulateV1 or its unirpc_simulateV0
    // polyfill). Reject overrides on other chains rather than routing
    // them into a path that would throw at sim time.
    // Configured by dependencies.ts → `stateOverridesSupportedChains`.
    private readonly stateOverridesSupportedChains: ChainId[] = []
  ) {}
  // Validates the QuoteRequest.
  // Returns a QuoteResponse with an error if the request is invalid, otherwise returns undefined.
  public async validateInputs(
    request: QuoteRequest,
    ctx: Context
  ): Promise<QuoteResponse | undefined> {
    // Check if chainId is supported
    if (!SUPPORTED_CHAINS.some(chainId => chainId === request.tokenInChainId)) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: `Unsupported chainId: ${request.tokenInChainId}`,
          data: quoteErrorData(QuoteErrorReason.CHAIN_UNSUPPORTED),
        },
      });
    }

    // Deliberately no upper bound: minimumAmountOut is amountOut/(1+slippage),
    // which only asymptotes toward zero, so a large tolerance lowers the
    // user's floor rather than removing it. Callers own that tradeoff — FOT
    // and thin-liquidity tokens routinely need more than the client's "very
    // high slippage" warning threshold.
    // Values that break rather than degrade are still rejected: `Percent`
    // cannot build a BigInt from a non-finite value, and the SDK asserts
    // slippage >= 0 when computing minimumAmountOut. Both would otherwise
    // surface as a 500 well downstream of this handler.
    // The finite check is applied to the *scaled* value because that is what
    // `parseSlippageTolerance` builds the Percent from. Testing the raw input
    // would let anything above ~1.8e306 through, which is finite on its own
    // but overflows to Infinity once multiplied by 100. Scaling first covers
    // NaN, +/-Infinity, and that overflow in a single test.
    if (
      request.slippageTolerance !== undefined &&
      (!Number.isFinite(request.slippageTolerance * 100) ||
        request.slippageTolerance < 0)
    ) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message:
            'Slippage tolerance must be a non-negative number within the supported range',
        },
      });
    }

    // Only mixed protocol is not allowed
    const protocols = request.protocols
      .split(',')
      .map(p => EnumUtils.stringToEnum(Protocol, p));
    if (protocols.length === 1 && protocols[0] === Protocol.MIXED) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'Mixed protocol cannot be specified explicitly',
          data: quoteErrorData(QuoteErrorReason.MIXED_PROTOCOL_EXPLICIT),
        },
      });
    }

    // Input amount must be greater than zero
    if (BigInt(request.amount) <= 0) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'Amount must be greater than zero',
          data: quoteErrorData(QuoteErrorReason.AMOUNT_NOT_POSITIVE),
        },
      });
    }

    // Token in and out must not be the same
    if (
      request.tokenInAddress.toLowerCase() ===
      request.tokenOutAddress.toLowerCase()
    ) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'Token in and out must not be the same',
          data: quoteErrorData(QuoteErrorReason.TOKEN_IN_OUT_SAME),
        },
      });
    }

    // recipient must not be an invalid address
    if (request.recipient && !isAddress(request.recipient)) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'Recipient must be a valid address',
          data: quoteErrorData(QuoteErrorReason.RECIPIENT_INVALID),
        },
      });
    }

    // check if tokenInChainId and tokenOutChainId are the same
    if (request.tokenInChainId !== request.tokenOutChainId) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'TokenInChainId and TokenOutChainId must be the same',
          data: quoteErrorData(QuoteErrorReason.CHAIN_MISMATCH),
        },
      });
    }

    if (
      request.priorityFeePerGasWei !== undefined &&
      !isValidPriorityFeePerGasWei(request.priorityFeePerGasWei)
    ) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: `priorityFeePerGasWei must be a decimal wei amount from 0 to ${MAX_PRIORITY_FEE_PER_GAS_WEI}`,
          data: quoteErrorData(QuoteErrorReason.PRIORITY_FEE_INVALID),
        },
      });
    }

    const stateOverrideError = this.validateStateOverrides(
      request.stateOverrides,
      request.tokenInChainId,
      request.tokenInAddress,
      ctx
    );
    if (stateOverrideError) {
      await ctx.metrics.count('StateOverride.ValidationFailed', 1, {
        tags: [
          `chain:${request.tokenInChainId}`,
          `reason:${stateOverrideError.reason}`,
        ],
      });
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: stateOverrideError.message,
          data: quoteErrorData(stateOverrideError.reason),
        },
      });
    }

    // tokens must not be the same after getting wrapped
    const chain = await this.chainRepository.getChain(request.tokenInChainId);
    const tokenInWrappedAddress = (
      await this.tokenProvider.searchForToken(
        chain,
        request.tokenInAddress,
        ctx
      )
    ).wrappedAddress;
    const tokenOutWrappedAddress = (
      await this.tokenProvider.searchForToken(
        chain,
        request.tokenOutAddress,
        ctx
      )
    ).wrappedAddress;
    if (
      tokenInWrappedAddress.address.toLowerCase() ===
      tokenOutWrappedAddress.address.toLowerCase()
    ) {
      return create(QuoteResponseSchema, {
        error: {
          code: 400,
          message: 'Token in and out must not be the same',
          data: quoteErrorData(QuoteErrorReason.TOKEN_IN_OUT_SAME),
        },
      });
    }

    return undefined;
  }

  private validateStateOverrides(
    overrides: StateOverride[],
    chainId: number,
    tokenInAddress: string,
    ctx: Context
  ): {message: string; reason: string} | undefined {
    if (overrides.length === 0) return undefined;
    if (!this.stateOverridesSupportedChains.includes(chainId)) {
      return {
        message: `stateOverrides are not supported on chainId ${chainId}`,
        reason: 'chain_unsupported',
      };
    }
    if (overrides.length > MAX_STATE_OVERRIDES) {
      return {
        message: `stateOverrides exceeds max of ${MAX_STATE_OVERRIDES}`,
        reason: 'too_many',
      };
    }
    // Reject ALL TokenBalanceOverride entries on mainnet ETH input. The
    // simulator unconditionally substitutes `from` with
    // BEACON_CHAIN_DEPOSIT_ADDRESS for that case (backwards-compat
    // requirement per the rollout plan), so any balance override —
    // native OR ERC-20 — credits the swapper account that the simulator
    // never reads. Letting these through would silently produce a
    // simulation against a different account state than the client
    // intended. Surface the mismatch at the API boundary.
    //
    // RawStateOverride is still allowed: many raw writes (hook
    // permissions, adapter allowlists, contract code) are independent
    // of the sender. Clients using sender-dependent raw writes on
    // mainnet ETH input get unexpected results — accepted tradeoff
    // until BEACON substitution moves to the TAPI side.
    //
    // The API accepts native input as either the zero address OR the
    // chain's native-currency symbol (e.g. `"ETH"`), so the precheck
    // must catch both forms.
    const isMainnetEthInput =
      chainId === ChainId.MAINNET &&
      (isNativeAddress(tokenInAddress) ||
        tokenInAddress.toUpperCase() === 'ETH');
    if (
      isMainnetEthInput &&
      overrides.some(o => o.kind.case === 'tokenBalance')
    ) {
      return {
        message:
          'TokenBalanceOverride is not supported on mainnet ETH input; simulation uses BEACON_CHAIN_DEPOSIT_ADDRESS as sender so the override would credit an account the simulator never reads',
        reason: 'token_balance_override_unsupported_for_mainnet_eth_input',
      };
    }
    // Reject multiple TokenBalanceOverride entries that target the same
    // logical (token, account) pair, even with different
    // balanceMappingSlot values. Each entry produces a separate storage
    // write at the resolver level, but only the slot matching the token's
    // real balance layout is meaningful — the others are dead storage
    // writes. Picking which one is "authoritative" for the pre-sim guard
    // would be order-dependent and nondeterministic from the API
    // consumer's perspective. Forcing the client to pick one collapses
    // the ambiguity at the boundary.
    const seenBalanceTargets = new Set<string>();
    for (const override of overrides) {
      if (override.kind.case !== 'tokenBalance') continue;
      const {tokenAddress, accountAddress} = override.kind.value;
      if (!isAddress(tokenAddress) || !isAddress(accountAddress)) continue;
      const key = `${tokenAddress.toLowerCase()}:${accountAddress.toLowerCase()}`;
      if (seenBalanceTargets.has(key)) {
        return {
          message:
            'Multiple TokenBalanceOverride entries for the same (tokenAddress, accountAddress) are not allowed',
          reason: 'duplicate_balance_target',
        };
      }
      seenBalanceTargets.add(key);
    }
    let totalCodeOverrideBytes = 0;
    for (const override of overrides) {
      const kind = override.kind;
      if (kind.case === 'tokenBalance') {
        const {tokenAddress, accountAddress, amount, balanceMappingSlot} =
          kind.value;
        if (!isAddress(tokenAddress)) {
          return {
            message:
              'TokenBalanceOverride.tokenAddress must be a valid address',
            reason: 'invalid_address',
          };
        }
        if (!isAddress(accountAddress)) {
          return {
            message:
              'TokenBalanceOverride.accountAddress must be a valid address',
            reason: 'invalid_address',
          };
        }
        if (amount.length > MAX_AMOUNT_LEN) {
          return {
            message: `TokenBalanceOverride.amount must be at most ${MAX_AMOUNT_LEN} digits`,
            reason: 'amount_too_long',
          };
        }
        let parsed: bigint;
        try {
          parsed = BigInt(amount);
        } catch {
          return {
            message: 'TokenBalanceOverride.amount must be a decimal bigint',
            reason: 'invalid_amount',
          };
        }
        if (parsed < 0n) {
          return {
            message: 'TokenBalanceOverride.amount must be non-negative',
            reason: 'invalid_amount',
          };
        }
        if (parsed > MAX_UINT256) {
          return {
            message:
              'TokenBalanceOverride.amount must fit in uint256 (max 2^256-1)',
            reason: 'amount_exceeds_uint256',
          };
        }
        // balanceMappingSlot is ignored for the native sentinel; required
        // for ERC-20 overrides. We validate shape eagerly here so a
        // malformed slot becomes a 400 instead of a sim-time resolver
        // failure.
        const isNative =
          tokenAddress === '0x0000000000000000000000000000000000000000';
        if (!isNative) {
          if (balanceMappingSlot === '') {
            return {
              message:
                'TokenBalanceOverride.balanceMappingSlot is required for ERC-20 overrides',
              reason: 'missing_slot',
            };
          }
          if (balanceMappingSlot.length > MAX_AMOUNT_LEN) {
            return {
              message: `TokenBalanceOverride.balanceMappingSlot must be at most ${MAX_AMOUNT_LEN} digits`,
              reason: 'slot_too_long',
            };
          }
          let parsedSlot: bigint;
          try {
            parsedSlot = BigInt(balanceMappingSlot);
          } catch {
            return {
              message:
                'TokenBalanceOverride.balanceMappingSlot must be a decimal bigint',
              reason: 'invalid_slot',
            };
          }
          if (parsedSlot < 0n) {
            return {
              message:
                'TokenBalanceOverride.balanceMappingSlot must be non-negative',
              reason: 'invalid_slot',
            };
          }
          if (parsedSlot > MAX_UINT256) {
            return {
              message:
                'TokenBalanceOverride.balanceMappingSlot must fit in uint256 (max 2^256-1)',
              reason: 'slot_exceeds_uint256',
            };
          }
        }
      } else if (kind.case === 'rawState') {
        const {contractAddress, stateDiff, codeOverride} = kind.value;
        if (!isAddress(contractAddress)) {
          return {
            message: 'RawStateOverride.contractAddress must be a valid address',
            reason: 'invalid_address',
          };
        }
        const entries = Object.entries(stateDiff);
        // Reject no-op entries: a RawStateOverride with neither
        // stateDiff entries nor a codeOverride applies no state but
        // would still flip override-path gating (e.g. skips the
        // eth_estimateGas fast path) and incur extra latency for no
        // semantic effect. Force the client to omit empty entries.
        if (entries.length === 0 && codeOverride === undefined) {
          return {
            message:
              'RawStateOverride must contain at least one stateDiff entry or a codeOverride',
            reason: 'empty_raw_state',
          };
        }
        if (entries.length > MAX_STATE_DIFF_ENTRIES) {
          return {
            message: `RawStateOverride.stateDiff exceeds max of ${MAX_STATE_DIFF_ENTRIES} entries`,
            reason: 'too_many_slots',
          };
        }
        for (const [slot, value] of entries) {
          if (!HEX_32.test(slot)) {
            return {
              message: 'RawStateOverride.stateDiff slot must be 32-byte hex',
              reason: 'invalid_slot',
            };
          }
          if (!HEX_32.test(value)) {
            return {
              message: 'RawStateOverride.stateDiff value must be 32-byte hex',
              reason: 'invalid_value',
            };
          }
        }
        if (codeOverride !== undefined) {
          // Sim backends would otherwise carry oversized blobs on every retry.
          const maxCodeBytes = this.maxCodeOverrideBytes(chainId, ctx);
          // `0x` prefix plus 2 hex chars per byte.
          if (codeOverride.length > 2 + maxCodeBytes * 2) {
            return {
              message: `RawStateOverride.codeOverride exceeds max byte size (${maxCodeBytes} bytes on chainId ${chainId})`,
              reason: 'code_too_large',
            };
          }
          if (!/^0x([0-9a-fA-F]{2})*$/.test(codeOverride)) {
            return {
              message: 'RawStateOverride.codeOverride must be hex bytecode',
              reason: 'invalid_code',
            };
          }
          totalCodeOverrideBytes += (codeOverride.length - 2) / 2;
          if (totalCodeOverrideBytes > MAX_TOTAL_CODE_OVERRIDE_BYTES) {
            return {
              message: `RawStateOverride.codeOverride total exceeds max byte size (${MAX_TOTAL_CODE_OVERRIDE_BYTES} bytes)`,
              reason: 'code_total_too_large',
            };
          }
        }
      } else {
        return {
          message: 'StateOverride.kind must be set',
          reason: 'missing_kind',
        };
      }
    }
    return undefined;
  }

  private maxCodeOverrideBytes(chainId: number, ctx: Context): number {
    try {
      return maxContractCodeBytes(this.chainFeatures, chainId);
    } catch (err) {
      // Keeps a 400 instead of a 500 for an unknown chain.
      ctx.logger.warn('Chain features lookup failed for codeOverride cap', {
        chainId,
        errorName: err instanceof Error ? err.name : 'unknown',
      });
      return EIP_170_MAX_CODE_BYTES;
    }
  }
}
