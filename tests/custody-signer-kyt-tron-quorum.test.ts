import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Module from 'node:module';
import test from 'node:test';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};

test('custody signer policy validates canonical intents and rejects tampered/spoofed requests', async () => {
  const {
    computeCanonicalSigningIntentDigest,
    RemoteKmsSignerAdapter,
    verifyReconstructedSignedEnvelope,
    verifySigningIntentPolicy,
  } = await import('../src/lib/custody/non-exportable-signer');

  const tronRawDataHex = 'deadbeef00112233';
  const tronRawDataDigest = createHash('sha256').update(Buffer.from(tronRawDataHex, 'hex')).digest('hex');
  const intent = {
    operationId: 'wd-op-12345678',
    operationType: 'WITHDRAWAL' as const,
    asset: 'USDT' as const,
    networkCode: 'TRC20' as const,
    tokenContract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    sourceHotWalletAddress: 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',
    destinationAddress: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
    amountBaseUnits: '10000000',
    maxFeeBaseUnits: '5000000',
    nonceOrUtxoDigest: tronRawDataDigest,
    approvalDigest: 'b'.repeat(64),
    expiresAtIso: new Date(Date.now() + 600_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED' as const,
      kytScreeningId: 'kyt-tron-test-1',
      tronRawDataHex,
    },
  };

  const digest = computeCanonicalSigningIntentDigest(intent);
  const ok = verifySigningIntentPolicy(intent, digest);
  assert.equal(ok.valid, true);
  assert.equal(ok.intentDigest, digest);
  assert.equal(verifySigningIntentPolicy({ ...intent, policyContext: undefined }).reason, 'SIGNING_POLICY_CONTEXT_REQUIRED');
  const noContextIntent = { ...intent, policyContext: undefined };
  assert.equal(verifyReconstructedSignedEnvelope(noContextIntent, {
    signerProvider: 'test', keyId: 'test',
    intentDigest: computeCanonicalSigningIntentDigest(noContextIntent),
    rawSignedTxHex: '00'.repeat(65), txHash: tronRawDataDigest,
    attestedAtIso: new Date().toISOString(),
  }).reason, 'ENVELOPE_INTENT_POLICY_REJECTED:SIGNING_POLICY_CONTEXT_REQUIRED');
  assert.equal(
    verifySigningIntentPolicy({ ...intent, policyContext: { ...intent.policyContext, kytScreeningId: 'different-screening' } }, digest).reason,
    'SIGNING_INTENT_TAMPERED',
  );

  const tampered = { ...intent, destinationAddress: 'TNUZ8A5BaFrjJQj4hskp5Gcc6F2ZRXGcjK' };
  assert.equal(verifySigningIntentPolicy(tampered, digest).reason, 'SIGNING_INTENT_TAMPERED');

  const fakeContract = { ...intent, tokenContract: 'TFakeContract0000000000000000000000' };
  assert.equal(verifySigningIntentPolicy(fakeContract).reason, 'SIGNING_TOKEN_CONTRACT_MISMATCH');

  const wrongEvm = {
    ...intent,
    asset: 'USDT' as const,
    networkCode: 'ERC20' as const,
    chainId: 56,
    tokenContract: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
  };
  assert.equal(verifySigningIntentPolicy(wrongEvm).reason, 'SIGNING_EVM_CHAIN_ID_MISMATCH');

  const nativeWithContract = {
    ...intent,
    asset: 'BTC' as const,
    networkCode: 'BTC' as const,
    tokenContract: '0xdead',
  };
  assert.equal(verifySigningIntentPolicy(nativeWithContract).reason, 'SIGNING_NATIVE_ASSET_CANNOT_HAVE_CONTRACT');

  const expired = { ...intent, expiresAtIso: '2020-01-01T00:00:00.000Z' };
  assert.equal(verifySigningIntentPolicy(expired).reason, 'SIGNING_INTENT_EXPIRED');

  const prodSigner = new RemoteKmsSignerAdapter({
    NODE_ENV: 'production',
    CUSTODY_SIGNER_ENDPOINT: 'https://kms-signer.internal.invalid/sign',
    CUSTODY_SIGNER_HMAC_SECRET: 's'.repeat(64),
    CUSTODY_SIGNER_KEY_ID: 'key-1',
  });
  await assert.rejects(() => prodSigner.signCanonicalIntent(intent, digest), /CUSTODY_SIGNER_NOT_PROVISIONED/);
});

test('KYT screening policy fails closed on missing/malformed/outage and classifies risk tiers properly', async () => {
  const {
    evaluateKytRiskPolicy,
    screenOnchainOperation,
  } = await import('../src/lib/compliance/onchain-kyt-screening');

  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'scr-1', riskLevel: 'low', riskScore: 5, sanctioned: false }).decision,
    'APPROVED',
  );
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'scr-2', riskLevel: 'high', riskScore: 65, categories: ['mixer'] }).decision,
    'MANUAL_REVIEW',
  );
  assert.equal(
    evaluateKytRiskPolicy({ screeningId: 'scr-3', riskLevel: 'low', riskScore: 95, sanctioned: true }).decision,
    'REJECTED',
  );
  assert.equal(evaluateKytRiskPolicy(null).decision, 'SCREENING_UNAVAILABLE');
  assert.equal(evaluateKytRiskPolicy({ unexpected: true }).decision, 'SCREENING_UNAVAILABLE');

  const prodRes = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'TRC20',
      address: 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE',
      amountUsd: 100,
      userId: '11111111-1111-4111-8111-111111111111',
    },
    { NODE_ENV: 'production', KYT_SCREENING_API_URL: 'https://kyt.invalid/screen', KYT_SCREENING_API_KEY: 'abc' },
  );
  assert.equal(prodRes.decision, 'SCREENING_UNAVAILABLE');
  assert.ok(prodRes.reasonCodes.includes('ONCHAIN_SCREENING_RELEASE_DISABLED'));

  const netFail = await screenOnchainOperation(
    {
      direction: 'withdrawal',
      asset: 'ETH',
      networkCode: 'ERC20',
      address: '0xc0eDe1524bF2C5fCcA3bE7D536207807442BA6BE',
      amountUsd: 250,
      userId: '11111111-1111-4111-8111-111111111111',
    },
    { NODE_ENV: 'test', KYT_SCREENING_API_URL: 'https://kyt.invalid/screen', KYT_SCREENING_API_KEY: 'abc' },
    async () => { throw new Error('timeout'); },
  );
  assert.equal(netFail.decision, 'SCREENING_UNAVAILABLE');
});

test('TRON quorum requires distinct independent secondary provider and rejects divergence', async () => {
  const { probeAndVerifyTronQuorum } = await import('../src/lib/blockchain/tron');
  const txHash = 'a'.repeat(64);
  const blockHash = 'b'.repeat(64);

  const single = await probeAndVerifyTronQuorum(txHash, {
    primaryHost: 'https://api.trongrid.io',
    secondaryHost: null,
  });
  assert.equal(single.status, 'SINGLE_SOURCE_ONLY');

  const sameHost = await probeAndVerifyTronQuorum(txHash, {
    primaryHost: 'https://api.trongrid.io',
    secondaryHost: 'https://api.trongrid.io',
  });
  assert.equal(sameHost.status, 'SINGLE_SOURCE_ONLY');

  const makeMockTronWeb = (height: number, txBlockNum: number, hash: string, result: string) => ({
    trx: {
      getTransactionInfo: async () => ({ id: txHash, blockNumber: txBlockNum, fee: 1000000, receipt: { result } }),
      getCurrentBlock: async () => ({ block_header: { raw_data: { number: height } } }),
      getBlock: async () => ({
        blockID: hash,
        block_header: { raw_data: { number: txBlockNum } },
        transactions: [{ txID: txHash }],
      }),
    },
  });

  const divergentHeight = await probeAndVerifyTronQuorum(txHash, {
    primaryHost: 'https://api.trongrid.io',
    secondaryHost: 'https://tron-backup.example.org',
    primaryTronWeb: makeMockTronWeb(50000100, 50000050, blockHash, 'SUCCESS'),
    secondaryTronWeb: makeMockTronWeb(50000000, 50000050, blockHash, 'SUCCESS'),
  });
  assert.equal(divergentHeight.status, 'PROVIDER_DIVERGENCE');

  const mismatchedHash = await probeAndVerifyTronQuorum(txHash, {
    primaryHost: 'https://api.trongrid.io',
    secondaryHost: 'https://tron-backup.example.org',
    primaryTronWeb: makeMockTronWeb(50000100, 50000050, blockHash, 'SUCCESS'),
    secondaryTronWeb: makeMockTronWeb(50000101, 50000050, 'c'.repeat(64), 'SUCCESS'),
  });
  assert.equal(mismatchedHash.status, 'PROVIDER_DIVERGENCE');

  const quorumOk = await probeAndVerifyTronQuorum(txHash, {
    primaryHost: 'https://api.trongrid.io',
    secondaryHost: 'https://tron-backup.example.org',
    primaryTronWeb: makeMockTronWeb(50000100, 50000050, blockHash, 'SUCCESS'),
    secondaryTronWeb: makeMockTronWeb(50000101, 50000050, blockHash, 'SUCCESS'),
  });
  assert.equal(quorumOk.status, 'QUORUM_CONFIRMED');
  assert.equal(quorumOk.confirmations, 51);
});

test('distributed rate-limit helper hashes identifiers and quarantined legacy rows are excluded from ownership', async () => {
  const { buildHashedRateLimitBucketKey, consumeDistributedRateLimit } = await import('../src/lib/security/distributed-rate-limit');
  const { resolveDepositAddressOwnerFromRows } = await import('../src/lib/wallet/deposit-address-owner');

  const bucketA = buildHashedRateLimitBucketKey('auth:login', 'alice@example.com');
  const bucketB = buildHashedRateLimitBucketKey('auth:login', 'bob@example.com');
  assert.notEqual(bucketA, bucketB);
  assert.equal(bucketA.includes('alice@example.com'), false);
  assert.match(bucketA, /^auth:login:[0-9a-f]{64}$/);

  const failClosed = await consumeDistributedRateLimit({
    scope: '',
    identifier: '',
    maxRequests: 5,
    windowSeconds: 60,
  });
  assert.equal(failClosed.allowed, false);
  assert.equal(failClosed.unavailable, true);

  const addr = 'bc1q36u3e3rlsw6d75dejm4xyvvre7trfkcu2nxv5p';
  assert.equal(
    resolveDepositAddressOwnerFromRows(addr, [
      { user_id: '8925fed8-c8bf-44a3-97fa-bd806aade05a', address: addr, is_active: false, status: 'orphaned' },
    ]),
    null,
  );
});
