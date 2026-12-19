import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
  deriveAddressesFromCompressedPubKey,
  LocalThresholdMpcPocSignerAdapter,
  runThresholdDkgPoc,
} from '../src/lib/custody/threshold-mpc-poc';

function createInMemorySupabaseSignerRpcMock() {
  const opsByIdem = new Map<string, any>();
  const opsById = new Map<string, any>();
  const auditEvents: any[] = [];
  let rowSeq = 1;

  const client = {
    async rpc(fn: string, args: Record<string, any>) {
      if (fn === 'reserve_custody_signer_operation') {
        const idem = String(args.p_idempotency_key || '');
        const digest = String(args.p_intent_digest || '').toLowerCase();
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
        const rowId = `00000000-0000-4000-8000-${String(rowSeq++).padStart(12, '0')}`;
        const row = {
          id: rowId,
          request_id: args.p_request_id,
          operation_id: args.p_operation_id,
          idempotency_key: idem,
          intent_digest: digest,
          status: 'RESERVED',
          tx_hash: null,
          signed_envelope_sha256: null,
          signing_session_id: args.p_signing_session_id,
          participating_peers: [] as number[],
        };
        opsByIdem.set(idem, row);
        opsById.set(rowId, row);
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

  return { client: client as unknown as SupabaseClient, auditEvents, opsById };
}

test('RemoteKmsSignerAdapter enforces durable reservation, outcome recording, and idempotent replay verification', async () => {
  const { SupabaseCustodySignerDurableStore } = await import('../src/lib/custody/durable-signer-store');
  const keyId = 'durable-test-k1';
  const cluster = runThresholdDkgPoc({ clusterId: keyId, threshold: 2, totalPeers: 3 });
  const pocSigner = new LocalThresholdMpcPocSignerAdapter(cluster, { NODE_ENV: 'test' });
  const hmacSecret = 'durable-test-hmac-secret-at-least-32-chars-long';

  const gateway = new CustodySignerGatewayService({
    hmacSecret,
    allowedKeyIds: [keyId],
    signer: pocSigner,
    failInProductionIfNonProductionSigner: false,
  });
  const gatewayFetch = createInProcessRemoteGatewayFetch(gateway);

  const mock = createInMemorySupabaseSignerRpcMock();
  const durableStore = new SupabaseCustodySignerDurableStore(() => mock.client);

  const adapterEnv = {
    NODE_ENV: 'test',
    ALLOW_UNSAFE_TEST_PRODUCTION_FUNDS_CAPABILITY_OVERRIDE: '1',
    FORCE_RELEASE_NON_EXPORTABLE_SIGNER: 'true',
    CUSTODY_SIGNER_ENDPOINT: 'https://signer.internal.wayones.invalid/sign',
    CUSTODY_SIGNER_HMAC_SECRET: hmacSecret,
    CUSTODY_SIGNER_KEY_ID: keyId,
  };

  const adapter1 = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, durableStore);
  const evmHot = cluster.derivedAddresses.evmAddress;
  const dest = '0x3333333333333333333333333333333333333333';
  const { ethers } = await import('ethers');
  const calldataHex = new ethers.Interface(['function transfer(address,uint256)']).encodeFunctionData('transfer', [
    dest,
    5_000_000n,
  ]);
  const intent: SigningIntentContract = {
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
  const digest = computeCanonicalSigningIntentDigest(intent);
  const env1 = await adapter1.signCanonicalIntent(intent, digest);
  assert.ok(env1.txHash.startsWith('0x'));
  assert.deepEqual(
    mock.auditEvents.map((e) => e.event_type),
    ['RESERVED', 'SIGNED'],
  );

  // Fresh adapter instance simulating worker restart reusing same idempotencyKey + gateway idempotency cache
  const adapter2 = new RemoteKmsSignerAdapter(adapterEnv, gatewayFetch, durableStore);
  const env2 = await adapter2.signCanonicalIntent(intent, digest);
  assert.equal(env2.txHash, env1.txHash);
  assert.deepEqual(
    mock.auditEvents.map((e) => e.event_type),
    ['RESERVED', 'SIGNED', 'IDEMPOTENT_REPLAY'],
  );

  // Mutated intent with same idempotencyKey must fail closed at DB reservation BEFORE remote fetch!
  const mutated: SigningIntentContract = { ...intent, txNonce: 6 };
  await assert.rejects(
    () => adapter2.signCanonicalIntent(mutated, computeCanonicalSigningIntentDigest(mutated)),
    /CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT/,
  );
});
