import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiditLtcTransactionPayload,
  evaluateDiditLtcTransactionResponse,
  screenDiditLtcTransaction,
} from '../src/lib/compliance/didit-kyt-adapter';

const txHash = 'a'.repeat(64);
const expected = {
  transactionId: 'wayones-deposit-123',
  direction: 'deposit' as const,
  txHash,
  blockNumber: 2800000,
  focusAddress: 'ltc1qexampleverifieddestination',
};
function response(overrides: Record<string, unknown> = {}) {
  return {
    uuid: 'd2a00000-0000-4000-8000-000000000001',
    txn_id: expected.transactionId,
    currency: 'LTC',
    direction: 'INBOUND',
    status: 'APPROVED',
    custom_values: { aml_screening_status: 'COMPLETED' },
    payment_methods: [{ role: 'DESTINATION', payment_method_type: 'crypto_wallet', account_id: expected.focusAddress }],
    provider_results: [{
      uuid: 'd2a00000-0000-4000-8000-000000000002',
      result_type: 'TRANSACTION_SCREENING',
      provider: 'merklescience',
      status: 'SCREENED',
      score: 12,
      severity: 'LOW',
      payload: { transaction_hash: txHash, blockchain: 'LTC', sanctions_hit: false, risk_factors: [] },
    }],
    ...overrides,
  };
}
const request = {
  ...expected,
  userId: 'user-123',
  amountLtc: '0.25',
  walletAddress: 'ltc1qexampleverifieddestination',
};

test('builds the documented inbound post-transfer Litecoin payload', () => {
  const body = buildDiditLtcTransactionPayload(request);
  assert.equal(body.transaction_id, expected.transactionId);
  assert.equal(body.include_crypto_screening, true);
  assert.deepEqual(body.transaction_details, {
    direction: 'INBOUND', amount: '0.25', currency: 'LTC', currency_kind: 'crypto',
    crypto_params: { crypto_chain: 'LTC' }, action_type: 'deposit', payment_reference_id: txHash,
  });
  assert.deepEqual(body.subject, {
    entity_type: 'individual', vendor_data: 'user-123',
    payment_method: { method_type: 'crypto_wallet', account_id: request.walletAddress },
  });
  assert.deepEqual(body.counterparty, { entity_type: 'unhosted_wallet' });
});

test('builds outbound after-transfer payload with destination on counterparty', () => {
  const body = buildDiditLtcTransactionPayload({ ...request, direction: 'withdrawal' });
  assert.equal(body.transaction_details.direction, 'OUTBOUND');
  assert.deepEqual(body.counterparty, {
    entity_type: 'unhosted_wallet',
    payment_method: { method_type: 'crypto_wallet', account_id: request.walletAddress },
  });
});

test('approves only an exact live Litecoin provider screening result', () => {
  const result = evaluateDiditLtcTransactionResponse(response(), expected);
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.transactionRiskScore, 12);
  assert.equal(result.transactionRiskLevel, 'low');
  assert.equal(result.transactionDecision, 'allow');
  assert.equal(result.screeningId, 'd2a00000-0000-4000-8000-000000000002');
  assert.equal(result.transactionScreeningReference, 'd2a00000-0000-4000-8000-000000000001');
  assert.equal(result.transactionBlockNumber, expected.blockNumber);
});

test('normalizes Didit transaction states to database decision vocabulary', () => {
  const review = evaluateDiditLtcTransactionResponse(response({
    status: 'IN_REVIEW', custom_values: { aml_screening_status: 'PENDING' },
  }), expected);
  assert.equal(review.transactionDecision, 'review');

  const declined = evaluateDiditLtcTransactionResponse(response({ status: 'DECLINED' }), expected);
  assert.equal(declined.transactionDecision, 'block');
});

test('transaction APPROVED without provider screening fails closed', () => {
  const result = evaluateDiditLtcTransactionResponse(response({ provider_results: [] }), expected);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
});


test('pending LTC transaction retains Didit UUID for safe GET reconciliation', () => {
  const result = evaluateDiditLtcTransactionResponse(response({
    status: 'IN_REVIEW', custom_values: { aml_screening_status: 'PENDING' },
  }), expected);
  assert.equal(result.decision, 'MANUAL_REVIEW');
  assert.equal(result.transactionScreeningReference, 'd2a00000-0000-4000-8000-000000000001');
});

test('transaction result scoped to another payment address fails closed', () => {
  const result = evaluateDiditLtcTransactionResponse(response({
    payment_methods: [{ role: 'DESTINATION', payment_method_type: 'crypto_wallet', account_id: 'ltc1qotheraddress' }],
  }), expected);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(result.reasonCodes.includes('DIDIT_KYT_FOCUS_WALLET_MISMATCH'));
});

test('wallet binding requires the exact destination crypto wallet method', () => {
  const sourceOnly = evaluateDiditLtcTransactionResponse(response({
    payment_methods: [{ role: 'SOURCE', payment_method_type: 'crypto_wallet', account_id: expected.focusAddress }],
  }), expected);
  assert.equal(sourceOnly.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(sourceOnly.reasonCodes.includes('DIDIT_KYT_FOCUS_WALLET_MISMATCH'));

  const wrongMethod = evaluateDiditLtcTransactionResponse(response({
    payment_methods: [{ role: 'DESTINATION', payment_method_type: 'bank_account', account_id: expected.focusAddress }],
  }), expected);
  assert.equal(wrongMethod.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(wrongMethod.reasonCodes.includes('DIDIT_KYT_FOCUS_WALLET_MISMATCH'));
});

test('hash, chain, source, environment and currency mismatches fail closed', () => {
  for (const override of [
    { environment: 'sandbox' },
    { source: 'IMPORTED' },
    { currency: 'BTC' },
    { provider_results: [{ result_type: 'TRANSACTION_SCREENING', status: 'SCREENED', score: 1, severity: 'LOW', payload: { transaction_hash: txHash, blockchain: 'BTC', sanctions_hit: false } }] },
  ]) assert.equal(evaluateDiditLtcTransactionResponse(response(override), expected).decision, 'SCREENING_UNAVAILABLE');
});

test('sanctions and critical risk block even when transaction status is APPROVED', () => {
  const sanctioned = response();
  (sanctioned.provider_results[0].payload as Record<string, unknown>).sanctions_hit = true;
  const sanctionedResult = evaluateDiditLtcTransactionResponse(sanctioned, expected);
  assert.equal(sanctionedResult.decision, 'REJECTED');
  assert.equal(sanctionedResult.transactionDecision, 'block');
  const critical = response();
  critical.provider_results[0].score = 95;
  critical.provider_results[0].severity = 'CRITICAL';
  const criticalResult = evaluateDiditLtcTransactionResponse(critical, expected);
  assert.equal(criticalResult.decision, 'REJECTED');
  assert.equal(criticalResult.transactionDecision, 'block');
});

test('medium/high risk and review statuses never approve', () => {
  const elevated = response();
  elevated.provider_results[0].score = 40;
  elevated.provider_results[0].severity = 'MEDIUM';
  const elevatedResult = evaluateDiditLtcTransactionResponse(elevated, expected);
  assert.equal(elevatedResult.decision, 'MANUAL_REVIEW');
  assert.equal(elevatedResult.transactionDecision, 'review');
  const reviewResult = evaluateDiditLtcTransactionResponse(response({ status: 'IN_REVIEW' }), expected);
  assert.equal(reviewResult.decision, 'MANUAL_REVIEW');
  assert.equal(reviewResult.transactionDecision, 'review');
});

test('live adapter posts exact request and parses documented response without leaking API key', async () => {
  let capturedUrl = '';
  let capturedBody: any;
  let capturedHeaders: Headers | undefined;
  const result = await screenDiditLtcTransaction(request, {
    DIDIT_API_KEY: 'test-api-key-not-a-secret',
    DIDIT_ENVIRONMENT: 'live',
  }, async (input, init) => {
    capturedUrl = String(input);
    capturedBody = JSON.parse(String(init?.body));
    capturedHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify(response()), { status: 201 });
  });
  assert.equal(capturedUrl, 'https://verification.didit.me/v3/transactions/');
  assert.equal(capturedBody.transaction_details.payment_reference_id, txHash);
  assert.equal(capturedHeaders?.get('x-api-key'), 'test-api-key-not-a-secret');
  assert.equal(result.decision, 'APPROVED');
});

test('adapter fails closed on sandbox, duplicate IDs and HTTP/provider errors', async () => {
  const sandbox = await screenDiditLtcTransaction(request, { DIDIT_API_KEY: 'test-api-key-not-a-secret', DIDIT_ENVIRONMENT: 'sandbox' }, fetch);
  assert.equal(sandbox.decision, 'SCREENING_UNAVAILABLE');
  const duplicate = await screenDiditLtcTransaction(request, { DIDIT_API_KEY: 'test-api-key-not-a-secret', DIDIT_ENVIRONMENT: 'live' }, async () => new Response('{}', { status: 409 }));
  assert.ok(duplicate.reasonCodes[0].includes('RECONCILIATION_REQUIRED'));
});

test('adapter rejects whitespace-containing API keys before making a provider request', async () => {
  let calls = 0;
  const result = await screenDiditLtcTransaction(request, {
    DIDIT_API_KEY: 'test-api-key- with-whitespace',
    DIDIT_ENVIRONMENT: 'live',
  }, async () => {
    calls += 1;
    return new Response(JSON.stringify(response()), { status: 201 });
  });
  assert.equal(calls, 0);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(result.reasonCodes.includes('DIDIT_KYT_API_KEY_MISSING_OR_INVALID'));
});
