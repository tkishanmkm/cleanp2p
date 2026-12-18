import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129195245_confirmed_sweep_finality_monitor.sql',
  'utf8',
);
const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8');
const workerEntry = readFileSync('src/worker.ts', 'utf8');
const config = readFileSync('src/jobs/worker-config.ts', 'utf8');

function blockBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, 'missing start marker: ' + startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, 'missing end marker: ' + endMarker);
  return source.slice(start, end);
}

test('monitor migration requires the canonical sweep and persisted UTXO finality proof contract', () => {
  assert.match(migration, /public\.sweep_operations/);
  assert.match(migration, /public\.utxo_sweep_finality_proofs/);
  assert.match(migration, /record_utxo_sweep_finality_proof\(uuid,text,text,text,bigint,bigint,bigint,text,text\)/);
});

test('migration refuses to seed existing confirmations without their original finality baselines', () => {
  const dependencies = blockBetween(
    migration,
    'DO $dependencies$',
    '$dependencies$;',
  );
  assert.match(dependencies, /Existing confirmed EVM\/TRON sweeps require verified original block baselines/);
  assert.match(dependencies, /Existing confirmed BTC\/LTC sweeps require matching persisted two-source finality proofs/);
  assert.match(dependencies, /Existing confirmed sweep uses a network unsupported by the finality monitor/);
});

test('database trigger rejects EVM/TRON confirmation without the original baseline', () => {
  const guard = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.require_evm_tron_sweep_finality_baseline_before_confirmation',
    'CREATE OR REPLACE FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.match(guard, /SECURITY DEFINER/);
  assert.match(guard, /SET search_path = ''/);
  assert.match(guard, /NEW\.status <> 'CONFIRMED'/);
  assert.match(guard, /OLD\.status IS NOT DISTINCT FROM NEW\.status/);
  assert.match(guard, /monitor\.tx_hash = v_tx_hash/);
  assert.match(guard, /monitor\.baseline_execution_status = 'SUCCESS'/);
  assert.match(guard, /BEFORE INSERT OR UPDATE OF status ON public\.sweep_operations/);
  assert.match(guard, /GRANT EXECUTE ON FUNCTION public\.require_evm_tron_sweep_finality_baseline_before_confirmation\(\)[\s\S]*?TO postgres/);
});

test('confirmed sweep trigger enqueues only CONFIRMED sweeps and binds immutable tx identity', () => {
  const enqueue = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
    'CREATE OR REPLACE FUNCTION public.claim_confirmed_sweep_finality_check',
  );
  assert.match(enqueue, /NEW\.status <> 'CONFIRMED'/);
  assert.match(enqueue, /IF TG_OP = 'UPDATE' THEN[\s\S]*?OLD\.status IS NOT DISTINCT FROM NEW\.status/);
  assert.match(enqueue, /Confirmed sweep requires a deterministic transaction hash/);
  assert.match(enqueue, /public\.utxo_sweep_finality_proofs/);
  assert.match(enqueue, /ON CONFLICT \(sweep_id\) DO UPDATE/);
  assert.match(migration, /AFTER INSERT OR UPDATE OF status ON public\.sweep_operations/);
});

test('already-confirmed sweeps are seeded without changing the parent sweep or reservations', () => {
  assert.match(migration, /INSERT INTO public\.confirmed_sweep_finality_monitor[\s\S]*?FROM public\.sweep_operations AS s[\s\S]*?WHERE s\.status = 'CONFIRMED'/);
  assert.match(migration, /LEFT JOIN public\.utxo_sweep_finality_proofs/);
});

test('claim RPC leases only CONFIRMED parent sweeps through a separate SKIP LOCKED queue', () => {
  const claim = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.claim_confirmed_sweep_finality_check',
    'CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation',
  );
  assert.match(claim, /SECURITY DEFINER/);
  assert.match(claim, /SET search_path = ''/);
  assert.match(claim, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(claim, /s\.status = 'CONFIRMED'/);
  assert.match(claim, /FOR UPDATE OF q SKIP LOCKED/);
  assert.match(claim, /worker_id = p_worker_id/);
  assert.match(claim, /lease_expires_at/);
  assert.doesNotMatch(claim, /UPDATE public\.sweep_operations/);
});

test('observation RPC requires the active lease, confirmed status, and exact immutable hash', () => {
  const record = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation',
    'REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.match(record, /SECURITY DEFINER/);
  assert.match(record, /SET search_path = ''/);
  assert.match(record, /v_monitor\.worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(record, /v_monitor\.lease_expires_at <= v_now/);
  assert.match(record, /v_sweep\.status <> 'CONFIRMED'/);
  assert.match(record, /v_monitor\.tx_hash <> pg_catalog\.lower\(p_tx_hash\)/);
});

test('canonical observations enforce network confirmation depths and stable block identity', () => {
  const record = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation',
    'REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.match(record, /WHEN v_network IN \('BEP20', 'BSC', 'BINANCE'\) THEN 15/);
  assert.match(record, /WHEN v_network IN \('ERC20', 'ETH', 'ETHEREUM'\) THEN 12/);
  assert.match(record, /WHEN v_network IN \('BTC'\) THEN 6/);
  assert.match(record, /WHEN v_network IN \('LTC', 'TRC20', 'TRON'\) THEN 12/);
  assert.match(record, /v_network IN \('TRC20', 'TRON'\)[\s\S]*?v_required_confirmations := 19/);
  assert.match(record, /baseline_block_hash IS NOT NULL/);
  assert.match(record, /baseline_block_number IS DISTINCT FROM p_block_number/);
  assert.match(record, /CONFIRMED_FINALITY_BASELINE_CHANGED/);
});

test('suspected finality regressions create durable OPEN incidents, without auto-resolving them', () => {
  const record = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation',
    'REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.match(record, /INSERT INTO public\.confirmed_sweep_finality_incidents/);
  assert.match(record, /ON CONFLICT \(sweep_id, incident_type\) WHERE status = 'OPEN'/);
  assert.match(record, /occurrence_count = public\.confirmed_sweep_finality_incidents\.occurrence_count \+ 1/);
  assert.doesNotMatch(record, /SET status = 'RESOLVED'/);
});

test('observation writer never modifies financial or parent sweep state', () => {
  const record = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.record_confirmed_sweep_finality_observation',
    'REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.doesNotMatch(record, /UPDATE public\.sweep_operations/);
  assert.doesNotMatch(record, /UPDATE public\.onchain_deposits/);
  assert.doesNotMatch(record, /UPDATE public\.utxo_reservations/);
  assert.doesNotMatch(record, /UPDATE public\.gas_funding_operations/);
  assert.match(record, /financial_state_changed', false/);
});

test('monitor tables and RPCs are hidden from browser roles and only service-role RPCs are granted', () => {
  assert.match(migration, /ALTER TABLE public\.confirmed_sweep_finality_monitor ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /ALTER TABLE public\.confirmed_sweep_finality_incidents ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE public\.confirmed_sweep_finality_monitor[\s\S]*?FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE public\.confirmed_sweep_finality_incidents[\s\S]*?FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.claim_confirmed_sweep_finality_check\(TEXT, INTEGER\)[\s\S]*?TO service_role, postgres/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.record_confirmed_sweep_finality_observation\([\s\S]*?TO service_role, postgres/);
});

test('EVM/TRON baseline is captured under the active lease before parent confirmation', () => {
  const seed = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.seed_sweep_finality_baseline_before_confirmation',
    'CREATE OR REPLACE FUNCTION public.list_open_confirmed_sweep_finality_incidents',
  );
  assert.match(seed, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(seed, /v_sweep\.worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(seed, /v_sweep\.lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(seed, /v_sweep\.status NOT IN \('BROADCASTED', 'RECOVERY_REQUIRED'\)/);
  assert.match(seed, /v_sweep\.sweep_tx_hash/);
  assert.match(seed, /p_confirmations < v_required_confirmations/);
  assert.match(seed, /ON CONFLICT \(sweep_id\) DO UPDATE/);
  assert.match(seed, /baseline_block_hash IS NULL/);
  assert.doesNotMatch(seed, /UPDATE public\.sweep_operations/);
});

test('open finality incidents have a bounded service-only read RPC with no resolve mutation', () => {
  const listing = blockBetween(
    migration,
    'CREATE OR REPLACE FUNCTION public.list_open_confirmed_sweep_finality_incidents',
    'REVOKE ALL ON FUNCTION public.enqueue_confirmed_sweep_finality_monitor',
  );
  assert.match(listing, /SECURITY DEFINER/);
  assert.match(listing, /SET search_path = ''/);
  assert.match(listing, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(listing, /p_limit < 1 OR p_limit > 100/);
  assert.match(listing, /status IN \('OPEN', 'ACKNOWLEDGED'\)/);
  assert.doesNotMatch(listing, /UPDATE public\.confirmed_sweep_finality_incidents/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.list_open_confirmed_sweep_finality_incidents\(INTEGER\)[\s\S]*?TO service_role, postgres/);
});

test('worker uses a distinct observation-only path and no rebroadcast or settlement helper', () => {
  const monitor = blockBetween(
    worker,
    'export async function runConfirmedSweepFinalityMonitor',
    'export async function reconcileAmbiguousSweep',
  );
  assert.match(monitor, /claim_confirmed_sweep_finality_check/);
  assert.match(monitor, /record_confirmed_sweep_finality_observation/);
  assert.match(monitor, /observeConfirmedSweepFinality/);
  assert.doesNotMatch(monitor, /transitionSweepStatus/);
  assert.doesNotMatch(monitor, /update_sweep_operation_status/);
  assert.doesNotMatch(monitor, /process_failed_withdrawal|sendRawTransaction|broadcastTransaction/);
});

test('reconciliation seeds EVM/TRON finality baseline before marking parent CONFIRMED', () => {
  const seedCall = worker.indexOf("'seed_sweep_finality_baseline_before_confirmation'");
  const confirmedTransition = worker.indexOf("'CONFIRMED'", seedCall);
  assert.ok(seedCall >= 0, 'missing pre-confirmation baseline RPC call');
  assert.ok(confirmedTransition > seedCall, 'baseline must be seeded before the CONFIRMED transition');
  const aroundCall = worker.slice(seedCall - 700, confirmedTransition + 200);
  assert.match(aroundCall, /confirmedBaseline/);
  assert.match(aroundCall, /baselineError/);
});

test('worker independently gates the monitor and schedules it separately from deposit broadcasts', () => {
  assert.match(config, /confirmedSweepMonitor: explicitlyEnabled\(env, 'WAYONES_WORKER_ENABLE_CONFIRMED_SWEEP_MONITOR'\)/);
  assert.match(workerEntry, /scheduleJob\(features\.confirmedSweepMonitor, 'Confirmed sweep finality monitor', '\*\/15 \* \* \* \*'/);
  assert.match(workerEntry, /runConfirmedSweepFinalityMonitor/);
});
