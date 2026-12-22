import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  CANONICAL_CHAIN_CONTRACTS,
  computeCanonicalSigningIntentDigest,
  type SigningIntentContract,
} from '../src/lib/custody/non-exportable-signer';
import {
  deriveEd25519PublicKeyHex,
  issueServerVerifiedPolicyAuthorization,
  normalizeChainAddressForKyt,
  verifySignedPolicyAuthorization,
} from '../src/lib/custody/policy-authorization-attestor';

const BASE_USER_ID = '11111111-1111-4111-8111-111111111111';
const BASE_OP_UUID = '22222222-2222-4222-8222-222222222222';
const BASE_KYT_UUID = '33333333-3333-4333-8333-333333333333';
const BASE_DEST_EVM = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01';
const BASE_SRC_EVM = '0x1111111111111111111111111111111111111111';

function createCleanKytRow(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    id: BASE_KYT_UUID,
    operation_type: 'withdrawal',
    operation_id: BASE_OP_UUID,
    user_id: BASE_USER_ID,
    direction: 'withdrawal',
    network_code: 'ERC20',
    asset_code: 'USDT',
    counterparty_addresses: [BASE_DEST_EVM.toLowerCase()],
    tx_hash: null,
    provider_name: 'publicaml',
    decision: 'APPROVED',
    screening_reference: 'pubaml-ref-clean-1',
    transaction_screening_reference: 'txref-clean-1',
    transaction_decision: 'allow',
    transaction_focus_address: BASE_DEST_EVM.toLowerCase(),
    evaluated_at: new Date(now - 30_000).toISOString(),
    canonical_outcome: 'APPROVED',
    policy_version: 'publicaml-kyt-2026-12-18',
    raw_response_sha256: createHash('sha256').update('raw-publicaml-json-payload-1').digest('hex'),
    risk_path_status: 'complete',
    warnings: [],
    partial_evidence: false,
    deprecated_endpoint_detected: false,
    participant_addresses: [BASE_DEST_EVM.toLowerCase()],
    token_contract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    expires_at: new Date(now + 10 * 60_000).toISOString(),
    ...overrides,
  };
}

function buildMockAttestorSupabase(opts: {
  kytRow?: Record<string, unknown> | null;
  dualThresholdUsd?: number;
  usdEquivalent?: number;
  approvals?: Array<{
    id: string;
    approverId: string;
    role: string;
    aal2VerifiedAtIso: string;
    approvalDigest: string;
    isSupport?: boolean;
    active?: boolean;
    revoked?: boolean;
    consumed?: boolean;
  }>;
  withdrawalPolicy?: Record<string, unknown>;
  atomicPolicy?: Record<string, unknown> | null;
  finalizeError?: string;
}) {
  const consumedIds = new Set<string>();
  const reservedIds = new Set<string>();
  const reservedById = new Map<string, string>();
  const durableAttestations = new Map<string, unknown>();
  const client = {
    from(table: string) {
      let row: Record<string, unknown> | null = null;
      if (table === 'onchain_withdrawals') {
        row = {
          id: BASE_OP_UUID,
          user_id: BASE_USER_ID,
          network: 'ERC20',
          to_address: BASE_DEST_EVM,
          amount: '25',
          asset_symbol: 'USDT',
          status: 'PENDING',
        };
      } else if (table === 'withdrawals') {
        row = {
          id: BASE_OP_UUID,
          user_id: BASE_USER_ID,
          network: 'ERC20',
          to_address: BASE_DEST_EVM,
          amount: '25',
          asset_symbol: 'USDT',
          usd_equivalent: opts.usdEquivalent ?? 100,
          status: 'queued',
        };
      } else if (table !== 'onchain_kyt_screenings') {
        throw new Error('UNEXPECTED_ATTESTOR_TABLE:' + table);
      }
      return {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: row, error: null }),
        or() { return this; },
        order() { return this; },
        limit: async () => ({
          data: opts.kytRow ? [opts.kytRow] : [],
          error: null,
        }),
      };
    },
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn === 'load_authoritative_custody_withdrawal_limits') {
        return {
          data: {
            maxSingleWithdrawalUsd: 4000,
            dailyWithdrawalLimitUsd: 10000,
            approvalThresholdUsd: opts.dualThresholdUsd ?? 2000,
            withdrawalsEnabled: true,
            globalKillSwitchActive: false,
            preventWithdrawals: false,
            emergencyMode: false,
            rolling24hUsd: 0,
            ...(opts.withdrawalPolicy ?? {}),
          },
          error: null,
        };
      }
      if (fn === 'get_authoritative_custody_policy_attestation') {
        return { data: durableAttestations.get(String(args.p_attestation_id)) ?? null, error: null };
      }
      if (fn === 'finalize_authoritative_custody_approval_reservation') {
        const attestationId = String(args.p_attestation_id);
        if (opts.finalizeError && opts.finalizeError !== 'COMMIT_ACK_LOST') {
          return { data: null, error: { message: opts.finalizeError } };
        }
        const selectedIds = [...reservedIds].filter((id) => reservedById.get(id) === attestationId);
        if (selectedIds.length !== Number(args.p_required_approvals)) {
          return { data: false, error: null };
        }
        const durable = {
          payload: args.p_payload,
          attestorKeyId: args.p_attestor_key_id,
          signatureHex: args.p_signature_hex,
        };
        durableAttestations.set(attestationId, durable);
        for (const id of selectedIds) {
          reservedIds.delete(id);
          reservedById.delete(id);
          consumedIds.add(id);
        }
        if (opts.finalizeError === 'COMMIT_ACK_LOST') {
          return { data: null, error: { message: 'simulated-commit-ack-lost' } };
        }
        return { data: true, error: null };
      }
      assert.equal(fn, 'consume_authoritative_custody_approvals');
      const threshold = opts.dualThresholdUsd ?? 2000;
      const usd = typeof args.p_usd_amount === 'number' ? args.p_usd_amount : 0;
      const required = usd >= threshold ? 2 : 1;

      const eligible = [];
      for (const a of opts.approvals ?? []) {
        if (a.isSupport || a.active === false || a.revoked || a.consumed || consumedIds.has(a.id) || reservedIds.has(a.id)) {
          continue;
        }
        if (args.p_initiator_user_id && a.approverId === args.p_initiator_user_id) {
          continue;
        }
        eligible.push(a);
      }

      if (eligible.length < required) {
        return {
          data: null,
          error: {
            message: `POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_${required}_matched_${eligible.length}`,
          },
        };
      }

      const selected = eligible.slice(0, required);
      for (const a of selected) {
        reservedIds.add(a.id);
        reservedById.set(a.id, String(args.p_attestation_id));
      }
      return {
        data: {
          approvalsRequired: required,
          approvedBy: selected.map((a) => ({
            approverId: a.approverId,
            role: a.role,
            approvalRecordId: a.id,
            aal2SessionVerifiedAtIso: a.aal2VerifiedAtIso,
            approvalDigest: a.approvalDigest,
          })),
          withdrawalPolicySnapshot: opts.atomicPolicy === undefined ? {
            maxSingleWithdrawalUsd: 4000,
            dailyWithdrawalLimitUsd: 10000,
            rolling24hBeforeUsd: 0,
            withdrawalUsd: opts.usdEquivalent ?? 100,
            withdrawalsEnabled: true,
            globalKillSwitchActive: false,
            preventWithdrawals: false,
            emergencyMode: false,
          } : opts.atomicPolicy,
        },
        error: null,
      };
    },
    getApprovalState() {
      return { reserved: reservedIds.size, consumed: consumedIds.size };
    },
  };
  return client as unknown as SupabaseClient & { getApprovalState(): { reserved: number; consumed: number } };
}

function buildIntent(overrides: Partial<SigningIntentContract> = {}, ctxOverrides: Record<string, unknown> = {}): SigningIntentContract {
  const now = Date.now();
  return {
    operationId: BASE_OP_UUID,
    operationType: 'WITHDRAWAL',
    asset: 'USDT',
    networkCode: 'ERC20',
    chainId: 1,
    tokenContract: CANONICAL_CHAIN_CONTRACTS['USDT:ERC20'],
    tokenDecimals: 6,
    sourceHotWalletAddress: BASE_SRC_EVM,
    destinationAddress: BASE_DEST_EVM,
    amountBaseUnits: '25000000',
    maxFeeBaseUnits: '5000000000000000',
    txNonce: 10,
    nonceOrUtxoDigest: createHash('sha256').update('nonce-10').digest('hex'),
    approvalDigest: createHash('sha256').update('intent-app-digest').digest('hex'),
    expiresAtIso: new Date(now + 10 * 60_000).toISOString(),
    policyContext: {
      initiatorUserId: BASE_USER_ID,
      usdAmount: 100,
      kytScreeningId: BASE_KYT_UUID,
      kytDecision: 'APPROVED',
      kytOutcome: 'APPROVED',
      kytEvaluatedAtIso: new Date(now - 30_000).toISOString(),
      // Spoofed caller-supplied approval claim MUST be ignored!
      approvals: [
        {
          approverId: 'spoofed-caller-admin',
          role: 'super_admin',
          totpVerified: true,
          approvedAtIso: new Date(now).toISOString(),
          approvalSignatureDigest: 'aa'.repeat(32),
        },
      ],
      ...ctxOverrides,
    },
    ...overrides,
  };
}

test('Priority 1: attestor ignores caller-supplied approvals, enforces DB policy thresholds & rejects unapproved/revoked/support/self approvals', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const pubHex = deriveEd25519PublicKeyHex(seedHex);
  const now = Date.now();

  const intentBelowDual = buildIntent();
  const digestBelow = computeCanonicalSigningIntentDigest(intentBelowDual);

  // 1. Even with caller-supplied spoofed approvals & totpVerified=true on intent, empty DB approvals fail closed!
  await assert.rejects(
    () =>
      issueServerVerifiedPolicyAuthorization({
        supabaseClient: buildMockAttestorSupabase({ kytRow: createCleanKytRow(), approvals: [] }),
        intent: intentBelowDual,
        intentDigest: digestBelow,
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
    /POLICY_ATTESTOR_APPROVALS_UNAVAILABLE/,
  );

  // 2. Support admin / self-approver / revoked approval in DB cannot satisfy approval count!
  await assert.rejects(
    () =>
      issueServerVerifiedPolicyAuthorization({
        supabaseClient: buildMockAttestorSupabase({
          kytRow: createCleanKytRow(),
          approvals: [
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
              approverId: BASE_USER_ID, // initiator = self-approval
              role: 'admin',
              aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
              approvalDigest: '11'.repeat(32),
            },
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
              approverId: '99999999-9999-4999-8999-000000000002',
              role: 'support_admin',
              isSupport: true,
              aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
              approvalDigest: '22'.repeat(32),
            },
            {
              id: 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003',
              approverId: '99999999-9999-4999-8999-000000000003',
              role: 'admin',
              revoked: true,
              aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
              approvalDigest: '33'.repeat(32),
            },
          ],
        }),
        intent: intentBelowDual,
        intentDigest: digestBelow,
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
    /AUTHORITATIVE_APPROVALS_INSUFFICIENT/,
  );

  // 3. Valid single DB admin succeeds below threshold ($100 < $2000) and binds ONLY DB-verified admin ID (never spoofed caller ID!)
  const dbWithOneAdmin = buildMockAttestorSupabase({
    kytRow: createCleanKytRow(),
    dualThresholdUsd: 2000,
    approvals: [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
        approverId: '88888888-8888-4888-8888-000000000001',
        role: 'super_admin',
        aal2VerifiedAtIso: new Date(now - 10_000).toISOString(),
        approvalDigest: '44'.repeat(32),
      },
    ],
  });
  const issued = await issueServerVerifiedPolicyAuthorization({
    supabaseClient: dbWithOneAdmin,
    intent: intentBelowDual,
    intentDigest: digestBelow,
    keyId: 'k1',
    attestorKeyId: 'att-k1',
    attestorPrivateKeyHex: seedHex,
  });
  assert.equal(issued.payload.approvalsRequired, 1);
  assert.equal(issued.payload.approvedBy.length, 1);
  assert.equal(issued.payload.approvedBy[0].approverId, '88888888-8888-4888-8888-000000000001');
  assert.equal(verifySignedPolicyAuthorization({
    authorization: issued,
    intent: intentBelowDual,
    expectedIntentDigest: digestBelow,
    expectedKeyId: 'k1',
    trustedAttestorPubkeys: { 'att-k1': pubHex },
  }).valid, true);

  // 4. Reusing consumed approval fails closed!
  await assert.rejects(
    () =>
      issueServerVerifiedPolicyAuthorization({
        supabaseClient: dbWithOneAdmin,
        intent: intentBelowDual,
        intentDigest: digestBelow,
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
    /AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_1_matched_0/,
  );

  // 5. High-value withdrawal ($3500 >= $2000) with only 1 DB admin fails; succeeds with 2 distinct admins!
  const highValueIntent = buildIntent({}, { usdAmount: 3500 });
  const highDigest = computeCanonicalSigningIntentDigest(highValueIntent);
  await assert.rejects(
    () =>
      issueServerVerifiedPolicyAuthorization({
        supabaseClient: buildMockAttestorSupabase({
          kytRow: createCleanKytRow(),
          dualThresholdUsd: 2000,
          usdEquivalent: 3500,
          approvals: [
            {
              id: 'cccccccc-cccc-4ccc-8ccc-000000000001',
              approverId: '88888888-8888-4888-8888-000000000001',
              role: 'admin',
              aal2VerifiedAtIso: new Date(now - 10_000).toISOString(),
              approvalDigest: '55'.repeat(32),
            },
          ],
        }),
        intent: highValueIntent,
        intentDigest: highDigest,
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
    /AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_2_matched_1/,
  );
});

test('Priority 2: attestor fails closed on every KYT mismatch (dest, focus, net, asset, contract, user, op, partial, deprecated, missing raw sha256)', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const now = Date.now();
  const baseIntent = buildIntent();
  const baseDigest = computeCanonicalSigningIntentDigest(baseIntent);

  const validApproval = [
    {
      id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
      approverId: '88888888-8888-4888-8888-000000000001',
      role: 'super_admin',
      aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
      approvalDigest: '66'.repeat(32),
    },
  ];

  const badKytCases: Array<{ name: string; rowPatch: Record<string, unknown>; errRegex: RegExp }> = [
    {
      name: 'wrong destination counterparty',
      rowPatch: {
        counterparty_addresses: ['0x9999999999999999999999999999999999999999'],
        transaction_focus_address: '0x9999999999999999999999999999999999999999',
      },
      errRegex: /POLICY_ATTESTOR_KYT_RECIPIENT_MISMATCH/,
    },
    {
      name: 'wrong transaction focus address',
      rowPatch: { transaction_focus_address: '0x9999999999999999999999999999999999999999' },
      errRegex: /POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISMATCH/,
    },
    {
      name: 'wrong network_code',
      rowPatch: { network_code: 'BEP20' },
      errRegex: /POLICY_ATTESTOR_KYT_NETWORK_MISMATCH/,
    },
    {
      name: 'wrong asset_code',
      rowPatch: { asset_code: 'ETH' },
      errRegex: /POLICY_ATTESTOR_KYT_ASSET_MISMATCH/,
    },
    {
      name: 'wrong token_contract',
      rowPatch: { token_contract: '0x000000000000000000000000000000000000dead' },
      errRegex: /POLICY_ATTESTOR_KYT_CONTRACT_MISMATCH/,
    },
    {
      name: 'wrong user_id',
      rowPatch: { user_id: '77777777-7777-4777-8777-777777777777' },
      errRegex: /POLICY_ATTESTOR_KYT_USER_MISMATCH/,
    },
    {
      name: 'wrong operation_id',
      rowPatch: { operation_id: '66666666-6666-4666-8666-666666666666' },
      errRegex: /POLICY_ATTESTOR_KYT_OPERATION_MISMATCH/,
    },
    {
      name: 'wrong direction (deposit instead of withdrawal)',
      rowPatch: { operation_type: 'deposit', direction: 'deposit' },
      errRegex: /POLICY_ATTESTOR_KYT_DIRECTION_MISMATCH/,
    },
    {
      name: 'missing raw_response_sha256 (NO synthetic hash allowed)',
      rowPatch: { raw_response_sha256: null },
      errRegex: /POLICY_ATTESTOR_KYT_RAW_HASH_MISSING/,
    },
    {
      name: 'partial_evidence = true',
      rowPatch: { partial_evidence: true },
      errRegex: /POLICY_ATTESTOR_KYT_PARTIAL_EVIDENCE/,
    },
    {
      name: 'deprecated_endpoint_detected = true',
      rowPatch: { deprecated_endpoint_detected: true },
      errRegex: /POLICY_ATTESTOR_KYT_DEPRECATED_ENDPOINT/,
    },
    {
      name: 'bad risk_path_status',
      rowPatch: { risk_path_status: 'broken' },
      errRegex: /POLICY_ATTESTOR_KYT_RISK_PATH_INVALID/,
    },
    {
      name: 'transaction_decision review',
      rowPatch: { transaction_decision: 'review' },
      errRegex: /POLICY_ATTESTOR_KYT_TX_DECISION_NOT_ALLOWED/,
    },
    {
      name: 'missing transaction screening reference',
      rowPatch: { transaction_screening_reference: null },
      errRegex: /POLICY_ATTESTOR_KYT_TX_DECISION_NOT_ALLOWED/,
    },
    {
      name: 'missing transaction focus address',
      rowPatch: { transaction_focus_address: null },
      errRegex: /POLICY_ATTESTOR_KYT_FOCUS_ADDRESS_MISSING/,
    },
    {
      name: 'missing risk path completeness',
      rowPatch: { risk_path_status: null },
      errRegex: /POLICY_ATTESTOR_KYT_RISK_PATH_INVALID/,
    },
    {
      name: 'empty transaction participants',
      rowPatch: { participant_addresses: [] },
      errRegex: /POLICY_ATTESTOR_KYT_PARTICIPANTS_INCOMPLETE/,
    },
    {
      name: 'warnings present',
      rowPatch: { warnings: ['provider warning'] },
      errRegex: /POLICY_ATTESTOR_KYT_WARNINGS_PRESENT/,
    },
    {
      name: 'canonical_outcome REVIEW',
      rowPatch: { canonical_outcome: 'REVIEW' },
      errRegex: /POLICY_ATTESTOR_KYT_NOT_ELIGIBLE/,
    },
    {
      name: 'expired KYT expires_at',
      rowPatch: { expires_at: new Date(now - 5_000).toISOString() },
      errRegex: /POLICY_ATTESTOR_KYT_EXPIRED/,
    },
    {
      name: 'mismatched tx_hash on KYT row',
      rowPatch: { tx_hash: '0x' + 'de'.repeat(32) },
      errRegex: /POLICY_ATTESTOR_KYT_TX_HASH_MISMATCH/,
    },
  ];

  for (const tc of badKytCases) {
    const db = buildMockAttestorSupabase({
      kytRow: createCleanKytRow(tc.rowPatch),
      approvals: validApproval,
    });
    await assert.rejects(
      () =>
        issueServerVerifiedPolicyAuthorization({
          supabaseClient: db,
          intent: baseIntent,
          intentDigest: baseDigest,
          keyId: 'k1',
          attestorKeyId: 'att-k1',
          attestorPrivateKeyHex: seedHex,
        }),
      tc.errRegex,
      `Expected fail closed for case: ${tc.name}`,
    );
  }

  // Verify TRON Base58Check case sensitivity vs EVM case-insensitive normalization
  assert.equal(normalizeChainAddressForKyt('ERC20', '0xAbCd'), '0xabcd');
  assert.equal(normalizeChainAddressForKyt('TRC20', 'TAbCd123'), 'TAbCd123');
  assert.equal(normalizeChainAddressForKyt('BTC', 'BC1QTestAddress'), 'bc1qtestaddress');
});

test('Priority 3: withdrawal attestor enforces authoritative platform enablement, kill switches, single cap, daily cap and USD binding', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const now = Date.now();
  const approval = [{
    id: 'eeeeeeee-eeee-4eee-8eee-000000000001',
    approverId: '88888888-8888-4888-8888-000000000001',
    role: 'super_admin',
    aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
    approvalDigest: '77'.repeat(32),
  }];

  const cases: Array<{ name: string; policy: Record<string, unknown>; code: RegExp }> = [
    { name: 'platform withdrawals disabled', policy: { withdrawalsEnabled: false }, code: /POLICY_ATTESTOR_WITHDRAWALS_DISABLED/ },
    { name: 'platform kill switch active', policy: { globalKillSwitchActive: true }, code: /POLICY_ATTESTOR_WITHDRAWALS_DISABLED/ },
    { name: 'system withdrawal pause active', policy: { preventWithdrawals: true }, code: /POLICY_ATTESTOR_WITHDRAWALS_DISABLED/ },
    { name: 'emergency mode active', policy: { emergencyMode: true }, code: /POLICY_ATTESTOR_WITHDRAWALS_DISABLED/ },
    { name: 'single withdrawal cap exceeded', policy: { maxSingleWithdrawalUsd: 50 }, code: /POLICY_ATTESTOR_WITHDRAWAL_MAX_SINGLE_LIMIT_EXCEEDED/ },
    { name: 'rolling 24 hour cap exceeded', policy: { dailyWithdrawalLimitUsd: 500, rolling24hUsd: 450 }, code: /POLICY_ATTESTOR_WITHDRAWAL_DAILY_LIMIT_EXCEEDED/ },
    { name: 'daily governance missing', policy: { dailyWithdrawalLimitUsd: null }, code: /POLICY_ATTESTOR_WITHDRAWAL_GOVERNANCE_INVALID/ },
  ];

  for (const tc of cases) {
    const intent = buildIntent();
    const db = buildMockAttestorSupabase({
      kytRow: createCleanKytRow(),
      approvals: approval,
      withdrawalPolicy: tc.policy,
    });
    await assert.rejects(
      () => issueServerVerifiedPolicyAuthorization({
        supabaseClient: db,
        intent,
        intentDigest: computeCanonicalSigningIntentDigest(intent),
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
      tc.code,
      `Expected authoritative withdrawal governance to reject: ${tc.name}`,
    );
  }

  const mismatchedIntent = buildIntent({}, { usdAmount: 99 });
  await assert.rejects(
    () => issueServerVerifiedPolicyAuthorization({
      supabaseClient: buildMockAttestorSupabase({ kytRow: createCleanKytRow(), approvals: approval }),
      intent: mismatchedIntent,
      intentDigest: computeCanonicalSigningIntentDigest(mismatchedIntent),
      keyId: 'k1',
      attestorKeyId: 'att-k1',
      attestorPrivateKeyHex: seedHex,
    }),
    /POLICY_ATTESTOR_WITHDRAWAL_USD_VALUE_MISMATCH/,
  );
});

test('Priority 4: attestor rejects missing or altered atomic withdrawal policy snapshot returned with consumed approvals', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const now = Date.now();
  const approvals = [{
    id: 'ffffffff-ffff-4fff-8fff-000000000001',
    approverId: '88888888-8888-4888-8888-000000000001',
    role: 'super_admin',
    aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
    approvalDigest: '88'.repeat(32),
  }];
  const cases: Array<{ name: string; atomicPolicy: Record<string, unknown> | null; code: RegExp }> = [
    { name: 'missing snapshot', atomicPolicy: null, code: /POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_SNAPSHOT_MISSING/ },
    { name: 'atomic pause changed', atomicPolicy: { maxSingleWithdrawalUsd: 4000, dailyWithdrawalLimitUsd: 10000, rolling24hBeforeUsd: 0, withdrawalUsd: 100, withdrawalsEnabled: true, globalKillSwitchActive: false, preventWithdrawals: true, emergencyMode: false }, code: /POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_DISABLED/ },
    { name: 'atomic snapshot single cap breach', atomicPolicy: { maxSingleWithdrawalUsd: 50, dailyWithdrawalLimitUsd: 10000, rolling24hBeforeUsd: 0, withdrawalUsd: 100, withdrawalsEnabled: true, globalKillSwitchActive: false, preventWithdrawals: false, emergencyMode: false }, code: /POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_SINGLE_LIMIT_EXCEEDED/ },
    { name: 'atomic snapshot daily cap breach', atomicPolicy: { maxSingleWithdrawalUsd: 4000, dailyWithdrawalLimitUsd: 150, rolling24hBeforeUsd: 60, withdrawalUsd: 100, withdrawalsEnabled: true, globalKillSwitchActive: false, preventWithdrawals: false, emergencyMode: false }, code: /POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_DAILY_LIMIT_EXCEEDED/ },
  ];
  for (const tc of cases) {
    const intent = buildIntent();
    await assert.rejects(
      () => issueServerVerifiedPolicyAuthorization({
        supabaseClient: buildMockAttestorSupabase({ kytRow: createCleanKytRow(), approvals, atomicPolicy: tc.atomicPolicy }),
        intent,
        intentDigest: computeCanonicalSigningIntentDigest(intent),
        keyId: 'k1',
        attestorKeyId: 'att-k1',
        attestorPrivateKeyHex: seedHex,
      }),
      tc.code,
      `Expected atomic policy snapshot to reject: ${tc.name}`,
    );
  }
});


test('two-phase approval lifecycle does not consume approvals on post-reservation validation or finalization failure', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const now = Date.now();
  const intent = buildIntent();
  const approval = [{
    id: 'abababab-abab-4bab-8bab-000000000001',
    approverId: '88888888-8888-4888-8888-000000000001',
    role: 'super_admin',
    aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
    approvalDigest: '99'.repeat(32),
  }];

  const validationFailureDb = buildMockAttestorSupabase({
    kytRow: createCleanKytRow(),
    approvals: approval,
    atomicPolicy: null,
  });
  await assert.rejects(
    () => issueServerVerifiedPolicyAuthorization({
      supabaseClient: validationFailureDb,
      intent,
      intentDigest: computeCanonicalSigningIntentDigest(intent),
      keyId: 'k1',
      attestorKeyId: 'att-k1',
      attestorPrivateKeyHex: seedHex,
    }),
    /POLICY_ATTESTOR_ATOMIC_WITHDRAWAL_POLICY_SNAPSHOT_MISSING/,
  );
  assert.deepEqual(validationFailureDb.getApprovalState(), { reserved: 1, consumed: 0 });

  const finalizeFailureDb = buildMockAttestorSupabase({
    kytRow: createCleanKytRow(),
    approvals: approval,
    finalizeError: 'simulated-finalizer-unavailable',
  });
  await assert.rejects(
    () => issueServerVerifiedPolicyAuthorization({
      supabaseClient: finalizeFailureDb,
      intent,
      intentDigest: computeCanonicalSigningIntentDigest(intent),
      keyId: 'k1',
      attestorKeyId: 'att-k1',
      attestorPrivateKeyHex: seedHex,
    }),
    /POLICY_ATTESTOR_APPROVAL_FINALIZATION_FAILED/,
  );
  assert.deepEqual(finalizeFailureDb.getApprovalState(), { reserved: 1, consumed: 0 });
});


test('two-phase finalization recovers the exact durable signed attestation after a lost commit acknowledgement', async () => {
  const seedHex = randomBytes(32).toString('hex');
  const now = Date.now();
  const intent = buildIntent();
  const db = buildMockAttestorSupabase({
    kytRow: createCleanKytRow(),
    approvals: [{
      id: 'acacacac-acac-4cac-8cac-000000000001',
      approverId: '88888888-8888-4888-8888-000000000001',
      role: 'super_admin',
      aal2VerifiedAtIso: new Date(now - 5_000).toISOString(),
      approvalDigest: 'ab'.repeat(32),
    }],
    finalizeError: 'COMMIT_ACK_LOST',
  });

  const issued = await issueServerVerifiedPolicyAuthorization({
    supabaseClient: db,
    intent,
    intentDigest: computeCanonicalSigningIntentDigest(intent),
    keyId: 'k1',
    attestorKeyId: 'att-k1',
    attestorPrivateKeyHex: seedHex,
  });

  assert.equal(issued.payload.attestationId.length, 36);
  assert.equal(verifySignedPolicyAuthorization({
    authorization: issued,
    intent,
    expectedIntentDigest: computeCanonicalSigningIntentDigest(intent),
    expectedKeyId: 'k1',
    trustedAttestorPubkeys: { 'att-k1': deriveEd25519PublicKeyHex(seedHex) },
  }).valid, true);
  assert.deepEqual(db.getApprovalState(), { reserved: 0, consumed: 1 });
});


test('withdrawal attestor queries latest screening by authoritative operation and rejects stale caller-selected IDs', () => {
  const source = readFileSync(new URL('../src/lib/custody/policy-authorization-attestor.ts', import.meta.url), 'utf8');
  const start = source.indexOf('let kytQuery = params.supabaseClient');
  const end = source.indexOf('const row = Array.isArray(rows)', start);
  const query = source.slice(start, end);
  assert.match(query, /\.eq\('operation_type', 'withdrawal'\)/);
  assert.match(query, /\.eq\('direction', 'withdrawal'\)/);
  assert.match(query, /\.eq\('operation_id', authoritativeOp\.canonicalOperationId\)/);
  assert.match(query, /\.eq\('user_id', authoritativeOp\.initiatorUserId\)/);
  assert.match(query, /\.order\('evaluated_at', \{ ascending: false \}\)\s*\.limit\(1\)/);
  assert.match(source, /POLICY_ATTESTOR_KYT_NOT_LATEST_FOR_OPERATION/);
});
