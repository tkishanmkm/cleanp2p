import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};
import {
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  RemoteKmsSignerAdapter,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
  type SigningIntentContract,
} from '../src/lib/custody/non-exportable-signer';
import {
  evaluateKytRiskPolicy,
  screenOnchainOperation,
} from '../src/lib/compliance/onchain-kyt-screening';

test('Bybit/WazirX/Ronin custodial attack vector defense matrix: blind-sign, calldata swap, allowlist bypass, and quorum tampering rejected', async () => {
  const srcAddr = '0x1111111111111111111111111111111111111111';
  const goodDst = '0x2222222222222222222222222222222222222222';
  const evilDst = '0x3333333333333333333333333333333333333333';

  // 1. UI shows ETH transfer to goodDst, compromised middleware swaps contract/delegatecall data -> REJECTED
  const nativeIntent: SigningIntentContract = {
    operationId: 'atk_bybit_01',
    operationType: 'WITHDRAWAL',
    asset: 'ETH',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: null,
    sourceHotWalletAddress: srcAddr,
    destinationAddress: goodDst,
    amountBaseUnits: '1000000000000000000',
    maxFeeBaseUnits: '5000000000000000',
    nonceOrUtxoDigest: 'a'.repeat(64),
    approvalDigest: 'b'.repeat(64),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-native-test-1',
      calldataHex: '0xa9059cbb00000000000000000000000033333333333333333333333333333333333333330000000000000000000000000000000000000000000000000000000000000001',
    },
  };
  assert.equal(verifySigningIntentPolicy(nativeIntent).reason, 'SIGNING_NATIVE_EVM_CANNOT_HAVE_CALLDATA');

  // 2. Compromised remote signer gateway swaps destination in returned tx -> REJECTED before broadcast
  const cleanCalldata = '0xa9059cbb' + goodDst.slice(2).padStart(64, '0') + BigInt('100000000').toString(16).padStart(64, '0');
  const cleanIntent: SigningIntentContract = {
    operationId: 'atk_wazirx_02',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    sourceHotWalletAddress: srcAddr,
    destinationAddress: goodDst,
    amountBaseUnits: '100000000',
    maxFeeBaseUnits: '5000000000000000',
    nonceOrUtxoDigest: 'a'.repeat(64),
    approvalDigest: 'b'.repeat(64),
    expiresAtIso: new Date(Date.now() + 60_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytScreeningId: 'kyt-attack-test-1',
      calldataHex: cleanCalldata,
    },
  };
  const digest = computeCanonicalSigningIntentDigest(cleanIntent);
  assert.equal(
    verifySigningIntentPolicy({ ...cleanIntent, policyContext: { ...cleanIntent.policyContext, kytScreeningId: 'substituted-screening' } }, digest).reason,
    'SIGNING_INTENT_TAMPERED',
  );
  assert.equal(
    verifySigningIntentPolicy({ ...cleanIntent, destinationAddress: evilDst }, digest).reason,
    'SIGNING_INTENT_TAMPERED',
  );

  // 3. Envelope reconstruction with wrong intent digest -> REJECTED
  assert.equal(
    verifyReconstructedSignedEnvelope(cleanIntent, {
      signerProvider: 'evil-kms',
      keyId: 'k1',
      intentDigest: 'f'.repeat(64),
      rawSignedTxHex: '0x' + '00'.repeat(40),
      txHash: '0x' + '11'.repeat(32),
      attestedAtIso: new Date().toISOString(),
    }).reason,
    'ENVELOPE_INTENT_DIGEST_MISMATCH',
  );

  // 4. Fake / unapproved token contract & unsupported pair rejected
  const { isSupportedWithdrawalPair, normalizeWithdrawalNetwork } = await import('../src/lib/withdrawal-validation');
  assert.equal(
    verifySigningIntentPolicy({ ...cleanIntent, tokenContract: evilDst }).reason,
    'SIGNING_TOKEN_CONTRACT_MISMATCH',
  );
  assert.equal(isSupportedWithdrawalPair('USDT', 'SOL'), false);
  assert.equal(normalizeWithdrawalNetwork('TRON'), 'TRC20');
  assert.equal(normalizeWithdrawalNetwork('BSC'), 'BEP20');

  // 5. RemoteKmsSignerAdapter refuses non-HTTPS endpoint or missing credentials even if flag were toggled in test env
  const badUrlAdapter = new RemoteKmsSignerAdapter({
    NODE_ENV: 'test',
    CUSTODY_SIGNER_ENDPOINT: 'http://insecure.kms.local/sign',
    CUSTODY_SIGNER_HMAC_SECRET: 's'.repeat(64),
    CUSTODY_SIGNER_KEY_ID: 'key-1',
  });
  await assert.rejects(() => badUrlAdapter.signCanonicalIntent(cleanIntent, digest), /CUSTODY_SIGNER_ENDPOINT_MUST_BE_HTTPS/);

  const weakHmacAdapter = new RemoteKmsSignerAdapter({
    NODE_ENV: 'test',
    CUSTODY_SIGNER_ENDPOINT: 'https://kms.example.test/sign',
    CUSTODY_SIGNER_HMAC_SECRET: 'weak-secret',
    CUSTODY_SIGNER_KEY_ID: 'key-1',
  });
  await assert.rejects(
    () => weakHmacAdapter.signCanonicalIntent(cleanIntent, digest),
    /CUSTODY_SIGNER_HMAC_SECRET_TOO_WEAK/,
  );
});

test('KYT screening & sanctions matrix classifies clean, sanctioned, high-risk, missing, and outage cases fail-closed', async () => {
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'ok-1', riskLevel: 'low', riskScore: 10, sanctioned: false, categories: [] }).decision,
    'APPROVED',
  );
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'rev-1', riskLevel: 'medium', riskScore: 75, categories: [] }).decision,
    'MANUAL_REVIEW',
  );
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'ofac-1', riskLevel: 'low', riskScore: 1, categories: ['ofac'] }).decision,
    'REJECTED',
  );
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'bad-score', riskLevel: 'low', riskScore: Number.NaN }).decision,
    'SCREENING_UNAVAILABLE',
  );

  // Http 500 or non-JSON outage -> SCREENING_UNAVAILABLE
  const httpFail = await screenOnchainOperation(
    {
      direction: 'withdrawal',
      asset: 'USDT',
      networkCode: 'TRC20',
      address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
      amountUsd: 100,
      userId: '11111111-1111-4111-8111-111111111111',
    },
    { NODE_ENV: 'test', KYT_SCREENING_API_URL: 'https://kyt.invalid/v1/screen', KYT_SCREENING_API_KEY: 'key' },
    async () => new Response('upstream error', { status: 500 }),
  );
  assert.equal(httpFail.decision, 'SCREENING_UNAVAILABLE');
});

test('platform-guard and withdrawalService wire active admin DB check and fail-closed KYT gate', () => {
  const guardSrc = readFileSync('src/lib/platform-guard.ts', 'utf8');
  assert.match(guardSrc, /is_active_admin_identity/);
  assert.doesNotMatch(guardSrc, /if\s*\(userRole\s*===\s*["']admin["']\)\s*return\s+true/);

  const wdSrc = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
  assert.match(wdSrc, /screenOnchainOperation\(/);
  assert.match(wdSrc, /WITHDRAWAL_KYT_REJECTED/);
});
