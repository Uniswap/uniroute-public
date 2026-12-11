import {createServer, IncomingHttpHeaders, Server} from 'node:http';
import {gzipSync} from 'node:zlib';
import {afterEach, beforeEach, describe, expect, it} from 'vitest';
import {
  BALANCE_OVERRIDE_HEADER,
  MIN_BLOCK_NUMBER_HEADER,
  MinBlockFloorJsonRpcProvider,
  NATIVE_BALANCE_OVERRIDE_ASSET,
  withBalanceOverride,
} from './balanceOverride';
import {findJsonRpcError} from './simulationErrorBreakDown';

const CHAIN_ID = 4663;
const TARGET = '0x' + '1'.repeat(40);
// Past unirpc-go's 1 KiB compression floor
const LARGE_RESULT = '0x' + 'cd'.repeat(4096);

// The unirpc-go connection dependencies.ts builds, reduced to what this tests
const connection = (url: string) => ({url, allowGzip: true});

describe('unirpc-go providers with allowGzip', () => {
  let server: Server;
  let url: string;
  let requestHeaders: IncomingHttpHeaders[];
  // The JSON-RPC reply the server sends for every request
  let reply: Record<string, unknown>;

  beforeEach(async () => {
    requestHeaders = [];
    reply = {result: LARGE_RESULT};
    // Answers like unirpc-go with responseCompressionEnabled on: gzip when the
    // caller accepts it, plain otherwise
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const parsed: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8')
        );
        const id =
          typeof parsed === 'object' && parsed !== null && 'id' in parsed
            ? parsed.id
            : null;
        requestHeaders.push(req.headers);
        const json = Buffer.from(
          JSON.stringify({jsonrpc: '2.0', id, ...reply})
        );
        const gzip = String(req.headers['accept-encoding'] ?? '').includes(
          'gzip'
        );
        res.writeHead(200, {
          'content-type': 'application/json',
          ...(gzip ? {'content-encoding': 'gzip'} : {}),
        });
        res.end(gzip ? gzipSync(json) : json);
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

  it('accepts and decodes gzip on latest and block-pinned calls', async () => {
    const rpc = new MinBlockFloorJsonRpcProvider(connection(url), CHAIN_ID);

    const latest = await rpc.send('eth_call', [{to: TARGET}, 'latest']);
    const pinned = await rpc.send('eth_call', [{to: TARGET}, '0xbc614e']);

    expect(latest).toBe(LARGE_RESULT);
    expect(pinned).toBe(LARGE_RESULT);
    for (const headers of requestHeaders) {
      expect(headers['accept-encoding']).toContain('gzip');
    }
    expect(requestHeaders[1][MIN_BLOCK_NUMBER_HEADER.toLowerCase()]).toBe(
      '12345678'
    );
  });

  it('keeps gzip on the seeded-balance provider built from it', async () => {
    const seeded = withBalanceOverride(
      new MinBlockFloorJsonRpcProvider(connection(url), CHAIN_ID),
      CHAIN_ID,
      NATIVE_BALANCE_OVERRIDE_ASSET
    );

    const result = await seeded.send('eth_call', [{to: TARGET}, '0xbc614e']);

    expect(result).toBe(LARGE_RESULT);
    expect(requestHeaders[0]['accept-encoding']).toContain('gzip');
    expect(requestHeaders[0][BALANCE_OVERRIDE_HEADER]).toBe(
      NATIVE_BALANCE_OVERRIDE_ASSET
    );
  });

  it('surfaces a gzipped JSON-RPC error as it does a plain one', async () => {
    reply = {
      error: {code: 3, message: 'execution reverted', data: '0x08c379a0'},
    };
    const failure = (allowGzip: boolean) =>
      new MinBlockFloorJsonRpcProvider({url, allowGzip}, CHAIN_ID)
        .send('eth_call', [{to: TARGET}, 'latest'])
        .then(
          () => undefined,
          (error: unknown) => error
        );

    const [gzipError, plainError] = await Promise.all([
      failure(true),
      failure(false),
    ]);

    // The shape the simulator's revert classification reads
    expect(findJsonRpcError(gzipError)).toMatchObject({
      code: 3,
      data: '0x08c379a0',
    });
    expect(findJsonRpcError(gzipError)).toEqual(findJsonRpcError(plainError));
  });

  it('sends no Accept-Encoding without allowGzip', async () => {
    await new MinBlockFloorJsonRpcProvider({url}, CHAIN_ID).send('eth_call', [
      {to: TARGET},
      'latest',
    ]);

    expect(requestHeaders[0]['accept-encoding']).toBeUndefined();
  });
});
