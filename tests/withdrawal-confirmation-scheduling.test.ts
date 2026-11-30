import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const worker = readFileSync(join(root, 'src/jobs/withdrawalWorker.ts'), 'utf8');
const leaseMigration = readFileSync(
  join(root, 'supabase/migrations/20261129054712_fence_withdrawal_confirmation_worker_leases.sql'),
  'utf8',
);
const proofLeaseMigration = readFileSync(
  join(root, 'supabase/migrations/20261129055223_fence_withdrawal_confirmation_receipt_proofs.sql'),
  'utf8',
);
const tronInvalidationRenameMigration = readFileSync(
  join(root, 'supabase/migrations/20261129055347_shorten_tron_confirmation_proof_rpc_name.sql'),
  'utf8',
);

test('confirmation worker claims due rows through one bounded worker lease RPC', () => {
  const start = worker.indexOf('export async function checkSubmittedWithdrawals');
  const end = worker.indexOf('export async function processAllPendingWithdrawals', start);
  const source = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(source, /randomUUID\(\)/);
  assert.match(source, /rpc\('claim_pending_withdrawal_confirmations'/);
  assert.match(source, /p_worker_id: confirmationWorkerId/);
  assert.match(source, /p_limit: 10/);
  assert.match(source, /p_lease_seconds: 300/);
  assert.doesNotMatch(source, /\.from\('onchain_withdrawals'\)/);
  assert.doesNotMatch(source, /schedule_withdrawal_confirmation_check/);
});

test('every confirmation settlement and refund carries the exact worker lease token', () => {
  const start = worker.indexOf('export async function checkSubmittedWithdrawals');
  const end = worker.indexOf('export async function processAllPendingWithdrawals', start);
  const source = worker.slice(start, end);
  assert.equal((source.match(/complete_onchain_withdrawal_with_confirmation_lease/g) || []).length, 3);
  assert.equal((source.match(/process_failed_withdrawal_with_confirmation_lease/g) || []).length, 2);
  assert.equal((source.match(/p_confirmation_worker_id: confirmationWorkerId/g) || []).length, 7);
  assert.match(worker, /process_failed_withdrawal_with_dispatch_lease/);
  assert.match(worker, /p_worker_id: workerId/);
});

test('database confirmation claim is atomic, bounded, ordered and fenced by an expiring owner token', () => {
  assert.match(leaseMigration, /ADD COLUMN IF NOT EXISTS confirmation_worker_id text/i);
  assert.match(leaseMigration, /ADD COLUMN IF NOT EXISTS confirmation_lease_expires_at timestamptz/i);
  assert.match(leaseMigration, /FOR UPDATE SKIP LOCKED/i);
  assert.match(leaseMigration, /confirmation_worker_id = p_worker_id/i);
  assert.match(leaseMigration, /confirmation_lease_expires_at = v_lease_until/i);
  assert.match(leaseMigration, /next_confirmation_check_at = v_lease_until/i);
  assert.match(leaseMigration, /least\(900, greatest\(30, coalesce\(p_lease_seconds, 300\)\)\)/i);
});

test('terminal settlement/refund wrappers recheck exact lease owner, expiry and tx hash under row lock', () => {
  for (const name of [
    'complete_onchain_withdrawal_with_confirmation_lease',
    'process_failed_withdrawal_with_confirmation_lease',
  ]) {
    const start = leaseMigration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    const end = leaseMigration.indexOf('$function$;', start);
    assert.ok(start >= 0 && end > start, `${name} must exist`);
    const fn = leaseMigration.slice(start, end);
    assert.match(fn, /FOR UPDATE/);
    assert.match(fn, /confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id/);
    assert.match(fn, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
    assert.match(fn, /lower\(coalesce\(v_withdrawal\.tx_hash, ''\)\)/);
  }
});

test('pre-broadcast refund wrapper requires the active dispatch lease', () => {
  const start = leaseMigration.indexOf('CREATE OR REPLACE FUNCTION public.process_failed_withdrawal_with_dispatch_lease');
  const end = leaseMigration.indexOf('$function$;', start);
  const fn = leaseMigration.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(fn, /lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(fn, /status <> 'PROCESSING'/);
  assert.match(fn, /p_is_verified_unbroadcast IS DISTINCT FROM TRUE/);
});

test('receipt proof and nonce incident mutations are also fenced to the active confirmation lease', () => {
  const helpersEnd = worker.indexOf('export async function checkSubmittedWithdrawals');
  const helpers = worker.slice(0, helpersEnd);
  for (const rpc of [
    'record_evm_withdrawal_receipt_proof_with_confirmation_lease',
    'invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease',
    'record_tron_withdrawal_receipt_proof_with_confirmation_lease',
    'invalidate_tron_withdrawal_receipt_proof_lease',
    'record_evm_withdrawal_nonce_incident_with_confirmation_lease',
  ]) {
    assert.ok(helpers.includes(rpc), `worker helper must use ${rpc}`);
  }
  assert.doesNotMatch(helpers, /rpc\('record_evm_withdrawal_receipt_proof'/);
  assert.doesNotMatch(helpers, /rpc\('invalidate_evm_withdrawal_receipt_proof'/);
  assert.doesNotMatch(helpers, /rpc\('record_tron_withdrawal_receipt_proof'/);
  assert.doesNotMatch(helpers, /rpc\('invalidate_tron_withdrawal_receipt_proof'/);
  assert.doesNotMatch(helpers, /rpc\('record_evm_withdrawal_nonce_incident'/);
  assert.equal((helpers.match(/p_confirmation_worker_id: (?:confirmationWorkerId|params\.confirmationWorkerId)/g) || []).length, 5);
});

test('receipt proof wrappers row-lock and validate worker, lease, network and exact transaction identity', () => {
  for (const name of [
    'record_evm_withdrawal_receipt_proof_with_confirmation_lease',
    'invalidate_evm_withdrawal_receipt_proof_with_confirmation_lease',
    'record_tron_withdrawal_receipt_proof_with_confirmation_lease',
    'record_evm_withdrawal_nonce_incident_with_confirmation_lease',
  ]) {
    const start = proofLeaseMigration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    const end = proofLeaseMigration.indexOf('$function$;', start);
    assert.ok(start >= 0 && end > start, `${name} must exist`);
    const fn = proofLeaseMigration.slice(start, end);
    assert.match(fn, /FOR UPDATE/);
    assert.match(fn, /confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id/);
    assert.match(fn, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
    assert.match(fn, /v_withdrawal\.tx_hash/);
  }
});

test('short TRON invalidation RPC name remains within PostgreSQL identifier limits and preserves lease fencing', () => {
  const name = 'invalidate_tron_withdrawal_receipt_proof_lease';
  assert.ok(name.length <= 63);
  const start = tronInvalidationRenameMigration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
  const end = tronInvalidationRenameMigration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const fn = tronInvalidationRenameMigration.slice(start, end);
  assert.match(fn, /FOR UPDATE/);
  assert.match(fn, /confirmation_worker_id IS DISTINCT FROM p_confirmation_worker_id/);
  assert.match(fn, /confirmation_lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(fn, /upper\(coalesce\(v_withdrawal\.network, ''\)\) <> 'TRC20'/);
});

test('unleased legacy settlement, proof and timestamp-only scheduler RPCs are no longer service-role entry points', () => {
  for (const fn of [
    'complete_onchain_withdrawal',
    'process_failed_withdrawal',
    'schedule_withdrawal_confirmation_check',
  ]) {
    assert.ok(leaseMigration.includes(`REVOKE ALL ON FUNCTION public.${fn}(`), `${fn} must be internal-only`);
    assert.ok(leaseMigration.includes('FROM PUBLIC, anon, authenticated, service_role'));
  }
  for (const fn of [
    'record_evm_withdrawal_receipt_proof',
    'invalidate_evm_withdrawal_receipt_proof',
    'record_tron_withdrawal_receipt_proof',
    'invalidate_tron_withdrawal_receipt_proof',
    'record_evm_withdrawal_nonce_incident',
  ]) {
    assert.ok(proofLeaseMigration.includes(`REVOKE ALL ON FUNCTION public.${fn}(`), `${fn} must be internal-only`);
  }
  assert.match(leaseMigration, /GRANT EXECUTE ON FUNCTION public\.claim_pending_withdrawal_confirmations[\s\S]*?TO service_role, postgres/i);
  assert.match(tronInvalidationRenameMigration, /CREATE OR REPLACE FUNCTION public\.invalidate_tron_withdrawal_receipt_proof_lease/);
  assert.match(tronInvalidationRenameMigration, /DROP FUNCTION IF EXISTS public\.invalidate_tron_withdrawal_receipt_proof_with_confirmation_leas/);
  assert.match(leaseMigration, /BEGIN;/);
  assert.match(leaseMigration, /COMMIT;/);
  assert.match(proofLeaseMigration, /BEGIN;/);
  assert.match(proofLeaseMigration, /COMMIT;/);
});
