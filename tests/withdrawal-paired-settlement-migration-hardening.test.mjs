import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261129053557_harden_paired_withdrawal_settlement.sql',
  'utf8',
);
const durableRefundGuard = readFileSync(
  'supabase/migrations/20261129053605_prevent_refund_with_durable_withdrawal_state.sql',
  'utf8',
);

test('paired settlement binds destination, amount, both fee mirrors and total deducted', () => {
  assert.match(migration, /v_mirror\.to_address[\s\S]*?v_w\.to_address/);
  assert.match(migration, /v_mirror\.destination_address[\s\S]*?v_w\.to_address/);
  assert.match(migration, /coalesce\(v_mirror\.fee, 0\) IS DISTINCT FROM v_fee/);
  assert.match(migration, /coalesce\(v_mirror\.network_fee, 0\) IS DISTINCT FROM v_fee/);
  assert.match(migration, /coalesce\(v_mirror\.total_deducted, 0\) IS DISTINCT FROM v_total/);
  assert.match(migration, /CANONICAL_WITHDRAWAL_FEE_MISMATCH/);
  assert.match(migration, /v_w\.metadata \? 'fee'[\s\S]*?IS DISTINCT FROM v_w\.fee/);
  assert.match(migration, /v_fee := coalesce\(\(v_w\.metadata->>'fee'\)::numeric, v_w\.fee, 0\)/);
});

test('successful settlement requires both mirror hashes to match canonical hash', () => {
  assert.match(migration, /v_mirror\.tx_hash[\s\S]*?IS DISTINCT FROM v_hash/);
  assert.match(migration, /v_mirror\.txid[\s\S]*?IS DISTINCT FROM v_hash/);
  assert.match(migration, /PAIRED_WITHDRAWAL_HASH_MISMATCH/);
});

test('completion first-write and replay verify the exact customer ledger record', () => {
  assert.match(migration, /WITHDRAWAL_COMPLETION_LEDGER_MISMATCH/);
  assert.match(migration, /le\.idempotency_key = 'wcomplete_' \|\| p_withdrawal_id::text/);
  assert.match(migration, /le\.amount = v_w\.amount \+ v_fee/);
  assert.match(migration, /le\.metadata->>'event' = 'withdrawal_completed'/);
  assert.match(migration, /le\.metadata->>'tx_hash'[\s\S]*?= v_hash/);
  assert.match(migration, /le\.amount = v_total[\s\S]*?le\.metadata->>'total_deducted'/);
  assert.match(migration, /coalesce\(\(le\.metadata->>'actual_gas_amount'\)::numeric, 0\) = coalesce\(p_actual_gas_amount, 0\)/);
  assert.match(migration, /le\.metadata->>'gas_asset'[\s\S]*?IS NOT DISTINCT FROM CASE WHEN coalesce\(p_actual_gas_amount, 0\) > 0/);
});

test('refund first-write and replay verify exact liability, identity, and refund metadata', () => {
  assert.match(migration, /WITHDRAWAL_REFUND_LEDGER_MISMATCH/);
  assert.match(migration, /le\.idempotency_key = 'wrefund_' \|\| p_withdrawal_id::text/);
  assert.match(migration, /le\.amount = v_total/);
  assert.match(migration, /le\.metadata->>'event' = 'withdrawal_refunded'/);
  assert.match(migration, /le\.metadata->>'fee_refunded'[\s\S]*?= v_fee/);
  assert.match(migration, /le\.metadata->>'total_refunded'[\s\S]*?= v_total/);
  assert.match(migration, /coalesce\(\(le\.metadata->>'actual_gas_amount'\)::numeric, 0\) = coalesce\(p_actual_gas_amount, 0\)/);
  assert.match(migration, /le\.metadata->>'gas_asset'[\s\S]*?IS NOT DISTINCT FROM CASE WHEN coalesce\(p_actual_gas_amount, 0\) > 0/);
});

test('migration postconditions require fee, total, destination, and ledger replay guards', () => {
  assert.match(migration, /position\('coalesce\(v_mirror\.network_fee, 0\) IS DISTINCT FROM v_fee' IN v_definition\) = 0/);
  assert.match(migration, /position\('coalesce\(v_mirror\.total_deducted, 0\) IS DISTINCT FROM v_total' IN v_definition\) = 0/);
  assert.match(migration, /position\('WITHDRAWAL_COMPLETION_LEDGER_REPLAY_GUARD' IN v_definition\) = 0/);
  assert.match(migration, /position\('WITHDRAWAL_REFUND_LEDGER_REPLAY_GUARD' IN v_definition\) = 0/);
});

test('durable signed-payload and nonce refund guard remains sequenced after paired settlement', () => {
  assert.match(durableRefundGuard, /must run after 20261106000000_harden_paired_withdrawal_settlement\.sql/);
  assert.match(durableRefundGuard, /PAIRED_WITHDRAWAL_HASH_MISMATCH/);
  assert.match(durableRefundGuard, /WITHDRAWAL_DURABLE_PAYLOAD_REFUND_GUARD/);
  assert.match(durableRefundGuard, /public\.onchain_withdrawal_broadcasts/);
  assert.match(durableRefundGuard, /public\.onchain_withdrawal_nonce_reservations/);
});
