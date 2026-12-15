import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261106060000_harden_withdrawal_admin_review_identity_and_paired_state.sql',
  'utf8',
);
const forwardPatch = readFileSync(
  'supabase/migrations/20261215040823_harden_withdrawal_admin_review_paired_identity_totals.sql',
  'utf8',
);
const forwardGuard = forwardPatch.split('v_guard text := $guard$')[1]?.split('$guard$;')[0] ?? '';

test('approval and rejection are bound to the active full-admin identity', () => {
  assert.match(migration, /public\.is_active_admin_identity\(p_admin_id\)/);
  assert.match(migration, /active full administrator is required to approve withdrawals/i);
  assert.match(migration, /active full administrator is required to reject withdrawals/i);
  assert.match(migration, /SECURITY DEFINER with an empty search_path/i);
});

test('forward patch compares both mirror destination fields against canonical destination', () => {
  assert.match(forwardGuard, /v_legacy\.destination_address/);
  assert.match(forwardGuard, /v_legacy\.to_address/);
  assert.match(forwardGuard, /nullif\(pg_catalog\.btrim\(coalesce\(v_onchain\.to_address, ''\)\), ''\) IS NULL/);
  assert.match(forwardGuard, /IS DISTINCT FROM pg_catalog\.btrim\(v_onchain\.to_address\)/);
});

test('forward patch compares principal, network fee and full deducted totals using the request RPC reservation fields', () => {
  assert.match(forwardGuard, /v_legacy\.network_fee/);
  assert.match(forwardGuard, /v_legacy\.amount\s*\+\s*coalesce\(v_legacy\.network_fee, 0\)/);
  assert.doesNotMatch(forwardGuard, /coalesce\(v_legacy\.fee,\s*v_legacy\.network_fee/);
  assert.match(forwardGuard, /v_legacy\.total_deducted/);
  assert.match(forwardGuard, /v_onchain\.metadata->>'total_deducted'/);
  assert.match(forwardGuard, /v_onchain\.amount\s*\+\s*coalesce\(\(v_onchain\.metadata->>'fee'\)::numeric, v_onchain\.fee, 0\)/);
});

test('paired approval/rejection remains fail-closed on existing transaction hashes', () => {
  assert.match(forwardGuard, /DETAIL = 'WITHDRAWAL_ADMIN_PAIR_MISMATCH'/);
  assert.match(forwardGuard, /coalesce\(v_legacy\.tx_hash, ''\)/);
  assert.match(forwardGuard, /coalesce\(v_legacy\.txid, ''\)/);
  assert.match(forwardGuard, /coalesce\(v_onchain\.tx_hash, ''\)/);
});

test('rejection replay requires both the refund ledger and durable admin audit evidence', () => {
  assert.match(migration, /Administrative rejection refund ledger record does not match the canonical withdrawal/);
  assert.match(migration, /Rejected withdrawal is missing its administrative audit record/);
  assert.match(migration, /ADMIN_REJECTED_WITHDRAWAL/);
});

test('review RPC grants remain server-only', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.approve_withdrawal\(uuid,uuid\)[\s\S]*?FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.reject_withdrawal_pending_approval\(uuid,uuid,text\)[\s\S]*?FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.approve_withdrawal\(uuid,uuid\)[\s\S]*?TO service_role, postgres/i);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.reject_withdrawal_pending_approval\(uuid,uuid,text\)[\s\S]*?TO service_role, postgres/i);
});
