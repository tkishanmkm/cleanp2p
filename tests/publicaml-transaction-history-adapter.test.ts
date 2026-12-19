import assert from 'node:assert/strict';
import test from 'node:test';
import { screenPublicAmlTransactionHistory, type PublicAmlTransactionHistoryInput } from '../src/lib/compliance/publicaml-transaction-history';

const focus = '0x1111111111111111111111111111111111111111';
const sender = '0x2222222222222222222222222222222222222222';
const token = '0xdac17f958d2ee523a2206206994597c13d831ec7';
const txHash = '0x' + 'a'.repeat(64);
const blockNumber = 21_234_567;

function input(overrides: Partial<PublicAmlTransactionHistoryInput> = {}): PublicAmlTransactionHistoryInput {
  return {
    direction: 'deposit' as const,
    asset: 'USDT' as const,
    networkCode: 'ERC20' as const,
    txHash,
    blockNumber,
    focusAddress: focus,
    counterpartyAddresses: [sender],
    tokenContract: token,
    ...overrides,
  };
}

function historyBody(overrides: Record<string, unknown> = {}) {
  return {
    address: focus,
    chain: 'ETH',
    count: 1,
    has_more: false,
    request_id: 'history-request',
    transactions: [{
      tx_hash: txHash,
      block_number: blockNumber,
      direction: 'in',
      from_address: sender,
      to_address: focus,
      counterparty: sender,
      token_contract: token,
      counterparty_labels: [],
    }],
    ...overrides,
  };
}

function enrichBody(sourceOverrides: Record<string, unknown> = {}, focusOverrides: Record<string, unknown> = {}) {
  const safeEntity = (wallet_address: string, overrides: Record<string, unknown>) => ({
    wallet_address,
    chain: 'ETH',
    risk: { score: 3, level: 'LOW', scored: true, breakdown: { propagated_sources: [] } },
    axes: { legal_status: null, asset_control: null, business: null, actor: null },
    ...overrides,
  });
  return {
    request_id: 'enrich-request',
    entities: [
      safeEntity(focus, focusOverrides),
      safeEntity(sender, sourceOverrides),
    ],
    not_found: [],
  };
}

function sequentialFetch(
  responses: Array<{ status?: number; body?: unknown; raw?: string; headers?: Record<string, string> }>,
  calls: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [],
) {
  let index = 0;
  const fetchImpl = async (url: string | URL | Request, init?: RequestInit) => {
    const requestBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push({
      url: String(url),
      body: requestBody,
      headers: new Headers(init?.headers),
    });
    const next = responses[index++];
    if (!next) throw new Error('Unexpected extra PublicAML request');
    return new Response(next.raw ?? JSON.stringify(next.body ?? {}), {
      status: next.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...next.headers },
    });
  };
  return { fetchImpl, calls };
}

test('current PublicAML transaction composition binds exact tx, block, focus, token and scores every participant', async () => {
  const calls: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  const mocked = sequentialFetch([
    { body: historyBody() },
    { body: enrichBody() },
  ], calls);

  const result = await screenPublicAmlTransactionHistory(
    input(),
    { NODE_ENV: 'test', KYT_PROVIDER_NAME: 'publicaml', KYT_SCREENING_API_KEY: 'optional-key' },
    mocked.fetchImpl as typeof fetch,
  );

  assert.equal(result.ok, true);
  assert.equal(result.deprecatedHeader, false);
  assert.equal(result.body?.tx_hash, txHash);
  assert.equal(result.body?.block_number, blockNumber);
  const risk = result.body?.risk as Record<string, unknown>;
  assert.equal(risk.decision, 'allow');
  assert.equal(result.body?.participants && (result.body.participants as unknown[]).length, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://intelapi.publicaml.org/v1/address-transactions');
  assert.deepEqual(calls[0].body, {
    address: focus,
    chain: 'ETH',
    direction: 'both',
    limit: 100,
    include: ['counterparty_labels'],
  });
  assert.equal(calls[0].headers.get('X-API-Key'), 'optional-key');
  assert.equal(calls[1].url, 'https://intelapi.publicaml.org/v2/enrich');
  assert.equal(calls[1].body.addresses && (calls[1].body.addresses as unknown[]).length, 2);
  assert.deepEqual(calls[1].body.include, ['risk', 'axes']);
  assert.match(result.rawText, /addressHistory/);
});

test('history cursor pagination completes a transaction that crosses the page boundary', async () => {
  const secondSender = '0x3333333333333333333333333333333333333333';
  const newerRows = Array.from({ length: 99 }, (_, index) => ({
    tx_hash: '0x' + (index + 1).toString(16).padStart(64, '0'),
    block_number: blockNumber + 100 + index,
    direction: 'in',
    from_address: sender,
    to_address: focus,
    token_contract: token,
  }));
  const firstTargetTransfer = historyBody().transactions[0];
  const secondTargetTransfer = {
    ...firstTargetTransfer,
    from_address: secondSender,
    counterparty: secondSender,
    log_index: 1,
  };
  const olderRow = {
    ...firstTargetTransfer,
    tx_hash: '0x' + 'b'.repeat(64),
    block_number: blockNumber - 1,
  };
  const pageOne = historyBody({
    count: 100,
    has_more: true,
    next_cursor: '26382081:0x' + 'a'.repeat(64) + ':0',
    transactions: [...newerRows, firstTargetTransfer],
  });
  const pageTwo = historyBody({
    count: 2,
    has_more: true,
    next_cursor: '26382080:0x' + 'b'.repeat(64) + ':0',
    transactions: [secondTargetTransfer, olderRow],
  });
  const calls: Array<{ url: string; body: Record<string, unknown>; headers: Headers }> = [];
  const mocked = sequentialFetch([
    { body: pageOne },
    { body: pageTwo },
    {
      body: {
        request_id: 'paged-enrich',
        entities: [
          { wallet_address: focus, chain: 'ETH', risk: { score: 1, level: 'LOW', scored: true }, axes: {} },
          { wallet_address: sender, chain: 'ETH', risk: { score: 2, level: 'LOW', scored: true }, axes: {} },
          { wallet_address: secondSender, chain: 'ETH', risk: { score: 3, level: 'LOW', scored: true }, axes: {} },
        ],
        not_found: [],
      },
    },
  ], calls);

  const result = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, mocked.fetchImpl as typeof fetch);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.limit, 100);
  assert.equal(calls[1].body.cursor, '26382081:0x' + 'a'.repeat(64) + ':0');
  assert.equal((result.body?.transfers as unknown[]).length, 2);
  assert.equal((result.body?.participants as unknown[]).length, 3);
});

test('history cursor pagination fails closed when a cursor is absent, repeated or page cap is reached', async () => {
  const firstPage = historyBody({ has_more: true, next_cursor: 'cursor-one' });
  const missingCursor = sequentialFetch([{ body: historyBody({ has_more: true }) }]);
  assert.equal(
    (await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, missingCursor.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_HISTORY_PAGINATION_INCOMPLETE',
  );

  const repeatedCursor = sequentialFetch([
    { body: firstPage },
    { body: historyBody({ transactions: [{ ...historyBody().transactions[0], tx_hash: '0x' + 'b'.repeat(64) }], has_more: true, next_cursor: 'cursor-one' }) },
  ]);
  assert.equal(
    (await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, repeatedCursor.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_HISTORY_PAGINATION_INCOMPLETE',
  );

  const manyPages = Array.from({ length: 10 }, (_, index) => ({
    body: historyBody({
      transactions: [{ ...historyBody().transactions[0], tx_hash: '0x' + (index + 1).toString(16).padStart(64, '0') }],
      has_more: true,
      next_cursor: 'cursor-' + index,
    }),
  }));
  const capped = sequentialFetch(manyPages);
  assert.equal(
    (await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, capped.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_HISTORY_PAGE_LIMIT_EXCEEDED',
  );
});

test('sanctioned participants and matching USDT issuer freezes block even when their numeric score is low', async () => {
  const sanctioned = sequentialFetch([
    { body: historyBody() },
    { body: enrichBody({
      axes: { legal_status: { category: 'sanction', source: 'ofac:test' }, asset_control: null },
    }) },
  ]);
  const sanctionResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, sanctioned.fetchImpl as typeof fetch);
  assert.equal(sanctionResult.ok, true);
  assert.equal((sanctionResult.body?.risk as Record<string, unknown>).decision, 'block');
  assert.equal((sanctionResult.body?.participants as Array<Record<string, unknown>>)[1].sanctioned, true);

  const frozen = sequentialFetch([
    { body: historyBody() },
    { body: enrichBody({
      axes: { legal_status: null, asset_control: { category: 'issuer-freeze', issuers: ['tether'], assets: ['USDT'] } },
      risk: { score: 2, level: 'LOW', scored: true, breakdown: { frozen_direct: { issuers: ['tether'], tokens: ['USDT'] } } },
    }) },
  ]);
  const frozenResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, frozen.fetchImpl as typeof fetch);
  assert.equal(frozenResult.ok, true);
  assert.equal((frozenResult.body?.risk as Record<string, unknown>).decision, 'block');
});

test('unknown, missing, unscored and malformed transaction participants fail closed', async () => {
  const notFound = sequentialFetch([
    { body: historyBody() },
    { body: { request_id: 'missing-source', entities: [{ wallet_address: focus, chain: 'ETH', risk: { score: 1, level: 'LOW', scored: true } }], not_found: [{ wallet_address: sender }] } },
  ]);
  const missing = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, notFound.fetchImpl as typeof fetch);
  assert.equal(missing.ok, false);
  assert.equal(missing.errorCode, 'KYT_TRANSACTION_PARTICIPANT_NOT_FOUND');

  const unscored = sequentialFetch([
    { body: historyBody() },
    { body: enrichBody({
      risk: { score: null, level: null, scored: false, breakdown: {} },
    }) },
  ]);
  const unscoredResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, unscored.fetchImpl as typeof fetch);
  assert.equal(unscoredResult.ok, false);
  assert.equal(unscoredResult.errorCode, 'KYT_TRANSACTION_PARTICIPANT_UNSCORABLE');

  const malformed = sequentialFetch([
    { body: historyBody({ chain: 'BSC' }) },
  ]);
  const malformedResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, malformed.fetchImpl as typeof fetch);
  assert.equal(malformedResult.ok, false);
  assert.equal(malformedResult.errorCode, 'KYT_TRANSACTION_HISTORY_IDENTITY_MISMATCH');
});

test('wrong tx hash, block, focus direction, token contract, and partial history never approve', async () => {
  const wrongHash = sequentialFetch([
    { body: historyBody({ transactions: [{ ...historyBody().transactions[0], tx_hash: '0x' + 'b'.repeat(64) }] }) },
  ]);
  assert.equal((await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, wrongHash.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_NOT_FOUND_IN_ADDRESS_HISTORY');

  const wrongBlock = sequentialFetch([
    { body: historyBody({ transactions: [{ ...historyBody().transactions[0], block_number: blockNumber + 1 }] }) },
  ]);
  assert.equal((await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, wrongBlock.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_BLOCK_MISMATCH');

  const wrongFocus = sequentialFetch([
    { body: historyBody({ transactions: [{ ...historyBody().transactions[0], to_address: '0x3333333333333333333333333333333333333333' }] }) },
  ]);
  assert.equal((await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, wrongFocus.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');

  const wrongToken = sequentialFetch([
    { body: historyBody({ transactions: [{ ...historyBody().transactions[0], token_contract: '0x4444444444444444444444444444444444444444' }] }) },
  ]);
  assert.equal((await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, wrongToken.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_TOKEN_CONTRACT_MISMATCH');

  const partial = sequentialFetch([
    { body: historyBody({ has_more: true }) },
  ]);
  assert.equal((await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, partial.fetchImpl as typeof fetch)).errorCode,
    'KYT_TRANSACTION_HISTORY_PARTIAL');
});

test('provider outages, unsunset deprecation review, sunset and unsupported Litecoin fail closed', async () => {
  const throttled = sequentialFetch([
    { status: 429, raw: 'rate limited', headers: { 'Retry-After': '17' } },
  ]);
  const throttledResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, throttled.fetchImpl as typeof fetch);
  assert.equal(throttledResult.ok, false);
  assert.equal(throttledResult.errorCode, 'KYT_RATE_LIMITED_429');
  assert.equal(throttledResult.retryAfterSeconds, 17);

  // PublicAML still lists the v1 history operation and does not publish a Sunset date.
  // Its deprecation header may supply evidence, but the consuming policy must demote it to REVIEW.
  const deprecated = sequentialFetch([
    { body: historyBody(), headers: { Deprecation: 'true', 'X-API-Recommended-Version': 'v2' } },
    { body: enrichBody() },
  ]);
  const deprecatedResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, deprecated.fetchImpl as typeof fetch);
  assert.equal(deprecatedResult.ok, true);
  assert.equal(deprecatedResult.deprecatedHeader, true);
  assert.equal(deprecatedResult.sunsetHeader, null);
  assert.equal((deprecatedResult.body?.risk as Record<string, unknown>).decision, 'allow');

  const sunset = sequentialFetch([
    { body: historyBody(), headers: { Deprecation: 'true', Sunset: 'Wed, 31 Dec 2026 00:00:00 GMT' } },
  ]);
  const sunsetResult = await screenPublicAmlTransactionHistory(input(), { NODE_ENV: 'test' }, sunset.fetchImpl as typeof fetch);
  assert.equal(sunsetResult.ok, false);
  assert.equal(sunsetResult.errorCode, 'KYT_PROVIDER_ENDPOINT_SUNSET');
  assert.equal(sunsetResult.deprecatedHeader, true);
  assert.ok(sunsetResult.sunsetHeader);

  let called = false;
  const unsupported = await screenPublicAmlTransactionHistory(
    input({ asset: 'LTC', networkCode: 'LTC' }),
    { NODE_ENV: 'test' },
    async () => { called = true; return new Response('{}'); },
  );
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.errorCode, 'KYT_PROVIDER_UNSUPPORTED_NETWORK');
  assert.equal(called, false);
});
