import assert from 'node:assert/strict';
import test from 'node:test';
import { screenOnchainOperation } from '../src/lib/compliance/onchain-kyt-screening';
import { approvedOfacSdnTestScreening } from './helpers/ofac-sdn-approved';

const address = 'ltc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
const inputAddress = 'ltc1q9w4n2z8t5h7k3s6d4f2g9m8v5c3x2q1p0r6s8t';
const txHash = 'a'.repeat(64);
const blockHash = 'b'.repeat(64);
const env = { NODE_ENV: 'test', DIDIT_API_KEY: 'test-api-key-not-a-secret', DIDIT_ENVIRONMENT: 'live' };

function transactionResponse() {
  return {
    uuid: 'd2a00000-0000-4000-8000-000000000001',
    txn_id: 'wayones-deposit-deposit-123',
    currency: 'LTC', direction: 'INBOUND', status: 'APPROVED',
    custom_values: { aml_screening_status: 'COMPLETED' },
    payment_methods: [{ role: 'DESTINATION', type: 'CRYPTO_WALLET', account_id: address }],
    provider_results: [{
      uuid: 'd2a00000-0000-4000-8000-000000000002',
      result_type: 'TRANSACTION_SCREENING', provider: 'merklescience', status: 'SCREENED',
      score: 12, severity: 'LOW',
      payload: { transaction_hash: txHash, blockchain: 'LTC', sanctions_hit: false },
    }],
  };
}

test('LTC deposit uses Didit transaction-hash KYT with chain-bound output evidence only', async () => {
  let calls = 0;
  let url = '';
  let body: Record<string, unknown> | null = null;
  const result = await screenOnchainOperation({
    direction: 'deposit', asset: 'LTC', networkCode: 'LTC',
    address, addresses: [inputAddress, address], counterpartyAddresses: [inputAddress],
    txHash, amountUsd: 0, amountNative: '0.25',
    operationId: 'deposit-123', userId: 'user-123',
    transactionFocusAddress: address, blockNumber: 2800000, blockHash,
    verifiedTransactionEvidence: {
      verificationMethod: 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT',
      txHash, blockNumber: 2800000, blockHash, focusAddress: address,
      participantAddresses: [inputAddress, address], participantCoverageComplete: true, tokenContract: null,
    },
  }, env, async (input, init) => {
    calls += 1; url = String(input); body = JSON.parse(String(init?.body));
    return new Response(JSON.stringify(transactionResponse()), { status: 201 });
  }, { useCache: false , ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(calls, 1);
  assert.equal(url, 'https://verification.didit.me/v3/transactions/');
  assert.equal((body?.transaction_details as Record<string, unknown>).currency, 'LTC');
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.providerName, 'didit');
  assert.equal(result.transactionScreeningReference, 'd2a00000-0000-4000-8000-000000000001');
  assert.equal(result.transactionFocusAddress, address);
});

test('LTC deposit without exact canonical chain evidence never calls Didit', async () => {
  let calls = 0;
  const result = await screenOnchainOperation({
    direction: 'deposit', asset: 'LTC', networkCode: 'LTC', address,
    txHash, amountUsd: 0, amountNative: '0.25', operationId: 'deposit-123', userId: 'user-123',
    transactionFocusAddress: address, blockNumber: 2800000, blockHash,
  }, env, async () => { calls += 1; return new Response('{}'); }, { useCache: false , ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(calls, 0);
  assert.equal(result.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(result.reasonCodes.includes('DIDIT_KYT_VERIFIED_LTC_TRANSACTION_REQUIRED'));
});

test('LTC withdrawal screens exact destination wallet before funds reservation', async () => {
  let url = '';
  const result = await screenOnchainOperation({
    direction: 'withdrawal', asset: 'LTC', networkCode: 'LTC', address,
    amountUsd: 25, userId: 'user-123',
  }, env, async (input) => {
    url = String(input);
    return new Response(JSON.stringify({
      uuid: 'wallet-screen-123', screening_type: 'WALLET_SCREENING', status: 'SCREENED',
      wallet_address: address, blockchain: 'LTC', risk_score: 12, severity: 'LOW', sanctions_hit: false,
    }), { status: 200 });
  }, { useCache: false , ofacScreening: approvedOfacSdnTestScreening });
  assert.equal(url, 'https://verification.didit.me/v3/wallet-screening/');
  assert.equal(result.decision, 'APPROVED');
  assert.equal(result.screeningId, 'wallet-screen-123');
  assert.equal(result.providerName, 'didit');
});
