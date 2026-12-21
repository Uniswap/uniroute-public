import {createServer, IncomingHttpHeaders, Server} from 'node:http';
import {zstdCompressSync, zstdDecompressSync} from 'node:zlib';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {ChainId} from '../../../lib/config';
import {
  BALANCE_OVERRIDE_HEADER,
  MIN_BLOCK_NUMBER_HEADER,
  MIN_ZSTD_REQUEST_BYTES,
  MinBlockFloorJsonRpcProvider,
  UNIRPC_429_RESENDS,
  UNIRPC_BOUNDED_429_RESENDS,
  withBalanceOverride,
  ZstdJsonRpcProvider,
} from './balanceOverride';
import {
  findJsonRpcError,
  isSimulationBackendUnavailable,
} from './simulationErrorBreakDown';

const CHAIN_ID = ChainId.ROBINHOOD;
const TARGET = '0x' + '1'.repeat(40);
// A multicall-sized eth_call: well past the 1 KiB floor, and compressible
const LARGE_CALLDATA = '0x' + 'ab12'.repeat(2048);
const SMALL_CALLDATA = '0x70a08231';
const SMALL_RESULT = '0x' + '00'.repeat(31) + '2a';
// Past unirpc-go's 1 KiB response compression floor
const LARGE_RESULT = '0x' + 'cd'.repeat(4096);
// unirpc-go's core.MinCompressBytes
const MIN_COMPRESS_RESPONSE_BYTES = 1024;

interface ReceivedRequest {
  headers: IncomingHttpHeaders;
  wireBytes: number;
  body: Record<string, unknown>;
}

describe('ZstdJsonRpcProvider', () => {
  let server: Server;
  let url: string;
  let received: ReceivedRequest[];
  // Content-Encoding of each response the server sent
  let responseEncodings: (string | undefined)[];
  // The JSON-RPC fields the server answers every request with
  let reply: Record<string, unknown>;
  // When set, the server answers this HTTP status with a plain-text body
  let httpStatus: number | undefined;
  // When set, the server answers this raw body, plain, instead of JSON
  let rawReply: string | undefined;
  // When false, the server answers plain whatever the caller accepts
  let compressResponses: boolean;
  // When set, the server labels a plain body zstd
  let mislabelZstd: boolean;

  beforeEach(async () => {
    received = [];
    responseEncodings = [];
    reply = {result: SMALL_RESULT};
    httpStatus = undefined;
    rawReply = undefined;
    compressResponses = true;
    mislabelZstd = false;
    // Like unirpc-go's /rpc handler: a zstd request body is decoded, no coding
    // is read as is, any other coding is refused with 415; a success body of
    // 1 KiB or more goes back zstd when the caller accepts it
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const wire = Buffer.concat(chunks);
        const encoding = req.headers['content-encoding'];
        if (encoding !== undefined && encoding !== 'zstd') {
          res.writeHead(415, {'content-type': 'application/json'});
          res.end('{"jsonrpc":"2.0","id":null,"error":{"code":-32603}}');
          return;
        }
        const body: unknown = JSON.parse(
          (encoding === 'zstd' ? zstdDecompressSync(wire) : wire).toString(
            'utf8'
          )
        );
        if (typeof body !== 'object' || body === null || Array.isArray(body)) {
          throw new Error('Test server got a non-object JSON-RPC request');
        }
        received.push({
          headers: req.headers,
          wireBytes: wire.length,
          body: Object.fromEntries(Object.entries(body)),
        });
        if (httpStatus !== undefined) {
          res.writeHead(httpStatus, {'content-type': 'text/plain'});
          res.end('upstream unavailable');
          return;
        }
        const id = 'id' in body ? body.id : null;
        const json = Buffer.from(
          rawReply ?? JSON.stringify({jsonrpc: '2.0', id, ...reply})
        );
        const zstd =
          mislabelZstd ||
          (compressResponses &&
            rawReply === undefined &&
            json.length >= MIN_COMPRESS_RESPONSE_BYTES &&
            String(req.headers['accept-encoding'] ?? '').includes('zstd'));
        responseEncodings.push(zstd ? 'zstd' : undefined);
        res.writeHead(200, {
          'content-type': 'application/json',
          ...(zstd ? {'content-encoding': 'zstd'} : {}),
        });
        res.end(zstd && !mislabelZstd ? zstdCompressSync(json) : json);
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Test server has no TCP address');
    }
    url = `http://127.0.0.1:${address.port}/rpc/${CHAIN_ID}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });

  const connection = () => ({url, headers: {'x-uni-service-id': 'uniroute'}});
  const provider = () => new ZstdJsonRpcProvider(connection(), CHAIN_ID);

  const ethCall = (data: string) => [{to: TARGET, data}, 'latest'];

  it('sends a large body zstd-encoded that decodes to the JSON-RPC request', async () => {
    const result = await provider().send('eth_call', ethCall(LARGE_CALLDATA));

    expect(result).toBe(SMALL_RESULT);
    expect(received).toHaveLength(1);
    const [request] = received;
    expect(request.headers['content-encoding']).toBe('zstd');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['x-uni-service-id']).toBe('uniroute');
    expect(request.body).toEqual({
      method: 'eth_call',
      params: ethCall(LARGE_CALLDATA),
      id: expect.any(Number),
      jsonrpc: '2.0',
    });
    expect(request.wireBytes).toBeLessThan(LARGE_CALLDATA.length / 10);
  });

  it('sends a body under the floor plain', async () => {
    await provider().send('eth_call', ethCall(SMALL_CALLDATA));

    expect(received).toHaveLength(1);
    expect(received[0].headers['content-encoding']).toBeUndefined();
    expect(received[0].wireBytes).toBeLessThan(MIN_ZSTD_REQUEST_BYTES);
  });

  it('accepts zstd and decodes a zstd response', async () => {
    reply = {result: LARGE_RESULT};

    const result = await provider().send('eth_call', ethCall(SMALL_CALLDATA));

    expect(result).toBe(LARGE_RESULT);
    expect(received[0].headers['accept-encoding']).toBe('zstd');
    expect(responseEncodings).toEqual(['zstd']);
  });

  it('reads a response under the floor plain', async () => {
    const result = await provider().send('eth_call', ethCall(LARGE_CALLDATA));

    expect(result).toBe(SMALL_RESULT);
    expect(responseEncodings).toEqual([undefined]);
  });

  it('asks for zstd, not gzip, on a connection with allowGzip', async () => {
    reply = {result: LARGE_RESULT};
    const rpc = new ZstdJsonRpcProvider({url, allowGzip: true}, CHAIN_ID);

    const result = await rpc.send('eth_call', ethCall(SMALL_CALLDATA));

    expect(result).toBe(LARGE_RESULT);
    expect(received[0].headers['accept-encoding']).toBe('zstd');
  });

  it('rejects a JSON-RPC error answer the same zstd or plain', async () => {
    // Revert data past the floor, so the error body goes back zstd
    const revertData = '0x08c379a0' + 'ef'.repeat(1024);
    reply = {
      error: {code: 3, message: 'execution reverted', data: revertData},
    };
    const failure = () =>
      provider()
        .send('eth_call', ethCall(LARGE_CALLDATA))
        .catch((error: unknown) => error);

    const zstdError = await failure();
    compressResponses = false;
    const plainError = await failure();

    expect(responseEncodings).toEqual(['zstd', undefined]);
    // The shape the simulator's revert classification reads
    expect(findJsonRpcError(zstdError)).toMatchObject({
      code: 3,
      message: 'execution reverted',
      data: revertData,
    });
    expect(findJsonRpcError(zstdError)).toEqual(findJsonRpcError(plainError));
    expect(errorCode(zstdError)).toBe('SERVER_ERROR');
    expect(errorCode(zstdError)).toBe(errorCode(plainError));
  });

  it('gives the bodies of a compressed exchange back as JSON text, as stock ethers renders a plain one', async () => {
    const revertData = '0x08c379a0' + 'ef'.repeat(1024);
    reply = {
      error: {code: 3, message: 'execution reverted', data: revertData},
    };

    const error = await provider()
      .send('eth_call', ethCall(LARGE_CALLDATA))
      .catch((caught: unknown) => caught);

    // Both directions went compressed
    expect(received[0].headers['content-encoding']).toBe('zstd');
    expect(responseEncodings).toEqual(['zstd']);
    const requestBody = fieldOf(error, 'requestBody');
    const body = fieldOf(error, 'body');
    expect(typeof requestBody === 'string' && JSON.parse(requestBody)).toEqual(
      received[0].body
    );
    expect(typeof body === 'string' && JSON.parse(body)).toEqual({
      jsonrpc: '2.0',
      id: received[0].body.id,
      ...reply,
    });
    // ethers' makeError renders each field into the message as
    // `field=JSON.stringify(value)`
    expect(messageOf(error)).toContain(
      `requestBody=${JSON.stringify(requestBody)}`
    );
    expect(messageOf(error)).toContain(`body=${JSON.stringify(body)}`);
    expect(messageOf(error)).not.toContain('0x28b52ffd');
  });

  it('gives a compressed request back as JSON text in an HTTP error', async () => {
    httpStatus = 503;
    const rpc = new ZstdJsonRpcProvider(connection(), CHAIN_ID);

    const error = await rpc
      .send('eth_call', ethCall(LARGE_CALLDATA))
      .catch((caught: unknown) => caught);

    expect(received[0].headers['content-encoding']).toBe('zstd');
    const requestBody = fieldOf(error, 'requestBody');
    expect(typeof requestBody === 'string' && JSON.parse(requestBody)).toEqual(
      received[0].body
    );
    expect(messageOf(error)).not.toContain('0x28b52ffd');
  });

  it('gives ethers call() the revert data from a zstd error answer', async () => {
    const revertData = '0x08c379a0' + '00'.repeat(1024);
    reply = {
      error: {code: 3, message: 'execution reverted', data: revertData},
    };

    // ethers' call() hands back the revert data the node's error carries
    // (its CCIP-read path), so the revert reaches the caller as the result
    const result = await provider().call(
      {to: TARGET, data: LARGE_CALLDATA},
      'latest'
    );

    expect(responseEncodings).toEqual(['zstd']);
    expect(result).toBe(revertData);
  });

  it('rejects an HTTP error with its status', async () => {
    httpStatus = 503;

    const error = await provider()
      .send('eth_call', ethCall(LARGE_CALLDATA))
      .catch((caught: unknown) => caught);

    expect(errorCode(error)).toBe('SERVER_ERROR');
    expect(fieldOf(error, 'status')).toBe(503);
  });

  it('rejects a response labelled zstd that does not decode', async () => {
    reply = {result: LARGE_RESULT};
    mislabelZstd = true;

    await expect(
      provider().send('eth_call', ethCall(SMALL_CALLDATA))
    ).rejects.toMatchObject({code: 'SERVER_ERROR'});
  });

  it('rejects a response that is not JSON', async () => {
    rawReply = 'not json';

    await expect(
      provider().send('eth_call', ethCall(LARGE_CALLDATA))
    ).rejects.toMatchObject({code: 'SERVER_ERROR'});
    expect(received[0].headers['content-encoding']).toBe('zstd');
  });

  it('rejects a JSON response that is not an object', async () => {
    rawReply = 'null';

    await expect(
      provider().send('eth_call', ethCall(LARGE_CALLDATA))
    ).rejects.toMatchObject({code: 'SERVER_ERROR'});
  });

  describe('through the unirpc-go providers dependencies.ts builds', () => {
    it('keeps zstd both ways and the block floor on a block-pinned call', async () => {
      reply = {result: LARGE_RESULT};
      const rpc = new MinBlockFloorJsonRpcProvider({url}, CHAIN_ID);

      const result = await rpc.send('eth_call', [
        {to: TARGET, data: LARGE_CALLDATA},
        '0xbc614e',
      ]);

      expect(result).toBe(LARGE_RESULT);
      expect(received[0].headers['content-encoding']).toBe('zstd');
      expect(received[0].headers['accept-encoding']).toBe('zstd');
      expect(responseEncodings).toEqual(['zstd']);
      expect(received[0].headers[MIN_BLOCK_NUMBER_HEADER.toLowerCase()]).toBe(
        '12345678'
      );
    });

    it('resends a 429 a bounded number of times, then rejects it as an unavailable backend', async () => {
      httpStatus = 429;
      const rpc = new MinBlockFloorJsonRpcProvider(
        {url, ...UNIRPC_BOUNDED_429_RESENDS},
        CHAIN_ID
      );

      const error = await rpc
        .send('eth_call', ethCall(LARGE_CALLDATA))
        .catch((caught: unknown) => caught);

      expect(received).toHaveLength(UNIRPC_429_RESENDS + 1);
      expect(errorCode(error)).toBe('SERVER_ERROR');
      expect(fieldOf(error, 'status')).toBe(429);
      expect(isSimulationBackendUnavailable(error)).toBe(true);
    });

    it('keeps the 429 resend bound on the block-floor and seeded-balance providers built from it', async () => {
      httpStatus = 429;
      const rpc = new MinBlockFloorJsonRpcProvider(
        {url, ...UNIRPC_BOUNDED_429_RESENDS},
        CHAIN_ID
      );
      const seeded = withBalanceOverride(rpc, CHAIN_ID, TARGET);

      await Promise.allSettled([
        rpc.send('eth_call', [{to: TARGET, data: SMALL_CALLDATA}, '0xbc614e']),
        seeded.send('eth_call', ethCall(SMALL_CALLDATA)),
      ]);

      expect(received).toHaveLength(2 * (UNIRPC_429_RESENDS + 1));
    });

    it('resends a 429 past the bound without the settings, which is what they cap', async () => {
      httpStatus = 429;
      const rpc = new MinBlockFloorJsonRpcProvider(
        {url, throttleSlotInterval: 1},
        CHAIN_ID
      );

      await rpc
        .send('eth_call', ethCall(SMALL_CALLDATA))
        .catch(() => undefined);

      expect(received.length).toBeGreaterThan(UNIRPC_429_RESENDS + 1);
    });

    it('keeps zstd both ways on the seeded-balance provider built from it', async () => {
      reply = {result: LARGE_RESULT};
      const seeded = withBalanceOverride(
        new MinBlockFloorJsonRpcProvider({url}, CHAIN_ID),
        CHAIN_ID,
        TARGET
      );

      const result = await seeded.send('eth_call', ethCall(LARGE_CALLDATA));

      expect(result).toBe(LARGE_RESULT);
      expect(received[0].headers['content-encoding']).toBe('zstd');
      expect(responseEncodings).toEqual(['zstd']);
      expect(received[0].headers[BALANCE_OVERRIDE_HEADER]).toBe(TARGET);
    });
  });
});

function fieldOf(error: unknown, field: string): unknown {
  return typeof error === 'object' && error !== null && field in error
    ? Object.entries(error).find(([key]) => key === field)?.[1]
    : undefined;
}

function messageOf(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}

function errorCode(error: unknown): unknown {
  return fieldOf(error, 'code');
}
