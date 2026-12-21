import {utils} from 'ethers';
import {AmountLimitRevert, SimulationStatus} from '../ISimulator';
import {VIRTUAL_BASE} from '../../../lib/tokenUtils';

// Universal Router slippage-check custom errors across V2/V3/V4, matched on
// their 4-byte selector so arg-bearing variants classify too. Mirrors
// guidestar-router's slippage revert set
// (packages/services/guidestar-router/src/bin/rpc.rs `is_slippage_revert`).
const SLIPPAGE_ERROR_SELECTORS = new Set([
  '0x849eaf98', // V2TooLittleReceived()
  '0x8ab0bc16', // V2TooMuchRequested()
  '0x65d564a5', // V2TooLittleReceivedPerHop(uint256,uint256,uint256)
  '0x39d35496', // V3TooLittleReceived()
  '0x739dbe52', // V3TooMuchRequested()
  '0x8b063d73', // V4TooLittleReceived(uint256,uint256)
  '0x12bacdd3', // V4TooMuchRequested(uint256,uint256)
  '0x4713c18b', // V4TooLittleReceivedPerHopSingle(uint256,uint256)
  '0xefc8d8eb', // V4TooMuchRequestedPerHopSingle(uint256,uint256)
]);

const INSUFFICIENT_TOKEN_SELECTOR = '0x675cae38'; // InsufficientToken()
const INSUFFICIENT_ETH_SELECTOR = '0x6a12f104'; // InsufficientETH()

// The minimums SWEEP and UNWRAP_WETH enforce on the router's balance. The
// calldata carries the output floor there instead of on the swap whenever the
// router custodies the output (a portion fee, a native output).
const ROUTER_BALANCE_FLOOR_SELECTORS = new Set([
  INSUFFICIENT_TOKEN_SELECTOR,
  INSUFFICIENT_ETH_SELECTOR,
]);

const ERROR_STRING_SELECTOR = '0x08c379a0';

function decodeErrorString(revertData: string): string | undefined {
  try {
    const [message] = utils.defaultAbiCoder.decode(
      ['string'],
      `0x${revertData.slice(10)}`
    );
    return typeof message === 'string' ? message : undefined;
  } catch {
    return undefined;
  }
}

export function breakDownSimulationError(
  tokenInAddress: string,
  tokenOutAddress: string,
  data?: string
): SimulationStatus {
  if (!data) {
    return SimulationStatus.FAILED;
  }

  const revertData = data.toLowerCase();

  const selector = revertData.slice(0, 10);

  if (selector === ERROR_STRING_SELECTOR) {
    const message = decodeErrorString(revertData);
    if (!message) {
      return SimulationStatus.FAILED;
    }
    if (message.includes('TRANSFER_FROM_FAILED') || message === 'STF') {
      return SimulationStatus.TRANSFER_FROM_FAILED;
    }
    if (
      message === 'UniswapV2: INSUFFICIENT_OUTPUT_AMOUNT' ||
      message === 'IIA'
    ) {
      return SimulationStatus.SLIPPAGE_TOO_LOW;
    }
    return SimulationStatus.FAILED;
  }

  if (SLIPPAGE_ERROR_SELECTORS.has(selector)) {
    return SimulationStatus.SLIPPAGE_TOO_LOW;
  }

  if (selector === INSUFFICIENT_TOKEN_SELECTOR) {
    if (
      tokenInAddress.toLowerCase() === VIRTUAL_BASE.address.toLowerCase() ||
      tokenOutAddress.toLowerCase() === VIRTUAL_BASE.address.toLowerCase()
    ) {
      // if this is from virtual, we'd guess it's due to slippage too low, although it might be due to something else
      return SimulationStatus.SLIPPAGE_TOO_LOW;
    }

    // Otherwise we don't wanna guess, just return generic failed.
    return SimulationStatus.FAILED;
  }

  // we don't know why onchain execution reverted, just return generic failed.
  return SimulationStatus.FAILED;
}

// The amount-limit reverts a swap can end on, by selector, with their
// uint256 arguments' ABI names in order (none for the argument-less ones).
const AMOUNT_LIMIT_ERRORS: ReadonlyMap<
  string,
  {errorName: string; argNames: readonly string[]}
> = new Map([
  ['0x849eaf98', {errorName: 'V2TooLittleReceived', argNames: []}],
  ['0x8ab0bc16', {errorName: 'V2TooMuchRequested', argNames: []}],
  [
    '0x65d564a5',
    {
      errorName: 'V2TooLittleReceivedPerHop',
      argNames: ['hopIndex', 'minPrice', 'price'],
    },
  ],
  ['0x39d35496', {errorName: 'V3TooLittleReceived', argNames: []}],
  ['0x739dbe52', {errorName: 'V3TooMuchRequested', argNames: []}],
  [
    '0x8b063d73',
    {
      errorName: 'V4TooLittleReceived',
      argNames: ['minAmountOutReceived', 'amountReceived'],
    },
  ],
  [
    '0x12bacdd3',
    {
      errorName: 'V4TooMuchRequested',
      argNames: ['maxAmountInRequested', 'amountRequested'],
    },
  ],
  [
    '0x4713c18b',
    {
      errorName: 'V4TooLittleReceivedPerHopSingle',
      argNames: ['minPrice', 'price'],
    },
  ],
  [
    '0xefc8d8eb',
    {
      errorName: 'V4TooMuchRequestedPerHopSingle',
      argNames: ['minPrice', 'price'],
    },
  ],
  [INSUFFICIENT_TOKEN_SELECTOR, {errorName: 'InsufficientToken', argNames: []}],
  [INSUFFICIENT_ETH_SELECTOR, {errorName: 'InsufficientETH', argNames: []}],
]);

/**
 * The amount-limit error a swap reverted on and its decoded arguments, for
 * the under-delivery reject log. Undefined for any other revert, and for a
 * known selector whose arguments do not decode.
 */
export function decodeAmountLimitRevert(
  data?: string
): AmountLimitRevert | undefined {
  if (data === undefined) return undefined;
  const revertData = data.toLowerCase();
  const known = AMOUNT_LIMIT_ERRORS.get(revertData.slice(0, 10));
  if (known === undefined) return undefined;
  if (known.argNames.length === 0) {
    return {errorName: known.errorName, args: {}};
  }
  try {
    const values = utils.defaultAbiCoder.decode(
      known.argNames.map(() => 'uint256'),
      `0x${revertData.slice(10)}`
    );
    const args: Record<string, string> = {};
    known.argNames.forEach((argName, index) => {
      args[argName] = values[index].toString();
    });
    return {errorName: known.errorName, args};
  } catch {
    return undefined;
  }
}

/** True when the revert is a SWEEP or UNWRAP_WETH minimum on the router's balance */
export function isRouterBalanceFloorRevert(data?: string): boolean {
  return (
    data !== undefined &&
    ROUTER_BALANCE_FLOOR_SELECTORS.has(data.slice(0, 10).toLowerCase())
  );
}

const MAX_REVERT_DATA_SEARCH_DEPTH = 5;
const REVERT_DATA_REGEX = /^0x[0-9a-f]{8,}$/i;
const HTTP_SERVER_ERROR_MIN_STATUS = 500;
// unirpc-go answers a request that every upstream provider failed with HTTP
// 200 and this JSON-RPC error (unirpc-go src/api/handler.go, ForwardError).
// Nodes reuse -32000 for errors they did evaluate (execution reverted, header
// not found), so the message has to match exactly as well.
const UNIRPC_UPSTREAM_FAILURE_CODE = -32000;
const UNIRPC_UPSTREAM_FAILURE_MESSAGE = 'upstream request failed';
// EIP-1474 "Limit exceeded": the provider refused the request (rate or quota
// limit) without evaluating it. Some vendors send it with HTTP 200, which
// unirpc-go forwards as a final answer. The execution-API spec also uses
// -32005 for a fee cap below the base fee, which a node did evaluate, so
// messages about fees or gas are excluded.
const JSON_RPC_LIMIT_EXCEEDED_CODE = -32005;
const EVALUATED_LIMIT_EXCEEDED_MESSAGE = /fee|gas/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Extracts revert bytes across ethers v5's bounded error-wrapper shapes. */
export function extractRevertData(
  value: unknown,
  depth = 0
): string | undefined {
  if (
    value === null ||
    value === undefined ||
    depth > MAX_REVERT_DATA_SEARCH_DEPTH
  ) {
    return undefined;
  }
  if (typeof value === 'string') {
    try {
      return extractRevertData(JSON.parse(value), depth + 1);
    } catch {
      return undefined;
    }
  }
  if (!isRecord(value)) {
    return undefined;
  }
  const data = value.data;
  if (typeof data === 'string' && REVERT_DATA_REGEX.test(data)) {
    return data;
  }
  return (
    extractRevertData(data, depth + 1) ??
    extractRevertData(value.error, depth + 1) ??
    extractRevertData(value.body, depth + 1)
  );
}

// JSON-RPC error codes are numbers. A nested error with a string code is an
// ethers error of its own (an unparseable body, a malformed result), not a
// node's answer.
export function findJsonRpcError(
  value: unknown
): Record<string, unknown> | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const nestedError = value.error;
  if (isRecord(nestedError) && typeof nestedError.code === 'number') {
    return nestedError;
  }
  if (typeof value.body !== 'string') {
    return undefined;
  }
  try {
    const body: unknown = JSON.parse(value.body);
    return isRecord(body) && isRecord(body.error) ? body.error : undefined;
  } catch {
    return undefined;
  }
}

function hasEthersErrorCode(value: unknown, code: string): boolean {
  return isRecord(value) && value.code === code;
}

function isProviderLimitRefusal(jsonRpcError: Record<string, unknown>) {
  return (
    jsonRpcError.code === JSON_RPC_LIMIT_EXCEEDED_CODE &&
    !(
      typeof jsonRpcError.message === 'string' &&
      EVALUATED_LIMIT_EXCEEDED_MESSAGE.test(jsonRpcError.message)
    )
  );
}

function isUnevaluatedJsonRpcError(jsonRpcError: Record<string, unknown>) {
  return (
    isProviderLimitRefusal(jsonRpcError) ||
    (jsonRpcError.code === UNIRPC_UPSTREAM_FAILURE_CODE &&
      jsonRpcError.message === UNIRPC_UPSTREAM_FAILURE_MESSAGE)
  );
}

const HTTP_TOO_MANY_REQUESTS = 429;

// ethers wraps both HTTP-level failures and JSON-RPC error responses as
// SERVER_ERROR. A 5xx or 429 status, a missing or unparseable JSON-RPC error
// object, unirpc-go's all-providers-failed error, or a limit-exceeded refusal
// means the backend never evaluated the transaction; any other JSON-RPC error
// means it did. A 429 is checked by status because vendors put their own
// JSON-RPC error in its body (Alchemy's code 429), which says nothing about
// the transaction.
function isTransportServerError(value: unknown): boolean {
  if (!hasEthersErrorCode(value, utils.Logger.errors.SERVER_ERROR)) {
    return false;
  }
  if (
    isRecord(value) &&
    typeof value.status === 'number' &&
    (value.status >= HTTP_SERVER_ERROR_MIN_STATUS ||
      value.status === HTTP_TOO_MANY_REQUESTS)
  ) {
    return true;
  }
  const jsonRpcError = findJsonRpcError(value);
  return jsonRpcError === undefined || isUnevaluatedJsonRpcError(jsonRpcError);
}

function unwrapCallException(error: unknown): unknown {
  return hasEthersErrorCode(error, utils.Logger.errors.CALL_EXCEPTION) &&
    isRecord(error)
    ? error.error
    : error;
}

/**
 * True when the RPC call behind a simulation step never reached a node that
 * evaluated it: ethers TIMEOUT / NETWORK_ERROR, or a transport-level
 * SERVER_ERROR. Contract reads (balanceOf, allowance) surface the same
 * failures wrapped in a CALL_EXCEPTION, which is unwrapped one level.
 */
export function isSimulationBackendUnavailable(error: unknown): boolean {
  const transportError = unwrapCallException(error);
  return (
    hasEthersErrorCode(transportError, utils.Logger.errors.TIMEOUT) ||
    hasEthersErrorCode(transportError, utils.Logger.errors.NETWORK_ERROR) ||
    isTransportServerError(transportError)
  );
}

/**
 * True when the RPC backend refused the call for rate or quota rather than
 * failing it: an HTTP 429 (unirpc-go passes a provider's 429 on when every
 * provider answered unhealthily) or a JSON-RPC limit-exceeded answer. Sending
 * the same calls again only adds to the load that caused the refusal.
 */
export function isUpstreamRateLimitRefusal(error: unknown): boolean {
  const transportError = unwrapCallException(error);
  if (!hasEthersErrorCode(transportError, utils.Logger.errors.SERVER_ERROR)) {
    return false;
  }
  if (
    isRecord(transportError) &&
    transportError.status === HTTP_TOO_MANY_REQUESTS
  ) {
    return true;
  }
  const jsonRpcError = findJsonRpcError(transportError);
  return jsonRpcError !== undefined && isProviderLimitRefusal(jsonRpcError);
}

type SimulationExceptionLogFields = {
  errorName: string;
  errorCode?: string;
  upstreamStatus?: number;
};

// Outage errors carry the request body and URL, so only these fields are
// logged, taken from the transport error inside a contract read's
// CALL_EXCEPTION. The HTTP status is named upstreamStatus because Datadog
// remaps a numeric `status` attribute to the log's severity.
export function simulationExceptionLogFields(
  thrownError: unknown
): SimulationExceptionLogFields {
  const error = unwrapCallException(thrownError);
  if (!isRecord(error)) {
    return {errorName: 'UnknownError'};
  }
  const fields: SimulationExceptionLogFields = {
    errorName: typeof error.name === 'string' ? error.name : 'UnknownError',
  };
  if (typeof error.code === 'string' || typeof error.code === 'number') {
    fields.errorCode = String(error.code);
  }
  if (typeof error.status === 'number') {
    fields.upstreamStatus = error.status;
  }
  return fields;
}

/**
 * Status plus log fields for an exception thrown by a simulation call. Outage
 * errors log only the redacted fields; anything else logs the raw error,
 * which carries the revert details needed to debug the route.
 */
export function describeSimulationException(
  error: unknown,
  tokenInAddress: string,
  tokenOutAddress: string
): {status: SimulationStatus; logFields: Record<string, unknown>} {
  const status = classifySimulationException(
    error,
    tokenInAddress,
    tokenOutAddress
  );
  return {
    status,
    logFields:
      status === SimulationStatus.SYSTEM_DOWN
        ? simulationExceptionLogFields(error)
        : {e: error},
  };
}

export function classifySimulationException(
  error: unknown,
  tokenInAddress: string,
  tokenOutAddress: string
): SimulationStatus {
  const revertData = extractRevertData(error);
  if (revertData) {
    return breakDownSimulationError(
      tokenInAddress,
      tokenOutAddress,
      revertData
    );
  }
  if (isSimulationBackendUnavailable(error)) {
    return SimulationStatus.SYSTEM_DOWN;
  }
  return SimulationStatus.FAILED;
}
