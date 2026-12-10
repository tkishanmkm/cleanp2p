import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildUtxoBlockLookupEndpoint,
  fetchUtxoBlockHash,
} from '../src/lib/blockchain/utxo-explorer';

const validHash = 'ab'.repeat(32);

test('CCNodes Litecoin base URL maps to its documented JSON block-by-height route', () => {
  const endpoint = buildUtxoBlockLookupEndpoint(
    'https://ccnodes.net/explorer/v1',
    3211644,
    'LTC'
  );

  assert.equal(
    endpoint.url,
    'https://ccnodes.net/explorer/v1/litecoin/block/height/3211644'
  );
  assert.equal(endpoint.format, 'ccnodes-json');
});

test('CCNodes Litecoin accepts only a matching response height and valid block id', async () => {
  let requestedUrl = '';
  let requestedAccept = '';

  const result = await fetchUtxoBlockHash(
    'https://ccnodes.net/explorer/v1',
    3211644,
    'LTC',
    async (input, init) => {
      requestedUrl = String(input);
      requestedAccept = new Headers(init?.headers).get('accept') || '';
      assert.equal(init?.redirect, 'error');
      return new Response(JSON.stringify({ height: 3211644, id: validHash }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
  );

  assert.equal(requestedUrl, 'https://ccnodes.net/explorer/v1/litecoin/block/height/3211644');
  assert.equal(requestedAccept, 'application/json');
  assert.equal(result.blockHash, validHash);
  assert.equal(result.reason, undefined);
});

test('CCNodes response with a different height fails closed', async () => {
  const result = await fetchUtxoBlockHash(
    'https://ccnodes.net/explorer/v1',
    3211644,
    'LTC',
    async () => new Response(JSON.stringify({ height: 3211643, id: validHash }), { status: 200 })
  );

  assert.equal(result.blockHash, null);
  assert.equal(result.reason, 'canonical_block_height_mismatch');
});

test('CCNodes response with a malformed block id fails closed', async () => {
  const result = await fetchUtxoBlockHash(
    'https://ccnodes.net/explorer/v1',
    3211644,
    'LTC',
    async () => new Response(JSON.stringify({ height: 3211644, id: 'not-a-block-hash' }), { status: 200 })
  );

  assert.equal(result.blockHash, null);
  assert.equal(result.reason, 'canonical_hash_invalid');
});

test('Esplora providers retain the plain-text block-height route', async () => {
  let requestedUrl = '';

  const result = await fetchUtxoBlockHash(
    'https://litecoinspace.org/api/',
    900,
    'LTC',
    async (input) => {
      requestedUrl = String(input);
      return new Response(validHash, { status: 200, headers: { 'content-type': 'text/plain' } });
    }
  );

  assert.equal(requestedUrl, 'https://litecoinspace.org/api/block-height/900');
  assert.equal(result.blockHash, validHash);
});

test('unsupported CCNodes base paths and non-HTTPS URLs are rejected', () => {
  assert.throws(
    () => buildUtxoBlockLookupEndpoint('https://ccnodes.net/api', 10, 'LTC'),
    /unsupported_ccnodes_api_base_path/
  );
  assert.throws(
    () => buildUtxoBlockLookupEndpoint('http://litecoinspace.org/api', 10, 'LTC'),
    /invalid_explorer_base_url/
  );
});

test('HTTP errors and failed requests remain inconclusive', async () => {
  const httpError = await fetchUtxoBlockHash(
    'https://litecoinspace.org/api',
    900,
    'LTC',
    async () => new Response('', { status: 429 })
  );
  const networkError = await fetchUtxoBlockHash(
    'https://litecoinspace.org/api',
    900,
    'LTC',
    async () => { throw new Error('simulated network failure'); }
  );

  assert.deepEqual(httpError, { blockHash: null, reason: 'explorer_http_429' });
  assert.deepEqual(networkError, { blockHash: null, reason: 'explorer_request_failed' });
});
