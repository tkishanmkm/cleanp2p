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
  const consume = read('20261219150000_custody_atomic_withdrawal_approval_policy.sql');
  const supportLock = read('20261201123948_serialize_support_admin_actor_mutations.sql');
  const addColumn = approvals.indexOf('ADD COLUMN IF NOT EXISTS revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT');
  const triggerFunction = approvals.indexOf('CREATE OR REPLACE FUNCTION public.guard_custody_operation_approvals_immutability()');
  const triggerCreate = approvals.indexOf('CREATE TRIGGER trg_guard_custody_operation_approvals_immutability');
  assert.ok(approvals.includes('revoked_by_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT'));
  assert.ok(addColumn >= 0 && triggerFunction > addColumn && triggerCreate > triggerFunction);
  assert.ok(approvals.includes('NEW.revoked_by_user_id'));
  assert.ok(approvals.includes('public.is_active_full_admin_actor(p_approver_user_id)'));
  assert.ok(approvals.includes('FROM public.support_admin_grants AS g'));
  assert.ok(approvals.includes('g.is_enabled IS TRUE'));
  assert.doesNotMatch(approvals, /is_support_admin/);
  assert.ok(consume.includes('public.is_active_full_admin_actor(a.approver_user_id)'));
  assert.ok(consume.includes('public.support_admin_grants AS support_grant'));
  assert.ok(consume.includes('support_grant.is_enabled IS TRUE'));
  assert.doesNotMatch(consume, /p\.is_support_admin/);
  assert.ok(supportLock.includes('CREATE OR REPLACE FUNCTION public.acquire_support_admin_actor_lock(p_actor_id uuid)'));
  assert.ok(supportLock.includes('pg_catalog.pg_advisory_xact_lock'));
  assert.ok(supportLock.includes('pg_catalog.hashtextextended(p_actor_id::text, 20261201)'));
  assert.ok(supportLock.includes("'public.configure_support_admin(uuid,uuid,boolean,integer)'::regprocedure, 'p_user_id'"));
  const createFunctionStart = approvals.indexOf('CREATE OR REPLACE FUNCTION public.record_authoritative_custody_approval(');
  const createLockPosition = approvals.indexOf('PERFORM public.acquire_support_admin_actor_lock(p_approver_user_id);', createFunctionStart);
  const createGrantCheckPosition = approvals.indexOf('FROM public.support_admin_grants AS g', createFunctionStart);
  assert.ok(createLockPosition > createFunctionStart && createLockPosition < createGrantCheckPosition);
  const consumeFunctionStart = approvals.indexOf('CREATE OR REPLACE FUNCTION public.consume_authoritative_custody_approvals(');
  const consumeLockPosition = approvals.indexOf('PERFORM public.acquire_support_admin_actor_lock(v_rec.approver_user_id);', consumeFunctionStart);
  const consumeRecheckPosition = approvals.indexOf('FROM public.support_admin_grants AS support_grant', consumeLockPosition);
  assert.ok(consumeLockPosition > consumeFunctionStart && consumeLockPosition < consumeRecheckPosition);
  assert.ok(approvals.includes('v_exp timestamptz := LEAST('));
  assert.ok(approvals.includes("v_now + interval '15 minutes'"));
  assert.ok(!approvals.includes('v_exp timestamptz := COALESCE(p_expires_at'));
  assert.ok(boundary.includes('ADD COLUMN IF NOT EXISTS revoked_by_user_id'));
  assert.ok(boundary.includes('record_authoritative_custody_approval_authenticated'));
  assert.ok(boundary.includes("COALESCE(v_claims->>'aal', '') <> 'aal2'"));
  assert.ok(boundary.includes('auth.uid()'));
  assert.ok(boundary.includes("auth.role() IS DISTINCT FROM 'authenticated'"));
  assert.equal((boundary.match(/auth\.role\(\) IS DISTINCT FROM 'authenticated'/g) || []).length, 2);
  assert.doesNotMatch(boundary, /auth\.role\(\)\s*<>\s*'authenticated'/);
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

test('admin wallet balance adjustment requires the canonical full-admin identity and excludes Support Admin grants', () => {
  const migration = read('20261219214000_harden_admin_balance_adjustment_full_admin.sql');
  const actorLock = read('20261201123948_serialize_support_admin_actor_mutations.sql');
  const replacement = migration
    .split('v_new_authorization constant text := $new$')[1]
    ?.split('$new$;')[0] ?? '';

  assert.ok(migration.includes("public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text)"));
  assert.ok(migration.includes('pg_catalog.to_regprocedure'));
  assert.ok(migration.includes('pg_get_functiondef(v_oid)'));
  assert.ok(migration.includes('refusing a blind patch'));
  assert.ok(replacement.includes('PERFORM public.acquire_support_admin_actor_lock(p_admin_id);'));
  assert.ok(replacement.includes('public.is_active_full_admin_actor(p_admin_id)'));
  assert.ok(replacement.includes('public.support_admin_grants AS support_grant'));
  assert.ok(replacement.includes('support_grant.is_enabled IS TRUE'));
  assert.doesNotMatch(replacement, /raw_app_meta_data|app_admins|p\.role::text|p\.is_admin/);
  assert.ok(migration.includes('WAYONES_ADMIN_BALANCE_FULL_ADMIN_BOUNDARY_V1'));
  assert.ok(migration.includes('NOT pg_catalog.has_function_privilege(\'authenticated\',p.oid,\'EXECUTE\')'));
  assert.ok(actorLock.includes('pg_catalog.hashtextextended(p_actor_id::text, 20261201)'));

  const lockPosition = replacement.indexOf('acquire_support_admin_actor_lock');
  const adminCheckPosition = replacement.indexOf('is_active_full_admin_actor');
  const supportGrantPosition = replacement.indexOf('FROM public.support_admin_grants');
  assert.ok(lockPosition >= 0 && lockPosition < adminCheckPosition);
  assert.ok(adminCheckPosition < supportGrantPosition);
});


test('custody signer state writes and audit insertion are restricted to postgres-owned RPCs', () => {
  const access = read('20261220240000_lock_custody_signer_state_writes_to_rpcs.sql');
  const store = readFileSync('src/lib/custody/durable-signer-store.ts', 'utf8');

  assert.ok(access.includes('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'));
  assert.equal((access.match(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER/g) || []).length, 2);
  assert.ok(access.includes('has_table_privilege(\'service_role\', v_ops, \'REFERENCES\')'));
  assert.ok(access.includes('has_table_privilege(\'service_role\', v_ops, \'TRIGGER\')'));
  assert.ok(access.includes('has_table_privilege(\'authenticated\', v_audit, \'REFERENCES\')'));
  assert.ok(access.includes('has_table_privilege(\'authenticated\', v_audit, \'TRIGGER\')'));
  assert.ok(access.includes('FROM PUBLIC, anon, authenticated, service_role'));
  assert.ok(access.includes("ALTER COLUMN status SET DEFAULT 'RESERVED'"));
  assert.ok(access.includes('CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_RPC_CONTRACT_INVALID'));
  assert.ok(access.includes('CUSTODY_SIGNER_RPC_ONLY_POSTCONDITION_FAILED'));
  assert.ok(access.includes('GRANT SELECT ON TABLE public.custody_signer_audit_events TO service_role'));
  assert.ok(access.includes('has_column_privilege'));
  assert.ok(access.includes('CUSTODY_SIGNER_RPC_ONLY_PREFLIGHT_BROWSER_COLUMN_ACCESS_FOUND'));
  assert.ok(access.includes('CUSTODY_SIGNER_RPC_ONLY_POSTFLIGHT_COLUMN_PRIVILEGE_FOUND'));
  assert.ok(store.includes("client.rpc('reserve_custody_signer_operation_v2'"));
  assert.ok(store.includes("client.rpc('record_custody_signer_outcome'"));
  assert.ok(store.includes("client.rpc('retire_interrupted_custody_signer_operations'"));
  assert.equal(store.includes(".from('custody_signer_operations')"), false);
  assert.equal(store.includes(".from('custody_signer_audit_events')"), false);
});

test('custody rollback preserves immutable audit, approval, replay, and operation evidence', () => {
  const rollback = readFileSync(
    'supabase/rollbacks/20261219110000_120000_custody_rollback.sql',
    'utf8',
  );

  assert.doesNotMatch(rollback, /DISABLE TRIGGER/i);
  assert.doesNotMatch(rollback, /UPDATE\s+public\.custody_signer_audit_events/i);
  assert.doesNotMatch(rollback, /DELETE\s+FROM\s+public\.custody_signer_audit_events/i);
  assert.doesNotMatch(rollback, /DROP\s+TABLE\s+IF\s+EXISTS\s+public\.custody_(?:signer_audit_events|operation_approvals|policy_attestor_requests)/i);
  assert.doesNotMatch(rollback, /DROP\s+COLUMN\s+IF\s+EXISTS\s+(?:attestation_id|attestor_key_id)/i);
  assert.ok(rollback.includes('REVOKE ALL ON TABLE public.custody_operation_approvals FROM PUBLIC, anon, authenticated, service_role'));
  assert.ok(rollback.includes('GRANT SELECT ON TABLE public.custody_operation_approvals TO service_role'));
  assert.ok(rollback.includes('Historical evidence is never rewritten'));
});

test('custody signer outcome RPC enforces monotonic evidence-bound state transitions', () => {
  const sql = read('20261220330000_enforce_monotonic_custody_signer_transitions.sql');
  for (const token of ['RESERVED', 'SIGNING', 'SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED']) assert.ok(sql.includes(token));
  for (const token of ['CUSTODY_SIGNER_TRANSITION_NOT_ALLOWED', 'CUSTODY_SIGNER_SIGNED_EVIDENCE_INCOMPLETE', 'CUSTODY_SIGNER_PEER_SET_INVALID', 'CUSTODY_SIGNER_TX_HASH_IMMUTABLE', 'CUSTODY_SIGNER_ENVELOPE_HASH_IMMUTABLE', 'CUSTODY_SIGNER_INTENT_EXPIRED', 'CUSTODY_SIGNER_FAILURE_REASON_REQUIRED']) assert.ok(sql.includes(token));
  assert.ok(sql.includes('FOR UPDATE'));
  assert.ok(sql.startsWith('BEGIN;'));
  assert.ok(sql.includes('COMMIT;'));
  assert.ok(sql.includes('CUSTODY_SIGNER_OUTCOME_RPC_OWNER_OR_SECURITY_INVALID'));
  assert.ok(sql.includes('CUSTODY_SIGNER_OUTCOME_RPC_POSTCONDITION_FAILED'));
  assert.ok(sql.includes('INSERT INTO public.custody_signer_audit_events'));
});



test('custody approval actor foreign keys have exact ownership/RLS preflight and dedicated btree indexes', () => {
  const sql = read('20261220134929_index_custody_approval_actor_foreign_keys.sql');
  assert.ok(sql.includes('CUSTODY_APPROVAL_ACTOR_INDEX_TABLE_MISSING'));
  assert.ok(sql.includes('CUSTODY_APPROVAL_ACTOR_INDEX_OWNER_OR_RLS_MISMATCH'));
  assert.ok(sql.includes('FOREIGN KEY (approver_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT'));
  assert.ok(sql.includes('FOREIGN KEY (initiator_user_id) REFERENCES auth.users(id) ON DELETE SET NULL'));
  assert.ok(sql.includes('FOREIGN KEY (revoked_by_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT'));
  assert.ok(sql.includes('idx_custody_operation_approvals_approver_user_id'));
  assert.ok(sql.includes('idx_custody_operation_approvals_initiator_user_id'));
  assert.ok(sql.includes('idx_custody_operation_approvals_revoked_by_user_id'));
  assert.match(sql, /CREATE INDEX IF NOT EXISTS/);
  assert.match(sql, /indisvalid/);
  assert.match(sql, /indisready/);
  assert.ok(sql.includes("am.amname = 'btree'"));
  assert.doesNotMatch(sql, /DROP POLICY|CREATE POLICY|GRANT |REVOKE /);
  assert.ok(sql.includes('BEGIN;'));
  assert.ok(sql.includes('COMMIT;'));
});
