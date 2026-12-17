import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalLoad.call(this, request, parent, isMain);
};

import {
  evaluateKytRiskPolicy,
  normalizePublicAmlResponse,
  screenOnchainOperation,
} from '../src/lib/compliance/onchain-kyt-screening';

const address = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';

function response(entity: Record<string, unknown>) {
  return {
    request_id: 'req-publicaml-test',
    entities: [{ wallet_address: address, chain: 'TRON', ...entity }],
    not_found: [],
  };
}

test('PublicAML low-risk address is normalized and evaluated without inventing a provider screening ID', () => {
  const normalized = normalizePublicAmlResponse(
    response({ risk: { score: 12, level: 'LOW', scored: true, breakdown: {} }, axes: { legal_status: null, asset_control: null } }),
    address,
    'TRON',
    'USDT',
  );
  assert.ok(normalized);
  assert.equal(normalized.riskScore, 12);
  assert.equal(normalized.screeningId, 'req-publicaml-test');
  assert.equal(evaluateKytRiskPolicy(normalized, 'publicaml').decision, 'APPROVED');
});

test('PublicAML sanctions and Tether issuer-freeze signals are rejected even at a low numeric score', () => {
  const sanctioned = normalizePublicAmlResponse(
    response({
      risk: { score: 5, level: 'CRITICAL', scored: true, breakdown: {} },
      axes: { legal_status: { category: 'sanction' }, asset_control: null },
    }),
    address, 'TRON', 'USDT',
  );
  assert.equal(evaluateKytRiskPolicy(sanctioned, 'publicaml').decision, 'REJECTED');

  const frozen = normalizePublicAmlResponse(
    response({
      risk: { score: 2, level: 'LOW', scored: true, breakdown: { frozen_direct: { issuers: ['tether'], tokens: ['USDT'] } } },
      axes: { legal_status: null, asset_control: { category: 'issuer-freeze', issuers: ['tether'], assets: ['USDT'] } },
    }),
    address, 'TRON', 'USDT',
  );
  const decision = evaluateKytRiskPolicy(frozen, 'publicaml');
  assert.equal(decision.decision, 'REJECTED');
  assert.ok(decision.reasonCodes.includes('TOKEN_ISSUER_FREEZE_MATCH'));
});

test('PublicAML unknown or unscored addresses never become approved', () => {
  assert.equal(normalizePublicAmlResponse({ entities: [], not_found: [{ wallet_address: address }] }, address, 'TRON', 'USDT'), null);
  assert.equal(
    evaluateKytRiskPolicy(normalizePublicAmlResponse(
      response({ risk: { score: null, level: null, scored: false }, axes: {} }),
      address, 'TRON', 'USDT',
    ), 'publicaml').decision,
    'SCREENING_UNAVAILABLE',
  );
});

test('PublicAML adapter sends only address and chain, uses optional API key, and maps TRC20 to TRON', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> | null = null;
  let capturedHeaders: Headers | null = null;

  const result = await screenOnchainOperation(
    { direction: 'deposit', asset: 'USDT', networkCode: 'TRC20', address, amountUsd: 50, userId: 'user-1' },
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml', KYT_SCREENING_API_KEY: 'optional-test-key' },
    async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body));
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify(response({
        risk: { score: 10, level: 'LOW', scored: true, breakdown: {} },
        axes: { legal_status: null, asset_control: null },
      })), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  );

  assert.equal(capturedUrl, 'https://intelapi.publicaml.org/v2/enrich');
  assert.deepEqual(capturedBody, {
    addresses: [{ wallet_address: address, chain: 'TRON' }],
    include: ['risk', 'axes'],
  });
  assert.equal(capturedHeaders?.get('X-API-Key'), 'optional-test-key');
  assert.equal(capturedHeaders?.get('Authorization'), null);
  assert.equal(result.decision, 'APPROVED');
});


test('PublicAML batch screening requires a scored response for every BTC input address', async () => {
  const secondAddress = 'bc1q36u3e3rlsw6d75dejm4xyvvre7trfkcu2nxv5p';
  let capturedBody: Record<string, unknown> | null = null;
  const entities = [address, secondAddress].map((wallet_address) => ({
    wallet_address,
    chain: 'BTC',
    risk: { score: 8, level: 'LOW', scored: true, breakdown: { propagated_sources: [] } },
    axes: { legal_status: null, asset_control: null },
  }));

  const approved = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'BTC',
      networkCode: 'BTC',
      address,
      addresses: [address, secondAddress],
      txHash: 'a'.repeat(64),
      amountUsd: 0,
      userId: 'user-btc',
    },
    { NODE_ENV: 'test' },
    async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ request_id: 'btc-batch', entities, not_found: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  );
  assert.equal(approved.decision, 'APPROVED');
  assert.deepEqual(capturedBody, {
    addresses: [
      { wallet_address: address, chain: 'BTC' },
      { wallet_address: secondAddress, chain: 'BTC' },
    ],
    include: ['risk', 'axes'],
  });

  const partial = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'BTC',
      networkCode: 'BTC',
      address,
      addresses: [address, secondAddress],
      amountUsd: 0,
      userId: 'user-btc',
    },
    { NODE_ENV: 'test' },
    async () => new Response(JSON.stringify({
      request_id: 'btc-partial',
      entities: [entities[0]],
      not_found: [{ wallet_address: secondAddress, chain: 'BTC', reason: 'not_found' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
  assert.equal(partial.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(partial.reasonCodes.includes('KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH'));
});

test('issuer freeze for another stablecoin is not incorrectly treated as a Tether USDT freeze', () => {
  const normalized = normalizePublicAmlResponse(
    response({
      risk: { score: 5, level: 'LOW', scored: true, breakdown: { frozen_direct: { issuers: ['circle'], tokens: ['USDC'] } } },
      axes: { legal_status: null, asset_control: { category: 'issuer-freeze', issuers: ['circle'], assets: ['USDC'] } },
    }),
    address,
    'TRON',
    'USDT',
  );
  const decision = evaluateKytRiskPolicy(normalized, 'publicaml');
  assert.equal(decision.decision, 'MANUAL_REVIEW');
  assert.equal(decision.reasonCodes.includes('TOKEN_ISSUER_FREEZE_MATCH'), false);
});

test('PublicAML unsupported Litecoin coverage and provider outages fail closed', async () => {
  let called = false;
  const unsupported = await screenOnchainOperation(
    { direction: 'deposit', asset: 'LTC', networkCode: 'LTC', address: 'L-address', amountUsd: 20, userId: 'user-2' },
    { NODE_ENV: 'test' },
    async () => { called = true; return new Response('{}'); },
  );
  assert.equal(unsupported.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(unsupported.reasonCodes.includes('KYT_PROVIDER_UNSUPPORTED_NETWORK'));
  assert.equal(called, false);

  const outage = await screenOnchainOperation(
    { direction: 'withdrawal', asset: 'USDT', networkCode: 'BEP20', address: '0x1111111111111111111111111111111111111111', amountUsd: 20, userId: 'user-3' },
    { NODE_ENV: 'test' },
    async () => new Response('upstream unavailable', { status: 503 }),
  );
  assert.equal(outage.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(outage.reasonCodes.includes('KYT_HTTP_ERROR_503'));
});
