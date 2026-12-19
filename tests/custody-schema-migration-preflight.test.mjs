import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(`supabase/migrations/${name}`, 'utf8').replaceAll(String.fromCharCode(13), '');

test('durable signer migration replaces only the exact status check and preserves other domain constraints', () => {
  const sql = read('20261219100000_custody_signer_durable_state.sql');
  assert.ok(sql.includes('DROP CONSTRAINT IF EXISTS custody_signer_operations_status_check'));
  assert.ok(sql.includes('ADD CONSTRAINT custody_signer_operations_status_check'));
  assert.ok(!sql.includes("pg_get_constraintdef(oid) LIKE '%status%'"));
  assert.ok(!sql.includes('FOR v_conname IN'));
  assert.ok(sql.includes('custody_signer_audit_events'));
  assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('FORCE ROW LEVEL SECURITY'));
  assert.ok(sql.includes('CUSTODY_SIGNER_AUDIT_IMMUTABLE'));
  assert.ok(sql.includes('BEFORE UPDATE OR DELETE ON public.custody_signer_audit_events'));
});

test('approval revoke actor column exists before the immutability trigger is installed', () => {
  const approvals = read('20261219120000_custody_authoritative_approvals.sql');
  const boundary = read('20261219130000_custody_approval_authenticated_boundary.sql');
  const addColumn = approvals.indexOf('ADD COLUMN IF NOT EXISTS revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT');
  const triggerFunction = approvals.indexOf('CREATE OR REPLACE FUNCTION public.guard_custody_operation_approvals_immutability()');
  const triggerCreate = approvals.indexOf('CREATE TRIGGER trg_guard_custody_operation_approvals_immutability');
  assert.ok(approvals.includes('revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT'));
  assert.ok(addColumn >= 0 && triggerFunction > addColumn && triggerCreate > triggerFunction);
  assert.ok(approvals.includes('NEW.revoked_by_user_id'));
  assert.ok(approvals.includes('v_exp timestamptz := LEAST('));
  assert.ok(approvals.includes("v_now + interval '15 minutes'"));
  assert.ok(!approvals.includes('v_exp timestamptz := COALESCE(p_expires_at'));
  assert.ok(boundary.includes('ADD COLUMN IF NOT EXISTS revoked_by_user_id'));
  assert.ok(boundary.includes('record_authoritative_custody_approval_authenticated'));
  assert.ok(boundary.includes("COALESCE(v_claims->>'aal', '') <> 'aal2'"));
  assert.ok(boundary.includes('auth.uid()'));
  assert.ok(boundary.includes("TO authenticated"));
});

test('strict signer recovery requires durable attestation fields and verifies all prerequisite tables/triggers', () => {
  const sql = read('20261219110000_custody_signer_strict_recovery.sql');
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS attestation_id text'));
  assert.ok(sql.includes('ADD COLUMN IF NOT EXISTS attestor_key_id text'));
  assert.ok(sql.includes('CREATE UNIQUE INDEX IF NOT EXISTS idx_custody_signer_operations_attestation_id'));
  assert.ok(sql.includes('check_custody_signer_durable_state_ready'));
  assert.ok(sql.includes('custody_signer_audit_events'));
  assert.ok(sql.includes('custody_operation_approvals'));
  assert.ok(sql.includes('custody_signer_operations_attestation_id'));
  assert.ok(sql.includes('trg_guard_custody_signer_ops_attestation_required'));
  assert.ok(sql.includes('reserve_custody_signer_operation_v2'));
  assert.ok(sql.includes('CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED'));
  assert.ok(sql.includes('REVOKE ALL ON FUNCTION public.reserve_custody_signer_operation_v2('));
});

test('authoritative withdrawal and durable attestor migrations are backend-only and fail closed', () => {
  const limits = read('20261219140000_custody_authoritative_withdrawal_limits.sql');
  const approvals = read('20261219120000_custody_authoritative_approvals.sql');
  const consume = read('20261219150000_custody_atomic_withdrawal_approval_policy.sql');
  const replay = read('20261219160000_custody_durable_attestor_replay.sql');
  assert.ok(limits.includes("auth.role() IS DISTINCT FROM 'service_role'"));
  assert.ok(approvals.includes('v_dual_threshold numeric;'));
  assert.ok(approvals.includes('WHERE ps.id = 1'));
  assert.ok(approvals.includes('FOR SHARE;'));
  assert.ok(approvals.includes('IF NOT FOUND OR v_dual_threshold IS NULL OR v_dual_threshold <= 0'));
  assert.ok(approvals.includes('CUSTODY_APPROVAL_THRESHOLD_UNAVAILABLE'));
  assert.ok(!approvals.includes('COALESCE(ps.withdrawal_approval_threshold_usd, 2000.00)'));
  assert.ok(limits.includes('rolling24hUsd'));
  assert.ok(limits.includes('DAILY_HISTORY_UNVERIFIABLE'));
  assert.ok(limits.includes('FROM PUBLIC, anon, authenticated'));
  assert.ok(consume.includes('CUSTODY_APPROVAL_SERVICE_ROLE_REQUIRED'));
  assert.ok(consume.includes('CUSTODY_WITHDRAWAL_POLICY_DAILY_LIMIT_EXCEEDED'));
  assert.ok(consume.includes('CUSTODY_APPROVAL_THRESHOLD_UNAVAILABLE'));
  assert.ok(consume.includes('consumed_at'));
  assert.ok(consume.includes('FROM PUBLIC, anon, authenticated'));
  assert.ok(replay.includes('CREATE TABLE IF NOT EXISTS public.custody_policy_attestor_requests'));
  assert.ok(replay.includes('REVOKE ALL ON TABLE public.custody_policy_attestor_requests'));
  assert.ok(replay.includes('POLICY_ATTESTOR_REPLAY_SERVICE_ROLE_REQUIRED'));
  assert.ok(replay.includes('121 seconds'));
});
