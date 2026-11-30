import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261129100000_sweep_operation_transition_audit.sql',
  'utf8',
);
const recoveryMigration = readFileSync(
  'supabase/migrations/20261129101000_sweep_recovery_attempt_audit.sql',
  'utf8',
);
const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');

test('sweep audit events are append-only and retained with their parent sweep', () => {
  assert.match(migration, /sweep_id UUID NOT NULL REFERENCES public\.sweep_operations\(id\) ON DELETE RESTRICT/i);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /REVOKE ALL ON TABLE public\.sweep_operation_audit_events[\s\S]*FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON public\.sweep_operation_audit_events/i);
  assert.match(migration, /Sweep operation audit events are append-only/i);
});

test('creation, state transitions, signed identity and recovery notes are audited', () => {
  assert.match(migration, /AFTER INSERT ON public\.sweep_operations/i);
  assert.match(migration, /AFTER UPDATE OF status, signed_tx_hex, sweep_tx_hash, nonce, error_message/i);
  assert.match(migration, /STATUS_TRANSITION/);
  assert.match(migration, /SIGNED_TRANSACTION_IDENTITY_UPDATED/);
  assert.match(migration, /RECOVERY_NOTE_UPDATED/);
  assert.match(migration, /signed_payload_present/);
  assert.match(migration, /actor_role/);
  assert.match(migration, /actor_subject/);
});

test('audit read path is bounded and service-role only', () => {
  assert.match(migration, /p_limit < 1 OR p_limit > 200/i);
  assert.match(migration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_sweep_operation_audit_events\(UUID, INTEGER\)[\s\S]*TO service_role, postgres/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_sweep_operation_audit_events\(UUID, INTEGER\)[\s\S]*FROM PUBLIC, anon, authenticated/i);
});

test('every recovery/retry attempt is lease-bound and recorded even without a status change', () => {
  assert.match(recoveryMigration, /'RECOVERY_ATTEMPT'/);
  assert.match(recoveryMigration, /FOR UPDATE/i);
  assert.match(recoveryMigration, /lease_expires_at <= pg_catalog\.clock_timestamp\(\)/i);
  assert.match(recoveryMigration, /'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED', 'GAS_FUNDING', 'GAS_FUNDED'/);
  assert.match(recoveryMigration, /GRANT EXECUTE ON FUNCTION public\.record_sweep_recovery_attempt\(UUID, TEXT, TEXT\)[\s\S]*TO service_role, postgres/i);
  assert.match(worker, /rpc\(\s*'record_sweep_recovery_attempt'/);
  assert.match(worker, /Sweep recovery attempt could not be audited; automatic recovery stopped/);
});

test('worker state transitions use the lease-bound state machine and preserve recovery failures', () => {
  const transition = worker.slice(
    worker.indexOf('async function transitionSweepStatus'),
    worker.indexOf('async function assertPreBroadcastOwnership'),
  );
  assert.match(transition, /rpc\('update_sweep_operation_status'/);
  assert.match(transition, /res\.success !== true/);
  assert.match(worker, /persisted signed UTXO identity or allocated nonce prevents automatic failure/i);
  assert.match(worker, /Suspected reorganisation[\s\S]*financial state left unchanged/i);
});
