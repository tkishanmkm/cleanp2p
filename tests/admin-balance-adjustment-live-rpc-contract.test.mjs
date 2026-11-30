import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const helper = readFileSync('src/lib/admin-balance-adjustment.ts', 'utf8');
const migration = readFileSync('supabase/migrations/20261103105556_create_atomic_admin_wallet_asset_adjustment.sql', 'utf8');

test('admin wallet adjustment calls the deployed canonical RPC with exact PostgREST argument names', () => {
  assert.match(helper, /rpc\('admin_adjust_wallet_asset_balance'/);
  assert.match(helper, /p_admin_id: input\.adminId/);
  assert.match(helper, /p_target_user_id: input\.targetUserId/);
  assert.match(helper, /p_asset_symbol: asset/);
  assert.match(helper, /p_action: action/);
  assert.match(helper, /p_idempotency_key: `admin_balance_adjust:\$\{input\.requestId\}`/);
  assert.doesNotMatch(helper, /admin_adjust_balance_atomic|p_asset: asset|p_request_id: input\.requestId/);
});

test('caller only reports confirmed success fields returned after the SQL transaction commits its ledger and audit rows', () => {
  assert.match(migration, /INSERT INTO public\.ledger_entries/);
  assert.match(migration, /INSERT INTO public\.admin_audit_logs/);
  assert.match(migration, /RETURN pg_catalog\.jsonb_build_object\([\s\S]*?'success', true[\s\S]*?'new_balance'/);
  assert.match(helper, /data\.success !== true/);
  assert.match(helper, /data\.new_balance === undefined/);
  assert.match(helper, /data\.currency[\s\S]*?data\.action/);
  assert.match(helper, /audit_logged: true as const/);
  assert.doesNotMatch(helper, /data\.audit_logged/);
});

test('feature gate stays closed by default and caller validation stays within deployed RPC bounds', () => {
  assert.match(helper, /PAXONES_ATOMIC_ADMIN_BALANCE_ENABLED !== 'true'/);
  assert.ok(helper.indexOf("PAXONES_ATOMIC_ADMIN_BALANCE_ENABLED !== 'true'") < helper.indexOf('getSupabaseAdminClient()'));
  assert.match(helper, /reason\.length < 10 \|\| reason\.length > 500/);
  assert.match(helper, /Number\(exactAmount\.decimal\) > 500000/);
});

test('deployed SQL function remains restricted to the trusted service role', () => {
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = ''/i);
  assert.match(migration, /REVOKE ALL[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /GRANT EXECUTE[\s\S]*TO service_role/);
});
