import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = 'supabase/migrations/';
const step53 = readFileSync(
  root + '20261130124500_step53_durable_utxo_withdrawal_signed_intent.sql',
  'utf8',
);
const transitionPatch = readFileSync(
  root + '20261130124600_step53_allow_utxo_broadcast_status_guard_transition.sql',
  'utf8',
);
const hashPatch = readFileSync(
  root + '20261130124700_step53_allow_immutable_manifest_hash_on_update.sql',
  'utf8',
);
const mirrorPatch = readFileSync(
  root + '20261130124800_step53_reject_utxo_hash_collision_with_withdrawal_mirror.sql',
  'utf8',
);

test('Step 53 adds a hashed immutable UTXO manifest without relaxing existing network constraints', () => {
  assert.match(step53, /ADD COLUMN signed_utxo_intent jsonb/i);
  assert.match(step53, /ADD COLUMN signed_utxo_intent_sha256 text/i);
  assert.match(step53, /upper\(network\) IN \('BTC', 'LTC'\)/i);
  assert.match(step53, /upper\(network\) NOT IN \('BTC', 'LTC'\)/i);
  assert.match(step53, /NEW\.signed_utxo_intent IS DISTINCT FROM OLD\.signed_utxo_intent/i);
  assert.match(step53, /extensions\.digest\(pg_catalog\.convert_to\(v_intent::text, 'UTF8'\), 'sha256'\)/i);
});

test('the UTXO manifest binds destination, payout amount, fee totals and reserved inputs', () => {
  assert.match(step53, /destination_address.*v_withdrawal\.to_address/i);
  assert.match(step53, /v_payout_amount := v_withdrawal\.amount \* 100000000/i);
  assert.match(step53, /v_input_total <> v_output_total \+ v_manifest_fee/i);
  assert.match(step53, /v_reserved_count <> v_input_count OR v_matched_input_count <> v_input_count/i);
  assert.match(step53, /r\.value_sat = \(i\.value->>'value_sat'\)::bigint/i);
  assert.match(step53, /UTXO_RESERVATION/i);
});

test('the signed UTXO persistence RPC is service-role-only and requires a live processing lease', () => {
  assert.match(step53, /CREATE OR REPLACE FUNCTION public\.persist_signed_utxo_withdrawal/i);
  assert.match(step53, /SECURITY DEFINER\s+SET search_path = ''/i);
  assert.match(step53, /auth\.role\(\).*service_role/i);
  assert.match(step53, /v_withdrawal\.worker_id IS DISTINCT FROM p_worker_id/i);
  assert.match(step53, /v_withdrawal\.lease_expires_at <= pg_catalog\.clock_timestamp\(\)/i);
  assert.match(step53, /upper\(coalesce\(v_withdrawal\.status, ''\)\) <> 'PROCESSING'/i);
  assert.match(step53, /already exists; use exact-byte broadcast recovery/i);
  assert.match(step53, /REVOKE ALL ON FUNCTION public\.persist_signed_utxo_withdrawal/i);
  assert.match(step53, /GRANT EXECUTE ON FUNCTION public\.persist_signed_utxo_withdrawal[\s\S]*TO service_role, postgres/i);
});

test('status-transition guard accepts held inputs after the initial reserved insert', () => {
  assert.match(transitionPatch, /v_new_query text := E'[\s\S]*v_reservation_states := ARRAY\[''RESERVED''\]/i);
  assert.match(transitionPatch, /ARRAY\[''SIGNED'', ''BROADCASTED'', ''RECOVERY_REQUIRED'', ''CONFIRMED''\]/i);
  assert.match(transitionPatch, /v_require_reserved_lease := TRUE/i);
  assert.match(transitionPatch, /v_require_reserved_lease := FALSE/i);
  assert.match(transitionPatch, /v_old_filter_count <> 2/i);
});

test('manifest hash must be empty on insert but immutable on updates', () => {
  assert.match(step53, /NEW\.signed_utxo_intent_sha256 IS NOT NULL/i);
  assert.match(hashPatch, /TG_OP = ''INSERT'' AND NEW\.signed_utxo_intent_sha256 IS NOT NULL/i);
  assert.match(step53, /OLD\.signed_utxo_intent_sha256 IS DISTINCT FROM v_signed_utxo_intent_sha256/i);
});

test('UTXO tx hash collisions are checked against the paired withdrawal mirror', () => {
  assert.match(mirrorPatch, /public\.withdrawals mirror/i);
  assert.match(mirrorPatch, /mirror\.tx_hash/i);
  assert.match(mirrorPatch, /mirror\.txid/i);
  assert.match(mirrorPatch, /mirror\.id <> p_withdrawal_id/i);
});

test('Step 53 keeps BTC/LTC out of the dispatch queue and does not add signing or broadcast code', () => {
  assert.doesNotMatch(step53, /CREATE OR REPLACE FUNCTION public\.claim_pending_withdrawals/i);
  assert.doesNotMatch(step53, /ALTER TABLE public\.onchain_withdrawals[\s\S]*onchain_withdrawals_asset_network_check/i);
  assert.doesNotMatch(step53, /private_key|mnemonic|fetch\(.{0,80}\/tx/i);
});
