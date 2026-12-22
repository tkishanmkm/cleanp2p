import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import Module from 'node:module';
import type { SupabaseClient } from '@supabase/supabase-js';

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return origLoad.call(this, request, parent, isMain);
};
import {
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  RemoteKmsSignerAdapter,
  type SigningIntentContract,
} from '../src/lib/custody/non-exportable-signer';
import { CustodySignerGatewayService, createInProcessRemoteGatewayFetch } from '../src/lib/custody/mpc-signer-service';
import {
  deriveEd25519PublicKeyHex,
  signPolicyAuthorizationPayload,
  type PolicyAuthorizationPayload,
  type SignedPolicyAuthorization,
} from '../src/lib/custody/policy-authorization-attestor';
import {
  LocalThresholdMpcPocSignerAdapter,
  runThresholdDkgPoc,
} from '../src/lib/custody/threshold-mpc-poc';

function createInMemorySupabaseSignerRpcMock(opts: { ready?: boolean; bindingReady?: boolean; replayKytCurrent?: boolean } = {}) {
  const opsByIdem = new Map<string, any>();
  const opsById = new Map<string, any>();
  const usedAttestations = new Map<string, string>();
  const auditEvents: any[] = [];
  const rpcCalls: string[] = [];
  let retiredCalls = 0;
  let rowSeq = 1;
  const readyFlag = opts.ready ?? true;
  const bindingReadyFlag = opts.bindingReady ?? true;
  let replayKytCurrentFlag = opts.replayKytCurrent ?? true;

  const client = {
    async rpc(fn: string, args: Record<string, any>) {
      rpcCalls.push(fn);
      if (fn === 'retire_interrupted_custody_signer_operations') {
        retiredCalls += 1;
        let retired = 0;
        const nowMs = Date.now();
        for (const row of opsById.values()) {
          if (
            (row.status === 'RESERVED' || row.status === 'SIGNING') &&
            row.expires_at &&
            Date.parse(row.expires_at) <= nowMs &&
            (!args.p_operation_id || row.operation_id === args.p_operation_id)
          ) {
            row.status = 'EXPIRED';
            auditEvents.push({ event_type: 'EXPIRED', row_id: row.id });
            retired += 1;
          }
        }
        return { data: retired, error: null };
      }
      if (fn === 'check_custody_signer_durable_state_ready') {
        if (!readyFlag) {
          return { data: { ready: false, reason: 'SCHEMA_MISSING' }, error: null };
        }
        return { data: { ready: true, version: '20261219110000' }, error: null };
      }
      if (fn === 'check_custody_signer_withdrawal_kyt_binding_ready') {
        return { data: { ready: bindingReadyFlag, trigger: bindingReadyFlag, function: bindingReadyFlag }, error: null };
      }
      if (fn === 'assert_custody_signer_replay_kyt_current') {
        return { data: replayKytCurrentFlag, error: null };
      }

      if (fn === 'reserve_custody_signer_operation' || fn === 'reserve_custody_signer_operation_v2') {
        const idem = String(args.p_idempotency_key || '');
        const digest = String(args.p_intent_digest || '').toLowerCase();
        const attId = args.p_attestation_id ? String(args.p_attestation_id) : null;
        const existing = opsByIdem.get(idem);
        if (existing) {
          if (existing.intent_digest !== digest) {
            return { data: null, error: { message: 'CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT' } };
          }
          if (existing.status === 'RESERVED' || existing.status === 'SIGNING') {
            return { data: null, error: { message: 'CUSTODY_SIGNER_IN_FLIGHT' } };
          }
          if (existing.status === 'SIGNED') {
            auditEvents.push({ event_type: 'IDEMPOTENT_REPLAY', row_id: existing.id });
            return {
              data: {
                outcome: 'IDEMPOTENT_REPLAY',
                id: existing.id,
                status: existing.status,
                tx_hash: existing.tx_hash,
                signed_envelope_sha256: existing.signed_envelope_sha256,
                signing_session_id: existing.signing_session_id,
                participating_peers: existing.participating_peers,
              },
              error: null,
            };
          }
        }
        if (attId && usedAttestations.has(attId)) {
          return { data: null, error: { message: 'CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED' } };
        }
        const rowId = `00000000-0000-4000-8000-${String(rowSeq++).padStart(12, '0')}`;
        const row = {
          id: rowId,
          request_id: args.p_request_id,
          operation_id: args.p_operation_id,
          idempotency_key: idem,
          intent_digest: digest,
          attestation_id: attId,
          expires_at: args.p_expires_at,
          status: 'RESERVED',
          tx_hash: null,
          signed_envelope_sha256: null,
          signing_session_id: args.p_signing_session_id,
          participating_peers: [] as number[],
        };
        opsByIdem.set(idem, row);
        opsById.set(rowId, row);
        if (attId) usedAttestations.set(attId, rowId);
        auditEvents.push({ event_type: 'RESERVED', row_id: rowId });
        return {
          data: {
            outcome: 'RESERVED',
            id: rowId,
            status: 'RESERVED',
            kyt_screening_id: args.p_kyt_screening_ref,
          },
          error: null,
        };
      }
      if (fn === 'record_custody_signer_outcome') {
        const row = opsById.get(String(args.p_operation_row_id));
        if (!row) {
          return { data: null, error: { message: 'CUSTODY_SIGNER_OPERATION_NOT_FOUND' } };
        }
        row.status = args.p_status;
        row.tx_hash = args.p_tx_hash ?? row.tx_hash;
        row.signed_envelope_sha256 = args.p_signed_envelope_sha256 ?? row.signed_envelope_sha256;
        row.signing_session_id = args.p_signing_session_id ?? row.signing_session_id;
        row.participating_peers = args.p_participating_peers ?? row.participating_peers;
        auditEvents.push({ event_type: args.p_status, row_id: row.id });
        return { data: { id: row.id, status: row.status }, error: null };
      }
      return { data: null, error: { message: `UNEXPECTED_RPC:${fn}` } };
    },
  };

  return { client: client as unknown as SupabaseClient, auditEvents, opsById, rpcCalls, setReplayKytCurrent: (value: boolean) => { replayKytCurrentFlag = value; } };
}

function buildTestAttestation(params: {
  intent: SigningIntentContract;
  intentDigest: string;
  keyId: string;
  attestationId: string;
  attestorKeyId: string;
  attestorSeedHex: string;
  overrides?: Partial<PolicyAuthorizationPayload>;
}): SignedPolicyAuthorization {
  const now = Date.now();
  const payload: PolicyAuthorizationPayload = {
    version: 'wayones-policy-attestation-v1',
    attestationId: params.attestationId,
    keyId: params.keyId,
    operationId: params.intent.operationId,
    operationType: params.intent.operationType,
    initiatorUserId: params.intent.policyContext?.initiatorUserId ?? 'user-initiator-1',
    asset: params.intent.asset,
    networkCode: params.intent.networkCode,
    chainId: params.intent.chainId ?? null,
    tokenContract: params.intent.tokenContract ?? null,
    sourceHotWalletAddress: params.intent.sourceHotWalletAddress,
    destinationAddress: params.intent.destinationAddress,
    amountBaseUnits: params.intent.amountBaseUnits,
    maxFeeBaseUnits: params.intent.maxFeeBaseUnits,
    intentDigest: params.intentDigest,
    kytScreeningId: params.intent.policyContext?.kytScreeningId ?? '11111111-1111-4111-8111-111111111111',
    kytProviderName: 'publicaml',
    kytDecision: 'APPROVED',
    kytOutcome: 'APPROVED',
    kytEvaluatedAtIso: params.intent.policyContext?.kytEvaluatedAtIso ?? new Date(now).toISOString(),
    kytRawResponseSha256: createHash('sha256').update('publicaml-raw-row-1').digest('hex'),
    kytVerificationMode: 'SERVER_DB_VERIFIED',
    approvalsRequired: 1,
    approvedBy: [
      {
        approverId: 'admin-approver-1',
        role: 'super_admin',
        approvalRecordId: `apr-${params.attestationId}`,
        aal2SessionVerifiedAtIso: new Date(now - 20_000).toISOString(),
        approvalDigest: createHash('sha256').update(`apr-${params.attestationId}`).digest('hex'),
      },
    ],
    policyVersion: 'stage7-v1',
    issuedAtIso: new Date(now - 5_000).toISOString(),
    expiresAtIso: new Date(now + 5 * 60_000).toISOString(),
    ...(params.overrides ?? {}),
  };
  return signPolicyAuthorizationPayload(payload, params.attestorKeyId, params.attestorSeedHex);
}

test('RemoteKmsSignerAdapter enforces durable reservation, verifyReady, cryptographic attestation, and idempotent replay', async () => {
  const { SupabaseCustodySignerDurableStore } = await import('../src/lib/custody/durable-signer-store');
  const keyId = 'durable-test-k1';
  const attestorKeyId = 'attestor-test-1';
  const attestorSeedHex = randomBytes(32).toString('hex');
  const attestorPubHex = deriveEd25519PublicKeyHex(attestorSeedHex);

  const cluster = runThresholdDkgPoc({ clusterId: keyId, threshold: 2, totalPeers: 3 });
  const pocSigner = new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'test' });
  const hmacSecret = 'durable-test-hmac-secret-at-least-32-chars-long';

  const mock = createInMemorySupabaseSignerRpcMock({ ready: true });
  const durableStore = new SupabaseCustodySignerDurableStore(() => mock.client);

  const gwMock = createInMemorySupabaseSignerRpcMock({ ready: true });
  const gwDurableStore = new SupabaseCustodySignerDurableStore(() => gwMock.client);

  const gateway = new CustodySignerGatewayService({
    hmacSecret,
    allowedKeyIds: [keyId],
    signer: pocSigner,
    failInProductionIfNonProductionSigner: false,
    durableStore: gwDurableStore,
    trustedAttestorPubkeys: { [attestorKeyId]: attestorPubHex },
    env: { NODE_ENV: 'test', CUSTODY_REQUIRE_POLICY_ATTESTATION: 'true' },
  });
  const gatewayFetch = createInProcessRemoteGatewayFetch(gateway);

  const adapterEnv = {
    NODE_ENV: 'test',
    ALLOW_UNSAFE_TEST_PRODUCTION_FUNDS_CAPABILITY_OVERRIDE: '1',
    FORCE_RELEASE_NON_EXPORTABLE_SIGNER: 'true',
    CUSTODY_REQUIRE_DURABLE_STORE: 'true',
    CUSTODY_REQUIRE_POLICY_ATTESTATION: 'true',
    CUSTODY_SIGNER_ENDPOINT: 'https://signer.internal.wayones.invalid/sign',
    CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
    CUSTODY_SIGNER_KEY_ID: keyId,
  };

  const evmHot = cluster.derivedAddresses.evmAddress;
  const dest = '0x3333333333333333333333333333333333333333';
  const { ethers } = await import('ethers');
  const calldataHex = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer', [
    dest,
    5_000_000n,
  ]);
  const baseIntent: SigningIntentContract = {
    operationId: 'wd-durable-op-1',
    idempotencyKey: 'idem-durable-op-1',
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    tokenDecimals: 6,
    sourceHotWalletAddress: evmHot,
    destinationAddress: dest,
    amountBaseUnits: '5000000',
    maxFeeBaseUnits: '5000000000000000',
    txNonce: 5,
    nonceOrUtxoDigest: createHash('sha256').update('durable-nonce-5').digest('hex'),
    approvalDigest: createHash('sha256').update('durable-app-1').digest('hex'),
    expiresAtIso: new Date(Date.now() + 10 * 60_000).toISOString(),
    policyContext: {
      initiatorUserId: 'user-initiator-1',
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytScreeningId: '11111111-1111-4111-8111-111111111111',
      kytEvaluatedAtIso: new Date().toISOString(),
      calldataHex,
      gasParameters: {
        type: 2,
        gasLimit: '80000',
        maxFeePerGas: '20000000000',
        maxPriorityFeePerGas: '1500000000',
      },
    },
  };
  const digest = computeCanonicalSigningIntentDigest(baseIntent);
  const signedAtt = buildTestAttestation({
    intent: baseIntent,
    intentDigest: digest,
    keyId,
    attestationId: '11111111-aaaa-4aaa-8aaa-000000000001',
    attestorKeyId,
    attestorSeedHex,
  });
  const intent: SigningIntentContract = { ...baseIntent, policyAuthorization: signedAtt };

  // 1. Fail-closed when durable store missing while CUSTODY_REQUIRE_DURABLE_STORE=true
  const noStoreAdapter = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, undefined);
  await assert.rejects(() => noStoreAdapter.signCanonicalIntent(intent, digest), /CUSTODY_SIGNER_DURABLE_STORE_REQUIRED/);

  // 2. Fail-closed when DB verifyReady() returns ready=false
  const unreadyMock = createInMemorySupabaseSignerRpcMock({ ready: false });
  const unreadyStore = new SupabaseCustodySignerDurableStore(() => unreadyMock.client);
  const unreadyAdapter = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, unreadyStore);
  await assert.rejects(() => unreadyAdapter.signCanonicalIntent(intent, digest), /CUSTODY_SIGNER_DURABLE_STATE_NOT_READY/);

  // 3. Fail-closed when policyAuthorization is missing while CUSTODY_REQUIRE_POLICY_ATTESTATION=true
  const adapter1 = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, durableStore);
  await assert.rejects(
    () => adapter1.signCanonicalIntent(baseIntent, digest),
    /CUSTODY_SIGNER_POLICY_ATTESTATION_REQUIRED/,
  );

  // 4. Forged Ed25519 attestation rejected cleanly by gateway (422) and recorded REJECTED
  const forgedIntent: SigningIntentContract = {
    ...baseIntent,
    operationId: 'wd-forged-op',
    idempotencyKey: 'idem-forged-op',
    policyAuthorization: {
      ...signedAtt,
      payload: {
        ...signedAtt.payload,
        attestationId: '22222222-bbbb-4bbb-8bbb-000000000002',
      },
      signatureHex: 'aa'.repeat(64),
    },
  };
  const forgedDigest = computeCanonicalSigningIntentDigest(forgedIntent);
  await assert.rejects(
    () => adapter1.signCanonicalIntent(forgedIntent, forgedDigest),
    /CUSTODY_SIGNER_HTTP_ERROR_422/,
  );

  // 5. Valid cryptographic attestation succeeds and records RESERVED -> SIGNED
  const env1 = await adapter1.signCanonicalIntent(intent, digest);
  assert.ok(env1.txHash.startsWith('0x'));
  assert.ok(mock.rpcCalls.includes('reserve_custody_signer_operation_v2'));
  assert.equal(mock.rpcCalls.includes('reserve_custody_signer_operation'), false);
  assert.equal(mock.auditEvents.filter((e) => e.event_type === 'SIGNED').length, 1);

  // 6. Fresh adapter instance simulating worker restart reusing same idempotencyKey + gateway cache
  const adapter2 = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, durableStore);
  const env2 = await adapter2.signCanonicalIntent(intent, digest);
  assert.equal(env2.txHash, env1.txHash);
  assert.ok(mock.auditEvents.some((e) => e.event_type === 'IDEMPOTENT_REPLAY'));
  assert.equal(mock.rpcCalls.filter((name) => name === 'assert_custody_signer_replay_kyt_current').length, 1);
  mock.setReplayKytCurrent(false);
  const adapter3 = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, durableStore);
  await assert.rejects(
    () => adapter3.signCanonicalIntent(intent, digest),
    /CUSTODY_SIGNER_REPLAY_KYT_NOT_CURRENT/,
  );

  // 7. Reusing same attestationId under a different idempotencyKey/operation fails at DB layer
  const replayAttIntent: SigningIntentContract = {
    ...baseIntent,
    operationId: 'wd-replay-att-op',
    idempotencyKey: 'idem-replay-att-op',
    policyAuthorization: signedAtt,
  };
  await assert.rejects(
    () => adapter2.signCanonicalIntent(replayAttIntent, computeCanonicalSigningIntentDigest(replayAttIntent)),
    /CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED/,
  );

  // 8. Mutated intent with same idempotencyKey fails closed at DB reservation BEFORE remote fetch!
  const mutated: SigningIntentContract = { ...intent, txNonce: 6 };
  await assert.rejects(
    () => adapter2.signCanonicalIntent(mutated, computeCanonicalSigningIntentDigest(mutated)),
    /CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT/,
  );
});


test('RemoteKmsSignerAdapter fails closed when withdrawal KYT reservation guard is missing', async () => {
  const { SupabaseCustodySignerDurableStore } = await import('../src/lib/custody/durable-signer-store');
  const mock = createInMemorySupabaseSignerRpcMock({ bindingReady: false });
  const store = new SupabaseCustodySignerDurableStore(() => mock.client);
  await assert.rejects(
    () => store.verifyReady(),
    /CUSTODY_SIGNER_WITHDRAWAL_KYT_BINDING_NOT_READY/,
  );
  assert.deepEqual(mock.rpcCalls.slice(0, 2), [
    'check_custody_signer_durable_state_ready',
    'check_custody_signer_withdrawal_kyt_binding_ready',
  ]);
});
