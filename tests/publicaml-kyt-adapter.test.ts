import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';
import { approvedOfacSdnTestScreening } from './helpers/ofac-sdn-approved';

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalLoad.call(this, request, parent, isMain);
};

import {
  clearKytScreeningCacheForTests,
  evaluateKytRiskPolicy,
  normalizePublicAmlResponse,
  screenOnchainOperation,
  screenPublicAmlTransaction,
  toCanonicalKytOutcome,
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
   { ofacScreening: approvedOfacSdnTestScreening });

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
   { ofacScreening: approvedOfacSdnTestScreening });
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
   { ofacScreening: approvedOfacSdnTestScreening });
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
   { ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(unsupported.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(unsupported.reasonCodes.includes('KYT_PROVIDER_UNSUPPORTED_NETWORK'));
  assert.equal(called, false);

  const outage = await screenOnchainOperation(
    { direction: 'withdrawal', asset: 'USDT', networkCode: 'BEP20', address: '0x1111111111111111111111111111111111111111', amountUsd: 20, userId: 'user-3' },
    { NODE_ENV: 'test' },
    async () => new Response('upstream unavailable', { status: 503 }),
   { ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(outage.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(outage.reasonCodes.includes('KYT_HTTP_ERROR_503'));
});


const transactionHash = '0x' + 'a'.repeat(64);
const transactionSource = 'TKqRngc4pYHpUCD8YNHwDiRi9ABxxj7kd5';
const transactionBlock = 82896095;

const transactionBlockHash = '0x' + 'cd'.repeat(32);

function verifiedTronTransactionEvidence(overrides: Record<string, unknown> = {}) {
  return {
    verificationMethod: 'CHAIN_RECEIPT_AND_TRANSFER_EVENT' as const,
    txHash: transactionHash,
    blockNumber: transactionBlock,
    blockHash: transactionBlockHash,
    focusAddress: address,
    participantAddresses: [transactionSource, address],
    participantCoverageComplete: true as const,
    tokenContract: null,
    ...overrides,
  };
}

function transactionEnrichResponse(source: Record<string, unknown> = {}, focus: Record<string, unknown> = {}) {
  const cleanRisk = { score: 5, level: 'LOW', scored: true, breakdown: {} };
  const cleanAxes = { legal_status: null, asset_control: null };
  return {
    request_id: 'req-publicaml-v2-transaction-composite',
    entities: [
      { wallet_address: transactionSource, chain: 'TRON', risk: source.risk ?? cleanRisk, axes: source.axes ?? cleanAxes },
      { wallet_address: address, chain: 'TRON', risk: focus.risk ?? cleanRisk, axes: focus.axes ?? cleanAxes },
    ],
    not_found: [],
  };
}

test('PublicAML transaction screening uses chain-verified participants and non-deprecated v2 address risk', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> | null = null;
  let capturedHeaders: Headers | null = null;
  const input = {
    direction: 'deposit' as const, asset: 'USDT' as const, networkCode: 'TRC20' as const,
    txHash: transactionHash, blockNumber: transactionBlock, blockHash: transactionBlockHash,
    focusAddress: address, addresses: [transactionSource, address],
    counterpartyAddresses: [transactionSource],
    verifiedTransactionEvidence: verifiedTronTransactionEvidence(),
  };
  const result = await screenPublicAmlTransaction(input,
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml', KYT_SCREENING_API_KEY: 'optional-test-key' },
    async (url, init) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse(String(init?.body));
      capturedHeaders = new Headers(init?.headers);
      if (!capturedUrl.endsWith('/v2/enrich')) throw new Error('Deprecated transaction endpoint must not be called');
      return new Response(JSON.stringify(transactionEnrichResponse(
        { risk: { score: 80, level: 'HIGH', scored: true, breakdown: {} } },
      )), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  );
  assert.equal(capturedUrl, 'https://intelapi.publicaml.org/v2/enrich');
  assert.deepEqual(capturedBody, {
    addresses: [
      { wallet_address: transactionSource, chain: 'TRON' },
      { wallet_address: address, chain: 'TRON' },
    ],
    include: ['risk', 'axes'],
  });
  assert.equal(capturedHeaders?.get('X-API-Key'), 'optional-test-key');
  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.outcome, 'REVIEW');
  assert.equal(result.transactionDecision, 'review');
  assert.equal(result.transactionRiskScore, 80);
  assert.equal(result.transactionScreeningReference, 'req-publicaml-v2-transaction-composite');
  assert.equal(result.transactionBlockNumber, transactionBlock);
  assert.equal(result.deprecatedEndpointDetected, false);
});

test('PublicAML transaction composite fails closed for missing or mismatched chain evidence, throttling, and unscored participants', async () => {
  const input = {
    direction: 'deposit' as const, asset: 'USDT' as const, networkCode: 'TRC20' as const,
    txHash: transactionHash, blockNumber: transactionBlock, blockHash: transactionBlockHash,
    focusAddress: address, addresses: [transactionSource, address],
    counterpartyAddresses: [transactionSource],
    verifiedTransactionEvidence: verifiedTronTransactionEvidence(),
  };
  const clean = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async (url) => {
    assert.ok(String(url).endsWith('/v2/enrich'));
    return new Response(JSON.stringify(transactionEnrichResponse()), { status: 200 });
  });
  assert.equal(clean.decision, 'APPROVED');
  assert.equal(clean.transactionDecision, 'allow');
  assert.equal(clean.transactionRiskScore, 5);
  assert.equal(clean.deprecatedEndpointDetected, false);

  const { verifiedTransactionEvidence: _unusedEvidence, ...withoutEvidence } = input;
  const missingEvidence = await screenPublicAmlTransaction(withoutEvidence, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionEnrichResponse()), { status: 200 }));
  assert.equal(missingEvidence.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(missingEvidence.reasonCodes.includes('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID'));

  const badHash = await screenPublicAmlTransaction({ ...input, verifiedTransactionEvidence: verifiedTronTransactionEvidence({ txHash: '0x' + 'b'.repeat(64) }) }, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionEnrichResponse()), { status: 200 }));
  assert.equal(badHash.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(badHash.reasonCodes.includes('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID'));

  const wrongFocus = await screenPublicAmlTransaction({ ...input, verifiedTransactionEvidence: verifiedTronTransactionEvidence({ focusAddress: transactionSource }) }, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionEnrichResponse()), { status: 200 }));
  assert.equal(wrongFocus.decision, 'SCREENING_UNAVAILABLE');

  const wrongSender = await screenPublicAmlTransaction({ ...input, verifiedTransactionEvidence: verifiedTronTransactionEvidence({ participantAddresses: ['TDifferentSource11111111111111111111111', address] }) }, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionEnrichResponse()), { status: 200 }));
  assert.equal(wrongSender.decision, 'SCREENING_UNAVAILABLE');

  const throttled = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response('rate limited', { status: 429, headers: { 'Retry-After': '45' } }));
  assert.equal(throttled.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(throttled.retryAfterSeconds, 45);

  const unscored = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionEnrichResponse({ risk: { score: null, level: null, scored: false } })), { status: 200 }));
  assert.equal(unscored.decision, 'SCREENING_UNAVAILABLE');
});

test('deposit KYT combines address and transaction screening; a transaction without its verified block cannot approve', async () => {
  let calls = 0;
  const result = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'TRC20',
      address: transactionSource,
      addresses: [transactionSource, address],
      counterpartyAddresses: [transactionSource],
      txHash: transactionHash,
      amountUsd: 25,
      userId: 'user-transaction-kyt',
      transactionFocusAddress: address,
      blockNumber: transactionBlock,
      blockHash: transactionBlockHash,
      verifiedTransactionEvidence: verifiedTronTransactionEvidence(),
    },
    { NODE_ENV: 'test' },
    async (input, init) => {
      calls += 1;
      assert.ok(String(input).endsWith('/v2/enrich'));
      const body = JSON.parse(String(init?.body));
      assert.equal(Array.isArray(body.addresses), true);
      assert.equal(body.addresses.length, 2);
      return new Response(JSON.stringify(transactionEnrichResponse()), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
   { ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(calls, 1);
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.transactionDecision, 'allow');

  const noBlock = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'TRC20',
      address: transactionSource,
      txHash: transactionHash,
      amountUsd: 25,
      userId: 'user-transaction-kyt',
      transactionFocusAddress: address,
    },
    { NODE_ENV: 'test' },
    async (input, init) => {
      assert.ok(String(input).endsWith('/v2/enrich'));
      return new Response(JSON.stringify(transactionEnrichResponse()), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
   { ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(noBlock.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(noBlock.outcome, 'UNAVAILABLE');
  assert.ok(noBlock.reasonCodes.includes('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED'));
});

test('PublicAML hardening rejects incomplete chain participant evidence, flags warnings as REVIEW, preserves 429 Retry-After, and coalesces concurrent requests', async () => {
  clearKytScreeningCacheForTests();
  assert.equal(toCanonicalKytOutcome('APPROVED'), 'APPROVED');
  assert.equal(toCanonicalKytOutcome('MANUAL_REVIEW'), 'REVIEW');
  assert.equal(toCanonicalKytOutcome('REJECTED'), 'BLOCKED');
  assert.equal(toCanonicalKytOutcome('SCREENING_UNAVAILABLE'), 'UNAVAILABLE');

  // 1. /v2/enrich warning escalates clean score to MANUAL_REVIEW / REVIEW
  const warned = await screenOnchainOperation(
    { direction: 'withdrawal', asset: 'ETH', networkCode: 'ERC20', address: '0x1111111111111111111111111111111111111111', amountUsd: 50, userId: 'u-warn' },
    { NODE_ENV: 'test' },
    async () =>
      new Response(JSON.stringify({
        request_id: 'req-warn',
        warnings: ['upstream_graph_partial'],
        entities: [{
          wallet_address: '0x1111111111111111111111111111111111111111',
          chain: 'ETH',
          risk: { score: 0, level: 'LOW', scored: true, breakdown: {} },
          axes: { legal_status: null, asset_control: null },
        }],
        not_found: [],
      }), { status: 200 }),
   { ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(warned.decision, 'MANUAL_REVIEW');
  assert.equal(warned.outcome, 'REVIEW');
  assert.ok(warned.reasonCodes.includes('KYT_PROVIDER_WARNING_PRESENT'));

  // 2-4. Transaction evidence is chain-verified, complete across all participants, and rate-limited safely.
  const btcFocus = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
  const btcSender = 'bc1qsender111111111111111111111111111111111';
  const btcSecondSender = 'bc1qunscreenedsender222222222222222222222';
  const btcBlockHash = '0x' + 'ef'.repeat(32);
  const btcInput = {
    direction: 'deposit' as const, asset: 'BTC' as const, networkCode: 'BTC' as const,
    txHash: transactionHash, blockNumber: 880001, blockHash: btcBlockHash,
    focusAddress: btcFocus, addresses: [btcSender, btcFocus], counterpartyAddresses: [btcSender],
    verifiedTransactionEvidence: {
      verificationMethod: 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' as const,
      txHash: transactionHash, blockNumber: 880001, blockHash: btcBlockHash,
      focusAddress: btcFocus, participantAddresses: [btcSender, btcFocus],
      participantCoverageComplete: true as const, tokenContract: null,
    },
  };
  const btcEnrich = (addresses: string[]) => new Response(JSON.stringify({
    request_id: 'req-btc-v2-composite',
    entities: addresses.map((wallet_address) => ({
      wallet_address, chain: 'BTC',
      risk: { score: 3, level: 'LOW', scored: true, breakdown: {} },
      axes: { legal_status: null, asset_control: null },
    })),
    not_found: [],
  }), { status: 200 });

  const { verifiedTransactionEvidence: _missingEvidence, ...missingEvidenceInput } = btcInput;
  const missingEvidence = await screenPublicAmlTransaction(missingEvidenceInput, { NODE_ENV: 'test' }, async (url) => {
    assert.ok(String(url).endsWith('/v2/enrich'));
    return btcEnrich([btcSender, btcFocus]);
  });
  assert.equal(missingEvidence.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(missingEvidence.reasonCodes.includes('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID'));

  const partialUtxo = await screenPublicAmlTransaction({
    ...btcInput,
    verifiedTransactionEvidence: {
      ...btcInput.verifiedTransactionEvidence,
      participantAddresses: [btcSender, btcSecondSender, btcFocus],
    },
  }, { NODE_ENV: 'test' }, async (url) => {
    assert.ok(String(url).endsWith('/v2/enrich'));
    return btcEnrich([btcSender, btcFocus]);
  });
  assert.equal(partialUtxo.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(partialUtxo.reasonCodes.includes('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID'));

  const limited = await screenPublicAmlTransaction(btcInput, { NODE_ENV: 'test' }, async (url) => {
    assert.ok(String(url).endsWith('/v2/enrich'));
    return new Response('throttle', { status: 429, headers: { 'Retry-After': '45' } });
  });
  assert.equal(limited.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(limited.retryAfterSeconds, 45);

  // 5. Concurrent duplicate screening coalesces single-flight and caches conclusive APPROVED, never UNAVAILABLE
  let upstreamCount = 0;
  const cachedReq = {
    direction: 'withdrawal' as const,
    asset: 'USDT' as const,
    networkCode: 'BEP20' as const,
    address: '0x2222222222222222222222222222222222222222',
    amountUsd: 100,
    userId: 'u-cache',
  };
  const fetcher = async () => {
    upstreamCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return new Response(JSON.stringify({
      request_id: 'req-concurrent',
      entities: [{
        wallet_address: '0x2222222222222222222222222222222222222222',
        chain: 'BSC',
        risk: { score: 8, level: 'LOW', scored: true, breakdown: {} },
        axes: { legal_status: null, asset_control: null },
      }],
      not_found: [],
    }), { status: 200 });
  };
  const [r1, r2, r3] = await Promise.all([
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 , ofacScreening: approvedOfacSdnTestScreening }),
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 , ofacScreening: approvedOfacSdnTestScreening }),
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 , ofacScreening: approvedOfacSdnTestScreening }),
  ]);
  assert.equal(upstreamCount, 1);
  assert.equal(r1.outcome, 'APPROVED');
  assert.equal(r2.screeningId, 'req-concurrent');
  assert.equal(r3.screeningId, 'req-concurrent');
  clearKytScreeningCacheForTests();
});
