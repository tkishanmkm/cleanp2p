import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261215080607_harden_trade_admin_identity_and_account_hold.sql', 'utf8');

test('maintenance bypass uses canonical active-admin identity', () => {
  assert.match(migration, /4932a86e9dc0c93d82c379f5a908ea60/);
  assert.match(migration, /40dab5cb3fd4dc34a42cafee593580b5/);
  assert.match(migration, /v_is_caller_admin := public\.is_active_admin_identity\(v_effective_caller\)/);
  assert.match(migration, /WAYONES_ACTIVE_ADMIN_MAINTENANCE_BYPASS_V1/);
});

test('caller and counterparty are blocked on hold and inactive profile status', () => {
  assert.match(migration, /WAYONES_TRADE_ACCOUNT_HOLD_GUARD_CALLER_V1/);
  assert.match(migration, /WAYONES_TRADE_ACCOUNT_HOLD_GUARD_COUNTERPARTY_V1/);
  assert.ok((migration.match(/COALESCE\(p\.is_on_hold, FALSE\)/g) ?? []).length >= 2);
  assert.ok((migration.match(/LOWER\(COALESCE\(p\.status::text, ''\)\) <> 'active'/g) ?? []).length >= 2);
});

test('patch is pinned to audited RPC and preserves execution boundaries', () => {
  assert.match(migration, /public\.initiate_trade_with_escrow\(text,numeric,numeric,text,numeric,text,text,text,uuid\)/);
  assert.match(migration, /v_acl IS DISTINCT FROM '\{postgres=X\/postgres,authenticated=X\/postgres,service_role=X\/postgres\}'/);
  assert.match(migration, /ARRAY\['search_path=""'\]/);
  assert.match(migration, /has_function_privilege\('authenticated'/);
  assert.match(migration, /has_function_privilege\('service_role'/);
  assert.match(migration, /has_function_privilege\('anon'/);
  assert.match(migration, /EXECUTE v_patched/);
  assert.match(migration, /Trade authorization hardening postflight failed/);
});
