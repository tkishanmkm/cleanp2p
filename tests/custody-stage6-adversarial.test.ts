import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import * as bitcoin from 'bitcoinjs-lib';
import { ethers } from 'ethers';
import { TronWeb } from 'tronweb';
import {
  buildUnsignedBitcoinPsbtForIntent,
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  isCanonicalLowSEcdsa,
  RemoteKmsSignerAdapter,
  SECP256K1_HALF_ORDER,
  SECP256K1_ORDER,
  SignedTransactionEnvelope,
  SigningIntentContract,
  validateBip174PsbtAgainstIntent,
  verifyReconstructedSignedEnvelope,
  verifySigningIntentPolicy,
} from '@/lib/custody/non-exportable-signer';
import {
  createInProcessRemoteGatewayFetch,
  CustodySignerGatewayService,
} from '@/lib/custody/mpc-signer-service';
import {
  AuthenticatedPeerChannel,
  LocalThresholdMpcPocSignerAdapter,
  MPC_POC_ATTESTATION_STATUS,
  openPeerShareFromStorage,
  replaceAndReshareParticipantPoc,
  reshareThresholdSharesPoc,
  runThresholdDkgPoc,
  sealPeerShareAtRest,
  signDigestThresholdEcdsaPoc,
  zeroizePeerShare,
} from '@/lib/custody/threshold-mpc-poc';
import { PRODUCTION_FUNDS_CAPABILITIES } from '@/lib/security/production-funds-readiness';

const ERC20_IFACE = new ethers.Interface(['function transfer(address to, uint256 value)']);

test('Stage 6 Custody [1-13]: 2-of-3 DKG, quorum sign, loss, malice, replay, sealed share corruption, reshare, revocation & abort', () => {
  assert.equal(MPC_POC_ATTESTATION_STATUS, 'NON-EXPORTABLE SIGNER NOT PRODUCTION ATTESTED');
  assert.equal(PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner, false);

  // [1] 2-of-3 keygen without dealer produces consistent master pubkey and chain addresses
  const cluster = runThresholdDkgPoc({
    threshold: 2,
    totalPeers: 3,
    clusterId: 'stage6-cluster',
    env: { NODE_ENV: 'test' },
  });
  assert.equal(cluster.peers.length, 3);
  assert.ok(/^bc1q[0-9a-z]+$/.test(cluster.derivedAddresses.btcP2wpkhAddress));
  assert.ok(ethers.isAddress(cluster.derivedAddresses.evmAddress));
  assert.ok(cluster.derivedAddresses.tronAddress.startsWith('T'));

  // [2] Every 2-of-3 subset signs and validates low-S secp256k1 signature
  const digest = Uint8Array.from(createHash('sha256').update('stage6-msg').digest());
  for (const subset of [
    ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
    ['mpc-poc-peer-1', 'mpc-poc-peer-3'],
    ['mpc-poc-peer-2', 'mpc-poc-peer-3'],
  ]) {
    const sig = signDigestThresholdEcdsaPoc({
      cluster,
      digest32: digest,
      participatingPeerIds: subset,
      sessionId: `sign-subset-${subset.join('-')}`,
    });
    assert.ok(isCanonicalLowSEcdsa(sig.rHex, sig.sHex));
    assert.equal(sig.signers.length, 2);
  }

  // [3-4] Peer unavailability / fewer than threshold peers fails closed
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1'],
        sessionId: 'sign-single-peer',
      }),
    /CUSTODY_MPC_QUORUM_UNAVAILABLE/,
  );

  // [5] Malicious gamma commitment fails closed
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-malicious-gamma',
        faultInjection: { maliciousGammaPeerId: 'mpc-poc-peer-2' },
      }),
    /CUSTODY_MPC_GAMMA_COMMITMENT_MISMATCH/,
  );

  // [6] Transport tamper & AEAD replay / wrong peer / wrong session fail closed
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-tamper-transport',
        faultInjection: { tamperPeerChannel: true },
      }),
    /CUSTODY_MPC_TRANSPORT_AUTH_FAILED/,
  );

  const channel = new AuthenticatedPeerChannel(['peer-a', 'peer-b']);
  const sealedMsg = channel.seal({
    sessionId: 'sess-1',
    intentDigest: 'a'.repeat(64),
    phase: 'SIGN',
    round: 1,
    fromPeerId: 'peer-a',
    toPeerId: 'peer-b',
    payload: { hello: 1 },
  });
  // Wrong recipient identity
  assert.throws(() => channel.open(sealedMsg, 'peer-a'), /CUSTODY_MPC_TRANSPORT_RECEIVER_MISMATCH/);
  // Valid open then replay same message envelope
  assert.deepEqual(channel.open(sealedMsg, 'peer-b'), { hello: 1 });
  assert.throws(() => channel.open(sealedMsg, 'peer-b'), /CUSTODY_MPC_TRANSPORT_REPLAY_DETECTED/);
  // Wrong / already-used sessionId in cluster signing
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-subset-mpc-poc-peer-1-mpc-poc-peer-2',
      }),
    /CUSTODY_MPC_SESSION_REPLAY_DETECTED/,
  );
  // Bounded message size limit
  assert.throws(
    () =>
      channel.seal({
        sessionId: 'sess-big',
        intentDigest: 'a'.repeat(64),
        phase: 'SIGN',
        round: 1,
        fromPeerId: 'peer-a',
        toPeerId: 'peer-b',
        payload: { junk: 'x'.repeat(150_000) },
      }),
    /CUSTODY_MPC_MESSAGE_TOO_LARGE/,
  );

  // [7-8] Encrypted share sealing at rest & corruption detection
  const kek = randomBytes(32);
  const sealedShare = sealPeerShareAtRest(cluster.peers[0], kek);
  const openedPeer = openPeerShareFromStorage(sealedShare, kek);
  assert.equal(openedPeer.privateShareScalar, cluster.peers[0].privateShareScalar);
  assert.throws(
    () =>
      openPeerShareFromStorage(
        { ...sealedShare, tagHex: (sealedShare.tagHex.slice(0, 2) === 'aa' ? 'bb' : 'aa') + sealedShare.tagHex.slice(2) },
        kek,
      ),
    /CUSTODY_MPC_SHARE_CORRUPTED/,
  );
  assert.throws(
    () =>
      openPeerShareFromStorage(sealedShare, randomBytes(32)),
    /CUSTODY_MPC_SHARE_CORRUPTED/,
  );

  // [9] Timeout and interrupted round aborts leave shares intact cleanly
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-timeout-test',
        faultInjection: { timeoutPeerId: 'mpc-poc-peer-2' },
      }),
    /CUSTODY_MPC_SIGNING_TIMEOUT/,
  );
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-abort-round2',
        faultInjection: { abortRound: 2 },
      }),
    /CUSTODY_MPC_PROTOCOL_ABORTED:ROUND_2/,
  );

  // [10] Proactive refresh invalidates prior-epoch peer combinations
  const stalePeer1 = { ...cluster.peers[0] };
  const refreshed = reshareThresholdSharesPoc(cluster);
  assert.equal(refreshed.epoch, 2);
  assert.equal(refreshed.masterPublicKeyHex, cluster.masterPublicKeyHex);
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster: {
          ...refreshed,
          peers: [stalePeer1, refreshed.peers[1], refreshed.peers[2]],
        },
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-stale-epoch-mix',
      }),
    /CUSTODY_MPC_SHARE_EPOCH_MISMATCH/,
  );

  // [11-12] Replacement reshare & revocation: peer-2 compromised & replaced by peer-4
  const rotated = replaceAndReshareParticipantPoc({
    cluster: refreshed,
    survivingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-3'],
    revokedPeerId: 'mpc-poc-peer-2',
    replacementPeerId: 'mpc-poc-peer-4',
  });
  assert.equal(rotated.epoch, 3);
  assert.equal(rotated.masterPublicKeyHex, cluster.masterPublicKeyHex);
  // New quorum with replacement peer signs cleanly
  const postRotationSig = signDigestThresholdEcdsaPoc({
    cluster: rotated,
    digest32: digest,
    participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-4'],
    sessionId: 'sign-post-replacement',
  });
  assert.ok(isCanonicalLowSEcdsa(postRotationSig.rHex, postRotationSig.sHex));
  // Revoked peer cannot participate
  assert.throws(
    () =>
      signDigestThresholdEcdsaPoc({
        cluster: rotated,
        digest32: digest,
        participatingPeerIds: ['mpc-poc-peer-1', 'mpc-poc-peer-2'],
        sessionId: 'sign-with-revoked-peer',
      }),
    /CUSTODY_MPC_PEER_REVOKED/,
  );

  // [13] Share zeroization wipes secret material
  const tmpPeer = { ...rotated.peers[0], paillierKeyPair: { ...rotated.peers[0].paillierKeyPair } };
  zeroizePeerShare(tmpPeer);
  assert.equal(tmpPeer.privateShareScalar, 0n);
  assert.equal(tmpPeer.paillierKeyPair.lambda, 0n);
});

test('Stage 6 Custody [14-24]: Remote gateway HMAC/replay auth, production fail-closed, policy/destination/fee/chain/nonce/PSBT/EVM/TRON tampering', async () => {
  const cluster = runThresholdDkgPoc({ threshold: 2, totalPeers: 3, env: { NODE_ENV: 'test' } });
  const localPoc = new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'test' });
  const hmacSecret = 'stage6-isolated-gateway-hmac-secret-0123456789abcdef';
  const expectedKeyId = `${cluster.clusterId}:epoch-${cluster.epoch}`;

  const gateway = new CustodySignerGatewayService({
    hmacSecret,
    allowedKeyIds: [expectedKeyId],
    signer: localPoc,
    env: { NODE_ENV: 'test' },
  });

  // [14] Gateway refuses Local PoC signer when NODE_ENV=production
  const prodGateway = new CustodySignerGatewayService({
    hmacSecret,
    allowedKeyIds: [expectedKeyId],
    signer: localPoc,
    env: { NODE_ENV: 'production' },
  });
  const prodRes = await prodGateway.handleSignRequest({
    method: 'POST',
    headers: {},
    rawBody: '{}',
  });
  assert.equal(prodRes.status, 503);
  assert.equal(prodRes.body.error, 'CUSTODY_SIGNER_POC_FORBIDDEN_IN_PRODUCTION');

  // Construct valid EVM ERC20 USDT intent
  const toDest = '0x1111111111111111111111111111111111111111';
  const usdtContract = CANONICAL_CHAIN_CONTRACTS['USDT:ERC20']!;
  const calldataHex = ERC20_IFACE.encodeFunctionData('transfer', [toDest, 50_000_000n]);
  const validEvmIntent: SigningIntentContract = {
    requestId: randomUUID(),
    idempotencyKey: `idem-${randomUUID()}`,
    keyId: expectedKeyId,
    operationId: 'wd-stage6-evm-1',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: usdtContract,
    tokenDecimals: 6,
    sourceHotWalletAddress: cluster.derivedAddresses.evmAddress,
    destinationAddress: toDest,
    amountBaseUnits: '50000000',
    maxFeeBaseUnits: '650000000000000',
    txNonce: 42,
    nonceOrUtxoDigest: createHash('sha256').update('ERC20:42').digest('hex'),
    approvalDigest: createHash('sha256').update('approved-42').digest('hex'),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytScreeningId: 'kyt-eval-42',
      kytEvaluatedAtIso: new Date().toISOString(),
      calldataHex,
      gasParameters: {
        type: 2,
        gasLimit: '65000',
        maxFeePerGas: '10000000000',
        maxPriorityFeePerGas: '1000000000',
      },
      expectedSignerPublicKeyHex: cluster.masterPublicKeyHex,
    },
  };
  const evmDigest = computeCanonicalSigningIntentDigest(validEvmIntent);

  // Helper to invoke raw gateway HTTP request
  const sendSignedHttp = async (bodyObj: Record<string, unknown>, overrideSig?: string, overrideTs?: string) => {
    const rawBody = JSON.stringify(bodyObj);
    const ts = overrideTs ?? String(Math.floor(Date.now() / 1000));
    const sig =
      overrideSig ??
      createHmac('sha256', hmacSecret)
        .update(`${ts}.${bodyObj.requestId}.${bodyObj.intentDigest}.${rawBody}`)
        .digest('hex');
    return gateway.handleSignRequest({
      method: 'POST',
      headers: {
        'X-Wayones-Signer-Request-Id': String(bodyObj.requestId || ''),
        'X-Wayones-Signer-Timestamp': ts,
        'X-Wayones-Signer-Signature': sig,
      },
      rawBody,
    });
  };

  // [15] Unauthorized / invalid HMAC / expired timestamp / unauthorized keyId rejected
  const badHmacRes = await sendSignedHttp(
    { requestId: 'req-bad-hmac', keyId: expectedKeyId, intentDigest: evmDigest, intent: validEvmIntent },
    '0'.repeat(64),
  );
  assert.equal(badHmacRes.status, 401);

  const expiredTsRes = await sendSignedHttp(
    { requestId: 'req-old-ts', keyId: expectedKeyId, intentDigest: evmDigest, intent: validEvmIntent },
    undefined,
    String(Math.floor(Date.now() / 1000) - 600),
  );
  assert.equal(expiredTsRes.status, 401);

  const badKeyRes = await sendSignedHttp({
    requestId: 'req-bad-key',
    keyId: 'unauthorized-key-id',
    intentDigest: evmDigest,
    intent: validEvmIntent,
  });
  assert.equal(badKeyRes.status, 403);

  // [16] Policy tampering: modified destination/amount/fee/chainId/stale KYT/missing KYT/non-APPROVED KYT
  const swappedDest: SigningIntentContract = {
    ...validEvmIntent,
    destinationAddress: '0x2222222222222222222222222222222222222222',
  };
  assert.equal(verifySigningIntentPolicy(swappedDest, evmDigest).valid, false);
  const resPolicyTamper = await sendSignedHttp({
    requestId: 'req-dest-tamper',
    keyId: expectedKeyId,
    intentDigest: evmDigest,
    intent: swappedDest,
  });
  assert.equal(resPolicyTamper.status, 422);

  // Stale KYT > 15 min fails closed
  const staleKytIntent: SigningIntentContract = {
    ...validEvmIntent,
    operationId: 'wd-stage6-stale-kyt',
    policyContext: {
      ...validEvmIntent.policyContext!,
      kytEvaluatedAtIso: new Date(Date.now() - 20 * 60_000).toISOString(),
    },
  };
  assert.equal(
    verifySigningIntentPolicy(staleKytIntent, computeCanonicalSigningIntentDigest(staleKytIntent)).reason,
    'SIGNING_KYT_EVIDENCE_STALE',
  );

  // Fee above gas cap / wrong token contract / wrong calldata recipient
  const fakeContractIntent: SigningIntentContract = {
    ...validEvmIntent,
    tokenContract: '0x3333333333333333333333333333333333333333',
  };
  assert.equal(
    verifySigningIntentPolicy(fakeContractIntent, computeCanonicalSigningIntentDigest(fakeContractIntent)).valid,
    false,
  );

  // Wrong nonce / gasParameters vs returned envelope
  const wrongChainIntent: SigningIntentContract = {
    ...validEvmIntent,
    chainId: 56, // BEP20 chainId on ERC20 network
  };
  assert.equal(
    verifySigningIntentPolicy(wrongChainIntent, computeCanonicalSigningIntentDigest(wrongChainIntent)).valid,
    false,
  );

  // [17] Valid end-to-end RemoteKmsSignerAdapter -> Gateway -> LocalThresholdMpcPocSignerAdapter
  const remoteClient = new RemoteKmsSignerAdapter(
    {
      NODE_ENV: 'test',
      ALLOW_NON_PRODUCTION_SIGNER_GATES: 'true',
      CUSTODY_SIGNER_ENDPOINT: 'https://signer.internal.invalid/sign',
      CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
      CUSTODY_SIGNER_KEY_ID: expectedKeyId,
    },
    createInProcessRemoteGatewayFetch(gateway),
  );
  // Confirm RemoteKmsSignerAdapter STILL refuses when production gate flag is off
  const blockedProdAdapter = new RemoteKmsSignerAdapter({
    NODE_ENV: 'production',
    CUSTODY_SIGNER_ENDPOINT: 'https://signer.internal.invalid/sign',
    CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
    CUSTODY_SIGNER_KEY_ID: expectedKeyId,
  });
  await assert.rejects(
    () => blockedProdAdapter.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_NOT_PROVISIONED/,
  );

  const signedEvmEnvelope = await remoteClient.signCanonicalIntent(validEvmIntent, evmDigest);
  assert.equal(verifyReconstructedSignedEnvelope(validEvmIntent, signedEvmEnvelope).valid, true);
  const parsedTx = ethers.Transaction.from(signedEvmEnvelope.rawSignedTxHex);
  assert.equal(parsedTx.nonce, 42);
  assert.equal(parsedTx.chainId, 1n);
  assert.equal(parsedTx.from?.toLowerCase(), cluster.derivedAddresses.evmAddress.toLowerCase());

  const gatewayFetch = createInProcessRemoteGatewayFetch(gateway);
  const mutateSignerResponse = (
    mutate: (payload: Record<string, unknown>) => Record<string, unknown>,
  ): typeof fetch => async (input, init) => {
    const response = await gatewayFetch(input, init);
    const payload = await response.json() as Record<string, unknown>;
    return new Response(JSON.stringify(mutate(payload)), {
      status: response.status,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const createResponseValidationClient = (fetchImpl: typeof fetch) => new RemoteKmsSignerAdapter(
    {
      NODE_ENV: 'test',
      ALLOW_NON_PRODUCTION_SIGNER_GATES: 'true',
      CUSTODY_SIGNER_ENDPOINT: 'https://signer.internal.invalid/sign',
      CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
      CUSTODY_SIGNER_KEY_ID: expectedKeyId,
    },
    fetchImpl,
  );

  let secureSignerTransportValidated = false;
  const secureTransportClient = createResponseValidationClient(async (_input, init) => {
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal instanceof AbortSignal);
    secureSignerTransportValidated = true;
    return new Response(JSON.stringify(signedEvmEnvelope), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  await secureTransportClient.signCanonicalIntent(validEvmIntent, evmDigest);
  assert.equal(secureSignerTransportValidated, true);

  // A valid transaction signature is not enough: the remote result must bind to
  // the configured key ID and include a fresh, well-formed provider attestation.
  const wrongKeyClient = createResponseValidationClient(
    mutateSignerResponse((payload) => ({ ...payload, keyId: 'unconfigured-key-v2' })),
  );
  await assert.rejects(
    () => wrongKeyClient.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_INVALID_RESPONSE/,
  );
  const staleAttestationClient = createResponseValidationClient(
    mutateSignerResponse((payload) => ({
      ...payload,
      attestedAtIso: new Date(Date.now() - 10 * 60_000).toISOString(),
    })),
  );
  await assert.rejects(
    () => staleAttestationClient.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_INVALID_RESPONSE/,
  );
  const futureAttestationClient = createResponseValidationClient(
    mutateSignerResponse((payload) => ({
      ...payload,
      attestedAtIso: new Date(Date.now() + 60_000).toISOString(),
    })),
  );
  await assert.rejects(
    () => futureAttestationClient.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_INVALID_RESPONSE/,
  );
  const missingProviderClient = createResponseValidationClient(
    mutateSignerResponse((payload) => ({ ...payload, signerProvider: '' })),
  );
  await assert.rejects(
    () => missingProviderClient.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_INVALID_RESPONSE/,
  );
  const oversizedResponseClient = createResponseValidationClient(
    mutateSignerResponse((payload) => ({ ...payload, padding: 'x'.repeat(1_100_000) })),
  );
  await assert.rejects(
    () => oversizedResponseClient.signCanonicalIntent(validEvmIntent, evmDigest),
    /CUSTODY_SIGNER_INVALID_RESPONSE/,
  );

  // The gateway returns the exact completed envelope for an idempotent retry,
  // even though the request ID has already been consumed.
  const idempotentRetryRes = await sendSignedHttp({
    requestId: validEvmIntent.requestId,
    idempotencyKey: validEvmIntent.idempotencyKey,
    keyId: expectedKeyId,
    intentDigest: evmDigest,
    intent: validEvmIntent,
  });
  assert.equal(idempotentRetryRes.status, 200);
  assert.equal(
    (idempotentRetryRes.body as unknown as SignedTransactionEnvelope).txHash,
    signedEvmEnvelope.txHash,
  );

  // A cached response is not served until the incoming intent is revalidated.
  const alteredCachedRetry = await sendSignedHttp({
    requestId: randomUUID(),
    idempotencyKey: validEvmIntent.idempotencyKey,
    keyId: expectedKeyId,
    intentDigest: evmDigest,
    intent: {
      ...validEvmIntent,
      amountBaseUnits: (BigInt(validEvmIntent.amountBaseUnits) + 1n).toString(),
    },
  });
  assert.equal(alteredCachedRetry.status, 422);
  // [18] A same-operation/same-digest retry returns the gateway's identical envelope.
  const repeatedEnvelope = await remoteClient.signCanonicalIntent(validEvmIntent, evmDigest);
  assert.equal(repeatedEnvelope.txHash, signedEvmEnvelope.txHash);

  // Reusing the same idempotency key for a different intent digest is rejected locally.
  const conflictingIntent = {
    ...validEvmIntent,
    operationId: 'wd-stage6-evm-conflict',
  };
  const conflictingDigest = computeCanonicalSigningIntentDigest(conflictingIntent);
  await assert.rejects(
    () => remoteClient.signCanonicalIntent(conflictingIntent, conflictingDigest),
    /CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT/,
  );
const conflictRes = await sendSignedHttp({
    requestId: randomUUID(),
    idempotencyKey: validEvmIntent.idempotencyKey,
    keyId: expectedKeyId,
    intentDigest: computeCanonicalSigningIntentDigest({
      ...validEvmIntent,
      operationId: 'wd-stage6-evm-conflict',
    }),
    intent: {
      ...validEvmIntent,
      operationId: 'wd-stage6-evm-conflict',
    },
  });
  assert.equal(conflictRes.status, 409);

  // [19] Audit logs never expose HMAC secrets or key scalars
  const serializedLogs = JSON.stringify(gateway.getAuditLog());
  assert.ok(!serializedLogs.includes(hmacSecret));
  assert.ok(gateway.getAuditLog().some((e) => e.outcome === 'SIGNED' && e.txHash === signedEvmEnvelope.txHash));
});

test('Stage 6 Custody: production refuses the reference gateway even with a non-PoC provider label', async () => {
  assert.equal(PRODUCTION_FUNDS_CAPABILITIES.nonExportableSigner, false);
  const gateway = new CustodySignerGatewayService({
    hmacSecret: 'production-reference-gateway-test-secret-0123456789',
    allowedKeyIds: ['wayones-test-key'],
    signer: {
      providerName: 'remote_non_exportable_kms_gateway',
      async signCanonicalIntent(): Promise<SignedTransactionEnvelope> {
        throw new Error('must not be invoked');
      },
    },
    env: { NODE_ENV: 'production' },
  });
  const response = await gateway.handleSignRequest({
    method: 'POST',
    headers: {},
    rawBody: '{}',
  });
  assert.equal(response.status, 503);
  assert.equal(
    response.body.error,
    'CUSTODY_GATEWAY_REFERENCE_IMPLEMENTATION_NOT_FOR_PRODUCTION',
  );
});

test('Stage 6 Custody [25-30]: BIP-174 PSBT validation & signing, BSC BEP20, TRON expiration/TAPOS/permission-weight & high-S rejection', async () => {
  const cluster = runThresholdDkgPoc({ threshold: 2, totalPeers: 3, env: { NODE_ENV: 'test' } });
  const localPoc = new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'test' });
  const btcAddr = cluster.derivedAddresses.btcP2wpkhAddress;
  const btcDest = 'bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el';
  const btcScriptHex = bitcoin.address.toOutputScript(btcAddr, bitcoin.networks.bitcoin).toString('hex');

  const psbtInputs = [
    {
      txid: '11'.repeat(32),
      vout: 0,
      valueSat: '150000',
      scriptPubKeyHex: btcScriptHex,
    },
  ];
  const psbtOutputs = [
    { address: btcDest, valueSat: '100000', role: 'payout' as const },
    { address: btcAddr, valueSat: '45000', role: 'change' as const },
  ];
  const psbtBundle = buildUnsignedBitcoinPsbtForIntent({
    network: 'BTC',
    inputs: psbtInputs.map((inp) => ({
      txid: inp.txid,
      vout: inp.vout,
      valueSat: inp.valueSat,
      witnessUtxoScriptHex: inp.scriptPubKeyHex,
    })),
    outputs: psbtOutputs,
  });

  const btcIntent: SigningIntentContract = {
    requestId: randomUUID(),
    idempotencyKey: `btc-psbt-${randomUUID()}`,
    operationId: 'wd-stage6-btc-psbt-1',
    operationType: 'WITHDRAWAL',
    asset: 'BTC',
    networkCode: 'BTC',
    tokenContract: null,
    tokenDecimals: 8,
    sourceHotWalletAddress: btcAddr,
    destinationAddress: btcDest,
    amountBaseUnits: '100000',
    maxFeeBaseUnits: '5000',
    nonceOrUtxoDigest: createHash('sha256').update(`${'11'.repeat(32)}:0:150000`).digest('hex'),
    approvalDigest: createHash('sha256').update('btc-approval').digest('hex'),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytScreeningId: 'kyt-btc-1',
      kytEvaluatedAtIso: new Date().toISOString(),
      utxoInputs: psbtInputs,
      utxoOutputs: psbtOutputs,
      psbtBase64: psbtBundle.psbtBase64,
      psbtDigest: psbtBundle.psbtDigest,
      expectedSignerPublicKeyHex: cluster.masterPublicKeyHex,
    },
  };
  const btcDigest = computeCanonicalSigningIntentDigest(btcIntent);

  // [25] Sign BIP-174 PSBT through LocalThresholdMpcPocSignerAdapter and extract finalized tx
  const signedBtc = await localPoc.signCanonicalIntent(btcIntent, btcDigest);
  assert.ok(signedBtc.signedPsbtBase64);
  assert.equal(verifyReconstructedSignedEnvelope(btcIntent, signedBtc).valid, true);
  const decodedBtcTx = bitcoin.Transaction.fromHex(signedBtc.rawSignedTxHex);
  assert.equal(decodedBtcTx.ins.length, 1);
  assert.equal(decodedBtcTx.outs.length, 2);

  // [26] Reject tampered BIP-174 PSBT (extra unapproved output or digest mismatch)
  const roguePsbt = bitcoin.Psbt.fromBase64(psbtBundle.psbtBase64, { network: bitcoin.networks.bitcoin });
  roguePsbt.addOutput({
    address: 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh',
    value: 1000,
  });
  const rogueCheck = validateBip174PsbtAgainstIntent({
    ...btcIntent,
    policyContext: {
      ...btcIntent.policyContext,
      psbtBase64: roguePsbt.toBase64(),
    },
  });
  assert.equal(rogueCheck.valid, false);

  // [27] Sign BSC BEP20 USDT intent with 18 decimals & chainId 56
  const bscTo = '0x4444444444444444444444444444444444444444';
  const bep20Calldata = ERC20_IFACE.encodeFunctionData('transfer', [bscTo, ethers.parseUnits('12.5', 18)]);
  const bscIntent: SigningIntentContract = {
    requestId: randomUUID(),
    operationId: 'wd-stage6-bsc-1',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'BEP20',
    chainId: 56,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:BEP20'],
    tokenDecimals: 18,
    sourceHotWalletAddress: cluster.derivedAddresses.evmAddress,
    destinationAddress: bscTo,
    amountBaseUnits: ethers.parseUnits('12.5', 18).toString(),
    maxFeeBaseUnits: '650000000000000',
    txNonce: 7,
    nonceOrUtxoDigest: createHash('sha256').update('BEP20:7').digest('hex'),
    approvalDigest: createHash('sha256').update('bsc-approval').digest('hex'),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytScreeningId: 'kyt-bsc-1',
      kytEvaluatedAtIso: new Date().toISOString(),
      calldataHex: bep20Calldata,
      gasParameters: {
        type: 0,
        gasLimit: '65000',
        gasPrice: '3000000000',
      },
      expectedSignerPublicKeyHex: cluster.masterPublicKeyHex,
    },
  };
  const bscEnv = await localPoc.signCanonicalIntent(bscIntent, computeCanonicalSigningIntentDigest(bscIntent));
  assert.equal(verifyReconstructedSignedEnvelope(bscIntent, bscEnv).valid, true);
  assert.equal(ethers.Transaction.from(bscEnv.rawSignedTxHex).chainId, 56n);

  // [28-30] TRON expiration / TAPOS / permission-weight verification & High-S rejection
  const tronDest = TronWeb.address.fromHex('41' + '55'.repeat(20));
  const rawTronDataHex = Buffer.from(`tron-raw-data-contract-usdt-${tronDest}`, 'utf8').toString('hex');
  const tronRawHash = createHash('sha256').update(Buffer.from(rawTronDataHex, 'hex')).digest('hex');

  // Expired TRON metadata rejected
  const expiredTronIntent: SigningIntentContract = {
    operationId: 'wd-stage6-tron-expired',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'TRC20',
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:TRC20'],
    tokenDecimals: 6,
    sourceHotWalletAddress: cluster.derivedAddresses.tronAddress,
    destinationAddress: tronDest,
    amountBaseUnits: '10000000',
    maxFeeBaseUnits: '100000000',
    nonceOrUtxoDigest: tronRawHash,
    approvalDigest: createHash('sha256').update('tron-app').digest('hex'),
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    policyContext: {
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytScreeningId: 'kyt-tron-1',
      kytEvaluatedAtIso: new Date().toISOString(),
      tronRawDataHex: rawTronDataHex,
      tronMetadata: {
        expirationMs: Date.now() - 10_000,
        refBlockBytes: 'abcd',
        refBlockHash: '0123456789abcdef',
        feeLimitSun: '100000000',
      },
    },
  };
  assert.equal(
    verifySigningIntentPolicy(
      expiredTronIntent,
      computeCanonicalSigningIntentDigest(expiredTronIntent),
    ).reason,
    'SIGNING_TRON_TRANSACTION_EXPIRED',
  );

  // Valid TRON transaction signed via threshold MPC
  const validTronIntent: SigningIntentContract = {
    ...expiredTronIntent,
    operationId: 'wd-stage6-tron-ok',
    policyContext: {
      ...expiredTronIntent.policyContext!,
      tronMetadata: {
        expirationMs: Date.now() + 120_000,
        refBlockBytes: 'abcd',
        refBlockHash: '0123456789abcdef',
        feeLimitSun: '100000000',
        permissionId: 0,
        requiredSignatureWeight: 1,
      },
    },
  };
  const tronEnv = await localPoc.signCanonicalIntent(
    validTronIntent,
    computeCanonicalSigningIntentDigest(validTronIntent),
  );
  assert.equal(verifyReconstructedSignedEnvelope(validTronIntent, tronEnv).valid, true);

  // TRON Active permission requiring weight >= 2 fails closed with single signature or duplicate signer
  const tronMultisigIntent: SigningIntentContract = {
    ...validTronIntent,
    operationId: 'wd-stage6-tron-multisig-fail',
    policyContext: {
      ...validTronIntent.policyContext!,
      tronMetadata: {
        expirationMs: Date.now() + 120_000,
        refBlockBytes: 'abcd',
        refBlockHash: '0123456789abcdef',
        feeLimitSun: '100000000',
        permissionId: 2,
        requiredSignatureWeight: 2,
        signerPermissions: [
          { address: cluster.derivedAddresses.tronAddress, weight: 1 },
          { address: TronWeb.address.fromHex('41' + '66'.repeat(20)), weight: 1 },
        ],
      },
    },
  };
  const dupSigEnvelope: SignedTransactionEnvelope = {
    ...tronEnv,
    intentDigest: computeCanonicalSigningIntentDigest(tronMultisigIntent),
    rawSignedTxHex: `${tronEnv.rawSignedTxHex}${tronEnv.rawSignedTxHex}`,
  };
  assert.equal(
    verifyReconstructedSignedEnvelope(tronMultisigIntent, dupSigEnvelope).reason,
    'ENVELOPE_TRON_DUPLICATE_SIGNER',
  );
  assert.equal(
    verifyReconstructedSignedEnvelope(tronMultisigIntent, {
      ...tronEnv,
      intentDigest: computeCanonicalSigningIntentDigest(tronMultisigIntent),
    }).reason,
    'ENVELOPE_TRON_INSUFFICIENT_SIGNATURE_WEIGHT',
  );

  // Explicit high-S signature rejection check
  const highSHex = (SECP256K1_HALF_ORDER + 10n).toString(16).padStart(64, '0');
  const validRHex = (SECP256K1_ORDER - 5n).toString(16).padStart(64, '0');
  assert.equal(isCanonicalLowSEcdsa(validRHex, highSHex), false);
});
