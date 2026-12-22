import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiditLtcWalletPayload, evaluateDiditLtcWalletResponse, screenDiditLtcWallet } from '../src/lib/compliance/didit-ltc-wallet-screening';
const address = 'ltc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
const good = { screening_type: 'WALLET_SCREENING', status: 'SCREENED', wallet_address: address, blockchain: 'LTC', risk_score: 12, severity: 'LOW', sanctions_hit: false, uuid: 'screen-123' };
test('builds exact LTC wallet-screening request', () => {
  assert.deepEqual(buildDiditLtcWalletPayload({ walletAddress: address, direction: 'deposit' }), { wallet_address: address, blockchain: 'LTC', direction: 'inbound' });
});
test('approves only complete exact-address LTC screening', () => {
  const result = evaluateDiditLtcWalletResponse(good, address);
  assert.equal(result.decision, 'APPROVED'); assert.equal(result.screeningReference, 'screen-123');
});
test('provider response without undocumented PEP field is valid', () => {
  assert.equal(evaluateDiditLtcWalletResponse(good, address).decision, 'APPROVED');
});

test('sanctions hit blocks even at zero risk score', () => {
  assert.equal(evaluateDiditLtcWalletResponse({ ...good, sanctions_hit: true }, address).decision, 'REJECTED');
});
test('unknown severity and elevated risk never approve', () => {
  assert.equal(evaluateDiditLtcWalletResponse({ ...good, risk_score: 0, severity: 'UNKNOWN' }, address).decision, 'MANUAL_REVIEW');
  assert.equal(evaluateDiditLtcWalletResponse({ ...good, risk_score: 40, severity: 'MEDIUM' }, address).decision, 'MANUAL_REVIEW');
});
test('mismatched chain, address, incomplete status and malformed fields fail closed', () => {
  for (const bad of [{ ...good, blockchain: 'BTC' }, { ...good, wallet_address: 'L' + address }, { ...good, status: 'PENDING' }, { ...good, risk_score: '0' }, { ...good, sanctions_hit: undefined }]) {
    assert.equal(evaluateDiditLtcWalletResponse(bad, address).decision, 'SCREENING_UNAVAILABLE');
  }
});
test('provider call posts documented endpoint and fails closed on provider outage', async () => {
  let url = ''; let body: any;
  const result = await screenDiditLtcWallet({ walletAddress: address }, { DIDIT_API_KEY: 'test-api-key-not-a-secret', DIDIT_ENVIRONMENT: 'live' }, async (input, init) => {
    url = String(input); body = JSON.parse(String(init?.body)); return new Response(JSON.stringify(good), { status: 200 });
  });
  assert.equal(url, 'https://verification.didit.me/v3/wallet-screening/'); assert.deepEqual(body, { wallet_address: address, blockchain: 'LTC' }); assert.equal(result.decision, 'APPROVED');
  const unavailable = await screenDiditLtcWallet({ walletAddress: address }, { DIDIT_API_KEY: 'test-api-key-not-a-secret' }, async () => new Response('{}', { status: 409 }));
  assert.equal(unavailable.decision, 'SCREENING_UNAVAILABLE');
});
test('invalid addresses and missing credentials never call provider', async () => {
  let calls = 0;
  const invalid = await screenDiditLtcWallet({ walletAddress: 'not-an-address' }, { DIDIT_API_KEY: 'test-api-key-not-a-secret' }, async () => { calls++; return new Response('{}'); });
  const missing = await screenDiditLtcWallet({ walletAddress: address }, {}, async () => { calls++; return new Response('{}'); });
  assert.equal(calls, 0); assert.equal(invalid.decision, 'SCREENING_UNAVAILABLE'); assert.equal(missing.decision, 'SCREENING_UNAVAILABLE');
});
