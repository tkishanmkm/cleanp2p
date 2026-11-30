import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const sql = readFileSync(
  'supabase/migrations/20261130123020_step52_shared_utxo_reservation_ownership.sql',
  'utf8',
);

test('Step 52 keeps one owner per outpoint and global uniqueness', () => {
  assert.match(sql, /ADD COLUMN withdrawal_id uuid/i);
  assert.match(sql, /ALTER COLUMN sweep_id DROP NOT NULL/i);
  assert.match(sql, /CHECK\s*\(\(sweep_id IS NOT NULL\)\s*<>\s*\(withdrawal_id IS NOT NULL\)\)/i);
  assert.doesNotMatch(sql, /DROP CONSTRAINT[^;]*uq_utxo_reservations_tx_vout_net/i);
  assert.match(sql, /CREATE INDEX idx_utxo_reservations_withdrawal_id/i);
});

test('sweep reservation cleanup and conflict checks include the new owner safely', () => {
  assert.match(sql, /v_new_delete text := E'WHERE r\.sweep_id IS NOT NULL/i);
  assert.match(sql, /v_new_conflict text := 'WHERE r\.sweep_id IS DISTINCT FROM p_sweep_id'/i);
  assert.match(sql, /preflight failed: live sweep reservation definition differs/i);
});

test('withdrawal reservation is lease-bound, worker-bound and asset/network-bound', () => {
  const body = sql.split('CREATE OR REPLACE FUNCTION public.reserve_utxos_for_withdrawal(')[1]?.split('$function$;')[0] ?? '';
  assert.match(body, /auth\.role\(\).*service_role/i);
  assert.match(body, /FOR UPDATE/i);
  assert.match(body, /v_withdrawal\.worker_id IS DISTINCT FROM p_worker_id/i);
  assert.match(body, /v_withdrawal\.lease_expires_at <= pg_catalog\.clock_timestamp\(\)/i);
  assert.match(body, /asset_symbol[\s\S]*IS DISTINCT FROM v_network/i);
  assert.match(body, /UTXO_RESERVATION_MANIFEST_MISMATCH/i);
  assert.match(body, /UTXO_CONFLICT/i);
  assert.match(body, /ON CONFLICT\s*\(txid, vout, network\)/i);
});

test('signed and ambiguous withdrawal reservations are retained for recovery', () => {
  assert.match(sql, /Signed withdrawal UTXO reservation identity cannot be changed/i);
  assert.match(sql, /Withdrawal UTXO reservation can be released only after an unsigned terminal withdrawal/i);
  assert.match(sql, /NEW\.status IN \('AMBIGUOUS_BROADCAST', 'RECOVERY_REQUIRED'\)[\s\S]*'RECOVERY_REQUIRED'/i);
  assert.match(sql, /NEW\.status IN \('CONFIRMED', 'COMPLETED'\)[\s\S]*'CONFIRMED'/i);
  assert.match(sql, /NEW\.status IN \('FAILED', 'CANCELLED', 'REJECTED'\)[\s\S]*'RELEASED'/i);
});

test('Step 52 does not enable BTC/LTC dispatch or signing', () => {
  assert.doesNotMatch(sql, /CREATE OR REPLACE FUNCTION public\.claim_pending_withdrawals/i);
  assert.doesNotMatch(sql, /ALTER TABLE public\.onchain_withdrawals[\s\S]*onchain_withdrawals_asset_network_check/i);
  assert.doesNotMatch(sql, /private_key|mnemonic|broadcast.*BTC|broadcast.*LTC/i);
});
