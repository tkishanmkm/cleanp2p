import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const migration = readFileSync(join(root, 'supabase/migrations/20261220350000_two_phase_custody_approval_reservations.sql'), 'utf8');
const attestor = readFileSync(join(root, 'src/lib/custody/policy-authorization-attestor.ts'), 'utf8');
const rehearsal = readFileSync(join(root, 'tests/rehearsal-mainnet-custody-signer.pg17.mjs'), 'utf8');

test('approval consumer reserves eligible rows with bounded expiry instead of consuming them', () => {
  assert.ok(migration.includes('ADD COLUMN IF NOT EXISTS reserved_by_attestation_id text'));
  assert.ok(migration.includes('reservation_expires_at <= pg_catalog.clock_timestamp()'));
  assert.ok(migration.includes("reservation_expires_at = pg_catalog.clock_timestamp() + interval '5 minutes'"));
  assert.ok(migration.includes('CUSTODY_APPROVAL_ACTIVE_RESERVATION_IMMUTABLE'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_FINALIZATION_REQUIRES_LIVE_RESERVATION'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_RESERVATION_REWRITE_ANCHOR_MISSING'));
});

test('finalizer rechecks actor eligibility and atomically consumes exactly the reserved quorum', () => {
  assert.ok(migration.includes('finalize_authoritative_custody_approval_reservation'));
  assert.ok(migration.includes('ORDER BY a.approver_user_id'));
  assert.ok(migration.includes('public.acquire_support_admin_actor_lock(v_actor_id)'));
  assert.ok(migration.includes('public.is_active_full_admin_actor(a.approver_user_id)'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_FINALIZE_RESERVATION_INVALID'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_FINALIZE_PARTIAL_CONSUMPTION_INVARIANT'));
  assert.ok(migration.includes('CUSTODY_APPROVAL_FINALIZE_PAYLOAD_CLAIMS_MISMATCH'));
  assert.ok(migration.includes('CREATE TABLE IF NOT EXISTS public.custody_policy_attestations'));
  assert.ok(migration.includes('REVOKE ALL ON TABLE public.custody_policy_attestations'));
  assert.ok(migration.includes('CUSTODY_POLICY_ATTESTATION_IMMUTABLE'));
  assert.ok(migration.includes('trg_guard_custody_policy_attestation_immutability'));
  assert.ok(migration.includes('CREATE OR REPLACE FUNCTION public.get_authoritative_custody_policy_attestation'));
  assert.ok(migration.includes("GRANT EXECUTE ON FUNCTION public.finalize_authoritative_custody_approval_reservation"));
});

test('attestor validates the completed signature before finalizing approval consumption', () => {
  const signed = attestor.indexOf('const signedAuthorization = signPolicyAuthorizationPayload');
  const verify = attestor.indexOf('const selfVerification = verifySignedPolicyAuthorization', signed);
  const finalize = attestor.indexOf("'finalize_authoritative_custody_approval_reservation'", signed);
  const returned = attestor.indexOf('return signedAuthorization;', signed);
  assert.ok(signed >= 0 && verify > signed && finalize > verify && returned > finalize);
  assert.ok(attestor.includes('p_payload: payload'));
  assert.ok(attestor.includes("'get_authoritative_custody_policy_attestation'"));
  assert.ok(attestor.includes('POLICY_ATTESTOR_APPROVAL_FINALIZATION_FAILED'));
});

test('disposable PostgreSQL rehearsal applies the two-phase migration twice and on reapply', () => {
  assert.ok(rehearsal.includes('20261220350000_two_phase_custody_approval_reservations.sql'));
  assert.ok(rehearsal.includes('await pool.query(sql); // verify idempotency'));
});
