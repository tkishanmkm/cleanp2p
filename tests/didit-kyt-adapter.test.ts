import assert from 'node:assert/strict';
import test from 'node:test';
import { screenOnchainOperation } from '../src/lib/compliance/onchain-kyt-screening';

const address = 'ltc1q0examplewalletaddress000000000000000000000';
const depositAddress = 'ltc1q0wayonesdepositaddress0000000000000000000';
const txHash = 'a'.repeat(64);
const env = {
  NODE_ENV: 'test',
  DIDIT_KYT_ENABLED: 'true',
  DIDIT_KYT_PROVIDER_CONFIGURED: 'true',
  DIDIT_API_KEY: 'test_didit_api_key_1234567890',
  DIDIT_APPLICATION_ID: 'fe1fdfcb-38fb-4e8b-8798-db32206225dc',
  DIDIT_API_URL: 'https://verification.didit.me/v3',
  DIDIT_ENVIRONMENT: 'live',
};

function walletResponse(walletAddress: string, overrides: Record<string, unknown> = {}) {
  return new Response(JSON.stringify({
    uuid: 'a1111111-1111-4111-8111-111111111111',
    status: 'APPROVED',
    provider_results: [{
      uuid: 'b2222222-2222-4222-8222-222222222222',
      result_type: 'WALLET_SCREENING',
      provider: 'merklescience',
      status: 'SCREENED',
      severity: 'LOW',
      score: 0,
      payload: { blockchain: 'LTC', wallet_address: walletAddress, sanctions_hit: false, risk_factors: [] },
    }],
    ...overrides,
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('Didit LTC wallet screening approves only a matching, scored, sanctions-negative result', async () => {
  let sentUrl = '';
  let sentBody: any;
  const fetcher: typeof fetch = async (input, init) => {
    sentUrl = String(input);
    sentBody = JSON.parse(String(init?.body));
    return walletResponse(address);
  };
  const result = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 50, amountNative: '0.5', userId: 'user-uuid-123',
  }, env, fetcher);
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.providerName, 'didit');
  assert.equal(result.providerContractVersion, 'didit-transaction-monitoring-v3');
  assert.equal(result.transactionDecision, 'allow');
  assert.equal(sentUrl, 'https://verification.didit.me/v3/transactions/');
  assert.equal(sentBody.include_crypto_screening, true);
  assert.equal(sentBody.transaction_details.currency_kind, 'crypto');
  assert.equal(sentBody.transaction_details.crypto_params.crypto_chain, 'LTC');
  assert.equal(sentBody.transaction_details.direction, 'OUTBOUND');
  assert.equal(sentBody.counterparty.payment_method.account_id, address);
  assert.equal(sentBody.subject.full_name, 'Wayones account holder');
  assert.equal(sentBody.subject.vendor_data, 'user-uuid-123');
});

test('Didit LTC deposit screening binds the exact verified transaction and deposit address', async () => {
  let sentBody: any;
  const fetcher: typeof fetch = async (_input, init) => {
    sentBody = JSON.parse(String(init?.body));
    return new Response(JSON.stringify({
      uuid: 'c3333333-3333-4333-8333-333333333333',
      status: 'APPROVED',
      provider_results: [{
        uuid: 'd4444444-4444-4444-8444-444444444444',
        result_type: 'TRANSACTION_SCREENING',
        provider: 'merklescience',
        status: 'SCREENED', severity: 'LOW', score: 0,
        payload: { blockchain: 'LTC', transaction_hash: txHash, sanctions_hit: false, source_of_funds: [], destination_of_funds: [] },
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const result = await screenOnchainOperation({
    direction: 'deposit', asset: 'LTC', networkCode: 'LTC', address,
    addresses: [address], txHash, amountUsd: 0, amountNative: '1.25', userId: 'user-uuid-123',
    transactionFocusAddress: depositAddress, blockNumber: 2500000, blockHash: 'b'.repeat(64),
    verifiedTransactionEvidence: {
      verificationMethod: 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT', txHash, blockNumber: 2500000,
      blockHash: 'b'.repeat(64), focusAddress: depositAddress, participantAddresses: [address], tokenContract: null,
    },
  }, env, fetcher);
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.transactionScreeningReference, 'c3333333-3333-4333-8333-333333333333');
  assert.equal(result.transactionDecision, 'allow');
  assert.equal(sentBody.transaction_details.direction, 'INBOUND');
  assert.equal(sentBody.transaction_details.payment_reference_id, txHash);
  assert.equal(sentBody.subject.payment_method.account_id, depositAddress);
  assert.equal(sentBody.counterparty.payment_method, undefined);
});

test('Didit sanctions matches and critical exposure never pass even with a zero score', async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    status: 'APPROVED',
    provider_results: [{
      result_type: 'WALLET_SCREENING', provider: 'merklescience', status: 'SCREENED', severity: 'LOW', score: 0,
      payload: { blockchain: 'LTC', wallet_address: address, sanctions_hit: true, risk_factors: [] },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const result = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, env, fetcher);
  assert.equal(result.decision, 'REJECTED');
  assert.ok(result.reasonCodes.includes('SANCTIONS_MATCH'));
});

test('Didit provider outage, missing provider result and credit exhaustion fail closed', async () => {
  const noResult: typeof fetch = async () => new Response(JSON.stringify({ status: 'APPROVED', provider_results: [] }), { status: 200 });
  const missing = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, env, noResult);
  assert.equal(missing.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(missing.reasonCodes.includes('DIDIT_KYT_SCREENING_RESULT_MISSING'));

  const noCredit: typeof fetch = async () => new Response('{}', { status: 402 });
  const exhausted = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, env, noCredit);
  assert.equal(exhausted.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(exhausted.reasonCodes.includes('DIDIT_KYT_CREDIT_OR_PERMISSION_UNAVAILABLE'));
});

test('Didit LTC screening is disabled until both explicit configuration gates are attested', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls += 1; return walletResponse(address); };
  const result = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, { ...env, DIDIT_KYT_PROVIDER_CONFIGURED: 'false' }, fetcher);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.equal(calls, 0);
});

test('Didit LTC participant screening never exceeds the $0.604 per-operation cap', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    calls += 1;
    const body = JSON.parse(String(init?.body));
    return walletResponse(body.counterparty.payment_method.account_id);
  };
  const result = await screenOnchainOperation({
    direction: 'deposit', asset: 'LTC', networkCode: 'LTC', address,
    addresses: [address, address + '1', address + '2', address + '3', address + '4'],
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, env, fetcher);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(result.reasonCodes.includes('DIDIT_KYT_PARTICIPANT_LIMIT_EXCEEDED'));
  assert.equal(calls, 0);
});

test('Didit rejects untrusted provider results even when their score appears clean', async () => {
  const fetcher: typeof fetch = async () => new Response(JSON.stringify({
    status: 'APPROVED',
    provider_results: [{
      result_type: 'WALLET_SCREENING', provider: 'unknown-provider', status: 'SCREENED', severity: 'LOW', score: 0,
      payload: { blockchain: 'LTC', wallet_address: address, sanctions_hit: false, risk_factors: [] },
    }],
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  const result = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 10, amountNative: '0.1', userId: 'user-uuid-123',
  }, env, fetcher);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(result.reasonCodes.includes('DIDIT_KYT_UNTRUSTED_PROVIDER'));
});
