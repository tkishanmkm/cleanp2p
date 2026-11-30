import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const utxo = readFileSync('supabase/migrations/20261129195105_require_utxo_finality_proof.sql', 'utf8');
const tron = readFileSync('supabase/migrations/20261129195108_persist_tron_sweep_amount_with_signed_payload.sql', 'utf8');
const finality = readFileSync('supabase/migrations/20261129195245_confirmed_sweep_finality_monitor.sql', 'utf8');
const baseTron = readFileSync('supabase/migrations/20261102204103_durable_tron_sweep_and_safe_retry.sql', 'utf8');
test('UTXO migration preflights the canonical worker-lease and tx-identity schema', () => {
 assert.match(utxo, /to_regclass\('public\.sweep_operations'\)/);
 assert.match(utxo, /'worker_id'[\s\S]*?'lease_expires_at'[\s\S]*?'status'[\s\S]*?'network'[\s\S]*?'sweep_tx_hash'/);
});
test('UTXO sweep confirmation guard covers INSERT and UPDATE and requires fresh proof', () => {
 assert.match(utxo, /TG_OP = 'INSERT' OR OLD\.status IS DISTINCT FROM NEW\.status/);
 assert.match(utxo, /BEFORE INSERT OR UPDATE OF status ON public\.sweep_operations/);
 assert.match(utxo, /proof\.recorded_at >= pg_catalog\.clock_timestamp\(\) - INTERVAL '15 minutes'/);
 assert.match(utxo, /GRANT EXECUTE ON FUNCTION public\.require_utxo_sweep_finality_before_confirmation\(\) TO postgres/);
});
test('UTXO proof RPC binds the active lease, tx hash and independent sources', () => {
 assert.match(utxo, /v_sweep\.worker_id IS DISTINCT FROM p_worker_id/);
 assert.match(utxo, /v_sweep\.lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
 assert.match(utxo, /v_sweep\.sweep_tx_hash/);
 assert.match(utxo, /primary_source <> secondary_source/);
 assert.match(utxo, /WHEN v_network = 'BTC' THEN 6 ELSE 12/);
});
test('TRON amount wrapper checks durable base RPC and amount column before installation', () => {
 assert.match(tron, /to_regprocedure\('public\.persist_signed_tron_sweep_transaction\(uuid,text,text,text,text,integer\)'\)/);
 assert.match(tron, /column_name = 'amount_swept'/);
 assert.match(baseTron, /CREATE OR REPLACE FUNCTION public\.persist_signed_tron_sweep_transaction\([\s\S]*?p_extend_lease_seconds integer DEFAULT 300/);
 assert.match(tron, /public\.persist_signed_tron_sweep_transaction\(/);
});
test('EVM/TRON baseline trigger uses a PostgreSQL-safe identifier and blocks direct confirmation', () => {
 assert.ok(finality.includes('CREATE TRIGGER trg_require_evm_tron_sweep_baseline'));
 assert.ok(finality.includes('BEFORE INSERT OR UPDATE OF status ON public.sweep_operations'));
 assert.ok(Buffer.byteLength('trg_require_evm_tron_sweep_baseline', 'utf8') <= 63);
});

test('finality monitor checks its exact UTXO proof RPC prerequisite', () => {
 assert.match(finality, /to_regclass\('public\.sweep_operations'\)/);
 assert.ok(finality.includes("'public.record_utxo_sweep_finality_proof(uuid,text,text,text,bigint,bigint,bigint,text,text)'"));
 assert.match(finality, /to_regprocedure\([\s\S]*?record_utxo_sweep_finality_proof[\s\S]*?\)/);
 assert.ok(utxo.indexOf('CREATE TABLE IF NOT EXISTS public.utxo_sweep_finality_proofs') < utxo.indexOf('CREATE OR REPLACE FUNCTION public.record_utxo_sweep_finality_proof'));
});
