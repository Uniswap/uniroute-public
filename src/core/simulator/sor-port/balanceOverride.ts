import {JsonRpcProvider, StaticJsonRpcProvider} from '@ethersproject/providers';
import {_fetchData} from '@ethersproject/web';
import {constants} from 'ethers';
import {LRUCache} from 'lru-cache';
import {setTimeout as delay} from 'node:timers/promises';
import {
  constants as zlibConstants,
  zstdCompressSync,
  zstdDecompressSync,
} from 'node:zlib';
import {ChainId} from '../../../lib/config';
import {findJsonRpcError} from './simulationErrorBreakDown';

// unirpc-go request headers carried on an ethers provider. ethers freezes a
// provider's connection, so a header that varies per call or per request
// needs its own provider instance.
/**
 * unirpc-go's block-number floor: a decimal block the serving node must have
 * reached, so a pinned read is routed to a caught-up node (or waits briefly)
 * instead of answering `block not found` from a lagging one. Absent or
 * unparseable means no floor.
 */
export const MIN_BLOCK_NUMBER_HEADER = 'X-Min-Block-Number';

// Position of the block tag in each pinned method's params
const BLOCK_TAG_PARAM_INDEX: Readonly<Record<string, number>> = {
  eth_call: 1,
  eth_estimateGas: 1,
  eth_simulateV1: 1,
  unirpc_simulateV0: 1,
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_getTransactionCount: 1,
  eth_getStorageAt: 2,
};

type ProviderConnection = ConstructorParameters<
  typeof StaticJsonRpcProvider
>[0];

const HEX_QUANTITY = /^0x[0-9a-fA-F]+$/;
// One provider per recent block: concurrent requests pinned to the same block
// share it, and an evicted one is just rebuilt (construction makes no RPC).
const FLOOR_PROVIDER_CACHE_SIZE = 64;

/**
 * The decimal block a call is pinned to, or undefined for `latest` and the
 * other named tags, which need no floor.
 */
export function pinnedBlockOf(
  method: string,
  params: unknown
): string | undefined {
  const index = BLOCK_TAG_PARAM_INDEX[method];
  if (index === undefined || !Array.isArray(params)) {
    return undefined;
  }
  const blockTag: unknown = params[index];
  return typeof blockTag === 'string' && HEX_QUANTITY.test(blockTag)
    ? BigInt(blockTag).toString()
    : undefined;
}

/**
 * Bodies under this go out plain. unirpc-go compresses no response smaller
 * either (its MinCompressBytes): below it the frame and the encode cost
 * outweigh the bytes saved, and most single calls are a few hundred bytes.
 */
export const MIN_ZSTD_REQUEST_BYTES = 1024;

// Level 1: on eth_call bodies (multicall calldata, bytecode state overrides)
// it compresses about as well as the default level 3 for under half the CPU.
const ZSTD_OPTIONS = {params: {[zlibConstants.ZSTD_c_compressionLevel]: 1}};

const JSON_CONTENT_TYPE = 'application/json';
const ZSTD_CONTENT_ENCODING = 'zstd';

/** How many times a unirpc-go provider resends a call answered with HTTP 429. */
export const UNIRPC_429_RESENDS = 2;
const UNIRPC_429_RESEND_BASE_DELAY_MS = 100;

/**
 * Connection settings for the unirpc-go providers built in dependencies.ts: a
 * call answered HTTP 429 is resent at most UNIRPC_429_RESENDS times, after a
 * wait of 100-200 ms and then 200-400 ms, and then rejects as a SERVER_ERROR
 * with status 429. ethers v5 otherwise resends a 429 up to 12 times inside the
 * one UniRpcTimeoutInMilliseconds timer, and every resend goes back through
 * unirpc-go's cross-provider failover onto providers that are already
 * refusing; the short bounded wait still lets a gas-price, pool-state or
 * simulation read ride out a brief refusal. The wait is taken here because
 * ethers' own backoff before the first resend is zero. Whether a failed quote
 * batch is sent again is the quote fetcher's call.
 */
export const UNIRPC_BOUNDED_429_RESENDS = {
  throttleLimit: UNIRPC_429_RESENDS + 1,
  throttleCallback: async (attempt: number): Promise<boolean> => {
    if (attempt >= UNIRPC_429_RESENDS) {
      return false;
    }
    await delay(
      UNIRPC_429_RESEND_BASE_DELAY_MS * 2 ** attempt * (1 + Math.random())
    );
    return true;
  },
} as const;

/**
 * A StaticJsonRpcProvider for unirpc-go that compresses both directions with
 * zstd. A request body of MIN_ZSTD_REQUEST_BYTES or more goes out
 * `Content-Encoding: zstd`; a smaller one, or one zstd would not shrink, goes
 * out plain. Every request sends `Accept-Encoding: zstd`, so unirpc-go answers
 * a large success body zstd-encoded while its responseCompressionEnabled
 * switch is on.
 *
 * ethers' fetchJson only sends the JSON text it is given and decodes only
 * gzip, so every call goes through `_fetchData`, the transport under
 * fetchJson: retries, timeouts and HTTP error handling are ethers' own. Its
 * errors render a body that is not UTF-8 as hex, so `withPlainBodies` puts the
 * JSON text back before the error leaves.
 */
export class ZstdJsonRpcProvider extends StaticJsonRpcProvider {
  override send(method: string, params: Array<unknown>): Promise<unknown> {
    const body = Buffer.from(
      JSON.stringify({method, params, id: this._nextId++, jsonrpc: '2.0'})
    );
    const encoded =
      body.length >= MIN_ZSTD_REQUEST_BYTES
        ? zstdCompressSync(body, ZSTD_OPTIONS)
        : body;
    const zstdBody = encoded.length < body.length;
    return _fetchData(
      {
        ...this.connection,
        // With allowGzip ethers would replace Accept-Encoding with gzip
        allowGzip: false,
        headers: {
          ...this.connection.headers,
          'content-type': JSON_CONTENT_TYPE,
          'accept-encoding': ZSTD_CONTENT_ENCODING,
          ...(zstdBody ? {'content-encoding': ZSTD_CONTENT_ENCODING} : {}),
        },
      },
      zstdBody ? encoded : body,
      jsonRpcResult
    ).catch((error: unknown) => {
      throw withPlainBodies(error, zstdBody ? body : undefined);
    });
  }
}

// The first bytes of a zstd frame (magic number 0xFD2FB528, little-endian), as
// ethers' hexlify renders them
const ZSTD_FRAME_HEX_PREFIX = '0x28b52ffd';

/**
 * ethers' `bodyify` renders a body that is not valid UTF-8 as hex, and a zstd
 * frame never is, so an error from a compressed exchange carries its
 * `requestBody` and `body` as hex, in its fields and in its message. This puts
 * the JSON text back in both, so the error, and every log of it, reads as the
 * one stock ethers gives for a plain exchange. `requestBody` is the plain
 * request, given only when the request went out compressed.
 */
function withPlainBodies(
  error: unknown,
  requestBody: Buffer | undefined
): unknown {
  if (!(error instanceof Error)) {
    return error;
  }
  const plainBodies: Array<[field: string, text: string]> = [];
  if (requestBody !== undefined && 'requestBody' in error) {
    plainBodies.push(['requestBody', requestBody.toString('utf8')]);
  }
  if ('body' in error && typeof error.body === 'string') {
    const text = zstdHexToText(error.body);
    if (text !== undefined) {
      plainBodies.push(['body', text]);
    }
  }
  for (const [field, text] of plainBodies) {
    // ethers' makeError writes each field into the message as
    // `field=JSON.stringify(value)`
    const rendered = `${field}=${JSON.stringify(Reflect.get(error, field))}`;
    error.message = error.message.replace(
      rendered,
      () => `${field}=${JSON.stringify(text)}`
    );
    Reflect.set(error, field, text);
  }
  return error;
}

/** The text of a hex-rendered zstd frame, or undefined when it is not one */
function zstdHexToText(hex: string): string | undefined {
  if (!hex.startsWith(ZSTD_FRAME_HEX_PREFIX)) {
    return undefined;
  }
  try {
    return zstdDecompressSync(Buffer.from(hex.slice(2), 'hex')).toString(
      'utf8'
    );
  } catch {
    return undefined;
  }
}

/**
 * The response body decoded, then fetchJson's JSON parse and JsonRpcProvider's
 * result extraction. A JSON-RPC error answer throws an Error carrying its
 * code and data, which `_fetchData` wraps as `error.error` exactly as
 * fetchJson does, so findJsonRpcError and the revert decoding see the error
 * ethers gives.
 */
function jsonRpcResult(
  value: Uint8Array | null,
  response: {headers: Record<string, string>}
): unknown {
  const decoded =
    value !== null &&
    response.headers['content-encoding'] === ZSTD_CONTENT_ENCODING
      ? zstdDecompressSync(value)
      : value;
  const payload: unknown =
    decoded === null ? null : JSON.parse(Buffer.from(decoded).toString('utf8'));
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('JSON-RPC response is not an object');
  }
  if ('error' in payload && payload.error) {
    const answer: unknown = payload.error;
    const fields =
      typeof answer === 'object' && answer !== null
        ? {
            message: 'message' in answer ? answer.message : undefined,
            code: 'code' in answer ? answer.code : undefined,
            data: 'data' in answer ? answer.data : undefined,
          }
        : {message: undefined, code: undefined, data: undefined};
    throw Object.assign(new Error(String(fields.message)), {
      code: fields.code,
      data: fields.data,
    });
  }
  return 'result' in payload ? payload.result : undefined;
}

/**
 * Sends `X-Min-Block-Number` with every call pinned to a block number. ethers
 * freezes a provider's connection, so a pinned call is sent through a provider
 * built for its block with the header added; every other call goes out as
 * before.
 */
export class MinBlockFloorJsonRpcProvider extends ZstdJsonRpcProvider {
  private readonly floorProviders = new LRUCache<string, ZstdJsonRpcProvider>({
    max: FLOOR_PROVIDER_CACHE_SIZE,
  });

  constructor(
    connection: ProviderConnection,
    private readonly chainIdForFloor: number
  ) {
    super(connection, chainIdForFloor);
  }

  override send(method: string, params: Array<unknown>): Promise<unknown> {
    const pinnedBlock = pinnedBlockOf(method, params);
    return pinnedBlock === undefined
      ? super.send(method, params)
      : this.floorProvider(pinnedBlock).send(method, params);
  }

  private floorProvider(pinnedBlock: string): ZstdJsonRpcProvider {
    const cached = this.floorProviders.get(pinnedBlock);
    if (cached !== undefined) {
      return cached;
    }
    const provider = new ZstdJsonRpcProvider(
      {
        ...this.connection,
        headers: {
          ...this.connection.headers,
          [MIN_BLOCK_NUMBER_HEADER]: pinnedBlock,
        },
      },
      this.chainIdForFloor
    );
    this.floorProviders.set(pinnedBlock, provider);
    return provider;
  }
}

/** unirpc-go seeds every sender of the request with this asset and answers -32602 when it cannot */
export const BALANCE_OVERRIDE_HEADER = 'x-unirpc-balance-override';
export const NATIVE_BALANCE_OVERRIDE_ASSET = constants.AddressZero;

const JSON_RPC_INVALID_PARAMS_CODE = -32602;
const BALANCE_OVERRIDE_REFUSAL_MESSAGE_PREFIX = 'balance override';
// Bounded because the asset is the request's tokenIn
const SEEDED_PROVIDER_CACHE_SIZE = 256;

/** Gives the header-bearing provider for an asset so the simulator never builds one itself */
export type SeededProviderFactory = (asset: string) => JsonRpcProvider;

export enum BalanceOverrideRefusalReason {
  /** unirpc-go could not seed the sender for this token, method or chain */
  REFUSED = 'balance_override_refused',
  /** A -32602 that is the request's own fault rather than a refused seed */
  INVALID_PARAMS = 'invalid_params',
}

/** The seeded simulation never ran so only the sender's real balance is known */
export class BalanceOverrideRefusedError extends Error {
  constructor(
    readonly reason: BalanceOverrideRefusalReason,
    message: string
  ) {
    super(message);
    this.name = 'BalanceOverrideRefusedError';
  }
}

/** Any -32602 on a seeded call means nothing ran and the message prefix only picks the metric reason */
export function describeBalanceOverrideRefusal(
  error: unknown
): BalanceOverrideRefusedError | undefined {
  const jsonRpcError = findJsonRpcError(error);
  if (
    jsonRpcError === undefined ||
    jsonRpcError.code !== JSON_RPC_INVALID_PARAMS_CODE
  ) {
    return undefined;
  }
  const message =
    typeof jsonRpcError.message === 'string' ? jsonRpcError.message : '';
  const reason = message
    .toLowerCase()
    .startsWith(BALANCE_OVERRIDE_REFUSAL_MESSAGE_PREFIX)
    ? BalanceOverrideRefusalReason.REFUSED
    : BalanceOverrideRefusalReason.INVALID_PARAMS;
  return new BalanceOverrideRefusedError(reason, message);
}

/** ethers freezes a provider's connection so a per-request header needs its own pinned instance */
export function withBalanceOverride(
  provider: JsonRpcProvider,
  chainId: ChainId,
  asset: string
): JsonRpcProvider {
  // Keeps the block floor the injected provider sends on pinned calls, and
  // zstd both ways
  return new MinBlockFloorJsonRpcProvider(
    {
      ...provider.connection,
      headers: {
        ...provider.connection.headers,
        [BALANCE_OVERRIDE_HEADER]: asset,
      },
    },
    chainId
  );
}

/** One header-bearing provider per asset, reused across requests and built from the injected provider */
export function createSeededProviderFactory(
  provider: JsonRpcProvider,
  chainId: ChainId
): SeededProviderFactory {
  const providers = new LRUCache<string, JsonRpcProvider>({
    max: SEEDED_PROVIDER_CACHE_SIZE,
  });
  return asset => {
    const key = asset.toLowerCase();
    const cached = providers.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const created = withBalanceOverride(provider, chainId, asset);
    providers.set(key, created);
    return created;
  };
}
