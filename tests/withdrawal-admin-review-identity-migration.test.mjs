import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const path = 'supabase/migrations/20261106060000_harden_withdrawal_admin_review_identity_and_paired_state.sql';
const migration = readFileSync(path, 'utf8');

function extractDollarBlock(source, tag) {
  const marker = '$' + tag + '$';
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, 'missing opening ' + marker);
  const bodyStart = start + marker.length;
  const end = source.indexOf(marker, bodyStart);
  assert.notEqual(end, -1, 'missing closing ' + marker);
  return source.slice(bodyStart, end);
}

test('approval and rejection are bound to the active full-admin identity', () => {
  assert.match(migration, /public\.is_active_admin_identity\(p_admin_id\)/);
  assert.match(migration, /active full administrator is required to approve withdrawals/i);
  assert.match(migration, /active full administrator is required to reject withdrawals/i);
  assert.match(migration, /SECURITY DEFINER with an empty search_path/i);
});

test('approval and rejection compare both mirror destination fields against canonical destination', () => {
  for (const tag of ['approve_pair_new', 'reject_pair_new']) {
    const block = extractDollarBlock(migration, tag);
    assert.match(block, /v_legacy\.destination_address/);
    assert.match(block, /v_legacy\.to_address/);
    assert.match(block, /IS DISTINCT FROM nullif\(pg_catalog\.btrim\(v_onchain\.to_address\), ''\)/);
    assert.match(block, /nullif\(pg_catalog\.btrim\(v_onchain\.to_address\), ''\) IS NULL/);
  }
});

test('approval and rejection compare full deducted totals and metadata totals', () => {
  for (const tag of ['approve_pair_new', 'reject_pair_new']) {
    const block = extractDollarBlock(migration, tag);
    assert.match(block, /v_legacy\.total_deducted/);
    assert.match(block, /v_legacy\.amount \+ coalesce\(v_legacy\.fee, v_legacy\.network_fee, 0\)/);
    assert.match(block, /v_onchain\.metadata \? 'total_deducted'/);
    assert.match(block, /IS DISTINCT FROM \(v_onchain\.amount \+ coalesce/);
  }
});

test('paired approval/rejection remains fail-closed on existing transaction hashes', () => {
  assert.equal((migration.match(/DETAIL = 'WITHDRAWAL_ADMIN_PAIR_MISMATCH'/g) || []).length, 2);
  assert.match(migration, /coalesce\(v_legacy\.tx_hash, ''\).*IS NOT NULL/);
  assert.match(migration, /coalesce\(v_legacy\.txid, ''\).*IS NOT NULL/);
  assert.match(migration, /coalesce\(v_onchain\.tx_hash, ''\).*IS NOT NULL/);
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
