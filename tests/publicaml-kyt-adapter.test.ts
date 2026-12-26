import assert from 'node:assert/strict';
import Module from 'node:module';
import test from 'node:test';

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


const transactionHash = '0x' + 'a'.repeat(64);
const transactionSource = 'TKqRngc4pYHpUCD8YNHwDiRi9ABxxj7kd5';
const transactionBlock = 82896095;

function transactionAddressResponse(walletAddress: string, entity: Record<string, unknown>) {
  return {
    request_id: 'req-publicaml-address-for-tx-test',
    entities: [{ wallet_address: walletAddress, chain: 'TRON', ...entity }],
    not_found: [],
  };
}

function transactionResponse(overrides: Record<string, unknown> = {}) {
  return {
    tx_hash: transactionHash,
    chain: 'TRON',
    block_number: transactionBlock,
    found: true,
    request_id: 'req-publicaml-tx-test',
    risk: {
      decision: 'allow',
      risk_level: 'low',
      tx_risk_score: 0,
      focus: {
        address,
        inbound_counterparties: 1,
        outbound_counterparties: 0,
        risky_inbound: [],
        risky_outbound: [],
      },
    },
    participants: [
      { address, aml_score: 5, risk_level: 'low', sanctioned: false },
      { address: transactionSource, aml_score: 5, risk_level: 'low', sanctioned: false },
    ],
    transfers: [{
      from_address: transactionSource,
      to_address: address,
      block_number: String(transactionBlock),
    }],
    ...overrides,
  };
}

test('PublicAML transaction screening binds hash, chain, block and receiving wallet; flags a risky inbound counterparty', async () => {
  let capturedUrl = '';
  let capturedBody: Record<string, unknown> | null = null;
  let capturedHeaders: Headers | null = null;
  const risky = transactionResponse({
    risk: {
      decision: 'block',
      risk_level: 'high',
      tx_risk_score: 80,
      focus: {
        address,
        inbound_counterparties: 1,
        outbound_counterparties: 0,
        risky_inbound: [{ address: transactionSource, side: 'sender', risk_score: 80, sanctioned: false }],
        risky_outbound: [],
      },
    },
    participants: [
      { address, aml_score: 5, risk_level: 'low', sanctioned: false },
      { address: transactionSource, aml_score: 80, risk_level: 'high', sanctioned: false },
    ],
  });

  const result = await screenPublicAmlTransaction(
    { direction: 'deposit', networkCode: 'TRC20', txHash: transactionHash, blockNumber: transactionBlock, focusAddress: address, counterpartyAddresses: [transactionSource] },
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml', KYT_SCREENING_API_KEY: 'optional-test-key' },
    async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body));
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify(risky), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  );

  assert.equal(capturedUrl, 'https://intelapi.publicaml.org/v1/tx-enrich');
  assert.deepEqual(capturedBody, {
    tx_hash: transactionHash,
    chain: 'tron',
    block_number: transactionBlock,
    focus_address: address,
    include: ['economics', 'risk', 'participants', 'transfers'],
  });
  assert.equal(capturedHeaders?.get('X-API-Key'), 'optional-test-key');
  assert.equal(result.decision, 'REJECTED');
  assert.ok(result.reasonCodes.includes('PUBLICAML_TRANSACTION_BLOCK'));
  assert.equal(result.transactionScreeningReference, 'req-publicaml-tx-test');
  assert.equal(result.transactionBlockNumber, transactionBlock);
});

test('PublicAML transaction screening approves only a complete clean result and fails closed on identity mismatches', async () => {
  const input = { direction: 'deposit' as const, networkCode: 'TRC20' as const, txHash: transactionHash, blockNumber: transactionBlock, focusAddress: address, counterpartyAddresses: [transactionSource] };
  const clean = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse()), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  assert.equal(clean.decision, 'APPROVED');
  assert.equal(clean.transactionDecision, 'allow');
  assert.ok(clean.reasonCodes.includes('KYT_TRANSACTION_CLEAR'));

  const deprecated = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse()), {
      status: 200,
      headers: { 'Content-Type': 'application/json', Deprecation: 'true' },
    }));
  assert.equal(deprecated.decision, 'MANUAL_REVIEW');
  assert.equal(deprecated.outcome, 'REVIEW');
  assert.equal(deprecated.deprecatedEndpointDetected, true);
  assert.ok(deprecated.reasonCodes.includes('KYT_TX_ENDPOINT_DEPRECATED_STRICT_GATE'));
  assert.ok(deprecated.warnings?.includes('PUBLICAML_TX_ENRICH_DEPRECATED_HEADER'));

  // The provider requires block_number in the request, but does not guarantee
  // the response echoes it. The independently verified request block stays bound.
  const withoutEchoedBlock = transactionResponse();
  delete (withoutEchoedBlock as Record<string, unknown>).block_number;
  const noEcho = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(withoutEchoedBlock), { status: 200 }));
  assert.equal(noEcho.decision, 'APPROVED');
  assert.equal(noEcho.transactionBlockNumber, transactionBlock);

  const badHash = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse({ tx_hash: '0x' + 'b'.repeat(64) })), { status: 200 }));
  assert.equal(badHash.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(badHash.reasonCodes.includes('KYT_TRANSACTION_HASH_MISMATCH'));

  const wrongFocus = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse({
      transfers: [{ from_address: 'TDifferentSource11111111111111111111111', to_address: address, block_number: String(transactionBlock) }],
    })), { status: 200 }));
  assert.equal(wrongFocus.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(wrongFocus.reasonCodes.includes('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH'));

  const wrongSender = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse({
      transfers: [{ from_address: 'TDifferentSource11111111111111111111111', to_address: address, block_number: String(transactionBlock) }],
    })), { status: 200 }));
  assert.equal(wrongSender.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(wrongSender.reasonCodes.includes('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH'));

  const throttled = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response('rate limited', { status: 429 }));
  assert.equal(throttled.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(throttled.reasonCodes.includes('KYT_TRANSACTION_RATE_LIMITED'));

  const unscored = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse({
      risk: {
        decision: 'allow',
        risk_level: 'low',
        tx_risk_score: null,
        focus: {
          address,
          inbound_counterparties: 0,
          outbound_counterparties: 0,
          risky_inbound: [],
          risky_outbound: [],
        },
      },
    })), { status: 200 }));
  assert.equal(unscored.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(unscored.reasonCodes.includes('KYT_TRANSACTION_UNSCORABLE'));
});

test('deposit KYT combines address and transaction screening; a transaction without its verified block cannot approve', async () => {
  let calls = 0;
  const result = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'TRC20',
      address: transactionSource,
      addresses: [transactionSource],
      txHash: transactionHash,
      amountUsd: 25,
      userId: 'user-transaction-kyt',
      transactionFocusAddress: address,
      blockNumber: transactionBlock,
      strictNonDeprecatedTxApproval: false,
    },
    { NODE_ENV: 'test' },
    async (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body));
      if (calls === 1) {
        return new Response(JSON.stringify(transactionAddressResponse(transactionSource, {
          risk: { score: 5, level: 'LOW', scored: true, breakdown: {} },
          axes: { legal_status: null, asset_control: null },
        })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      assert.equal(body.focus_address, address);
      return new Response(JSON.stringify(transactionResponse()), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  );
  assert.equal(calls, 2);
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
    async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.addresses) {
        return new Response(JSON.stringify(transactionAddressResponse(transactionSource, {
          risk: { score: 5, level: 'LOW', scored: true, breakdown: {} },
          axes: { legal_status: null, asset_control: null },
        })), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error('Transaction endpoint must not be called without a verified block.');
    },
  );
  assert.equal(noBlock.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(noBlock.outcome, 'UNAVAILABLE');
  assert.ok(noBlock.reasonCodes.includes('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED'));
});

test('PublicAML hardening rejects partial UTXO/truncated tx responses, flags warnings as REVIEW, preserves 429 Retry-After, and coalesces concurrent requests', async () => {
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
  );
  assert.equal(warned.decision, 'MANUAL_REVIEW');
  assert.equal(warned.outcome, 'REVIEW');
  assert.ok(warned.reasonCodes.includes('KYT_PROVIDER_WARNING_PRESENT'));

  // 2. /v1/tx-enrich txs_truncated=true fails closed even when focus risk says allow
  const input = {
    direction: 'deposit' as const,
    networkCode: 'BTC' as const,
    txHash: transactionHash,
    blockNumber: 880001,
    focusAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    counterpartyAddresses: ['bc1qsender111111111111111111111111111111111'],
  };
  const truncated = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify({
      ...transactionResponse({ chain: 'bitcoin', block_number: 880001 }),
      txs_truncated: true,
    }), { status: 200 }));
  assert.equal(truncated.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(truncated.outcome, 'UNAVAILABLE');
  assert.ok(truncated.reasonCodes.includes('KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT'));

  // 3. Partial UTXO set: tx has an unscreened second sender paying focusAddress
  const partialUtxo = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response(JSON.stringify(transactionResponse({
      chain: 'bitcoin',
      block_number: 880001,
      risk: {
        decision: 'allow',
        risk_level: 'low',
        tx_risk_score: 0,
        focus: {
          address: input.focusAddress,
          inbound_counterparties: 2,
          outbound_counterparties: 0,
          risky_inbound: [],
          risky_outbound: [],
        },
      },
      participants: [
        { address: input.focusAddress, aml_score: 0, risk_level: 'low', sanctioned: false },
        { address: input.counterpartyAddresses[0], aml_score: 0, risk_level: 'low', sanctioned: false },
        { address: 'bc1qunscreenedsender222222222222222222222', aml_score: 0, risk_level: 'low', sanctioned: false },
      ],
      transfers: [
        { from_address: input.counterpartyAddresses[0], to_address: input.focusAddress, block_number: '880001' },
        { from_address: 'bc1qunscreenedsender222222222222222222222', to_address: input.focusAddress, block_number: '880001' },
      ],
    })), { status: 200 }));
  assert.equal(partialUtxo.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(partialUtxo.reasonCodes.includes('KYT_TRANSACTION_PARTIAL_UTXO_SET'));

  // 4. HTTP 429 Retry-After header preserved
  const limited = await screenPublicAmlTransaction(input, { NODE_ENV: 'test' }, async () =>
    new Response('throttle', { status: 429, headers: { 'Retry-After': '45' } }));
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
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 }),
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 }),
    screenOnchainOperation(cachedReq, { NODE_ENV: 'test' }, fetcher, { useCache: true, ttlMs: 30_000 }),
  ]);
  assert.equal(upstreamCount, 1);
  assert.equal(r1.outcome, 'APPROVED');
  assert.equal(r2.screeningId, 'req-concurrent');
  assert.equal(r3.screeningId, 'req-concurrent');
  clearKytScreeningCacheForTests();
});
