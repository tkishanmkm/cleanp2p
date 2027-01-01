import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const sql = readFileSync(
  'supabase/migrations/20261031110000_lock_down_system_settings_access.sql',
  'utf8'
);
const publicControlMigration = readFileSync(
  'supabase/migrations/20261128190133_public_platform_control_flags_invoker.sql',
  'utf8'
);
const middleware = readFileSync('src/middleware.ts', 'utf8');
const serverSettings = readFileSync('src/lib/platform-settings.ts', 'utf8');

assert.match(sql, /REVOKE ALL PRIVILEGES ON TABLE public\.system_settings FROM PUBLIC, anon, authenticated/i);
assert.match(sql, /GRANT SELECT \(key, value\) ON TABLE public\.system_settings TO anon, authenticated/i);
assert.match(sql, /GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public\.system_settings TO service_role/i);
assert.match(sql, /DROP POLICY IF EXISTS "system_settings_select_policy"/i);
assert.match(sql, /DROP POLICY IF EXISTS "system_settings_admin_mutate_policy"/i);

assert.match(publicControlMigration, /CREATE POLICY public_platform_control_flags_read/);
assert.match(publicControlMigration, /key IN \('emergency_mode','maintenance_mode','prevent_user_login'\)/);
const publicRpcStart = publicControlMigration.indexOf('CREATE OR REPLACE FUNCTION public.get_public_platform_control_flags');
assert.ok(publicRpcStart >= 0);
const publicRpc = publicControlMigration.slice(publicRpcStart);
assert.match(publicRpc, /SECURITY INVOKER/);
assert.match(publicRpc, /SET search_path = ''/);
assert.match(publicRpc, /GRANT EXECUTE ON FUNCTION public\.get_public_platform_control_flags\(\)[\s\S]*TO anon, authenticated, service_role, postgres/);
assert.doesNotMatch(publicRpc, /SECURITY DEFINER/);
assert.match(publicControlMigration, /REVOKE ALL PRIVILEGES ON TABLE public\.system_settings[\s\S]*FROM PUBLIC, anon, authenticated/);

assert.match(middleware, /\.rpc\(\s*'get_public_platform_control_flags'/);
assert.match(middleware, /const readControlFlag = \(key: string\)/);
assert.match(middleware, /sysSettingsError/);
assert.match(middleware, /emergency_mode/);
assert.match(middleware, /maintenance_mode/);
assert.match(middleware, /prevent_user_login/);
assert.doesNotMatch(middleware, /\.from\(['"]system_settings['"]\)/i);
assert.doesNotMatch(middleware, /\.rpc\('get_platform_access_controls'\)/i);

assert.match(serverSettings, /getSupabaseAdminClient\(\)/);
assert.match(serverSettings, /\.from\("system_settings"\)/);
for (const key of [
  'emergency_mode',
  'prevent_new_trades',
  'prevent_withdrawals',
  'prevent_transfers',
  'prevent_new_ads',
  'prevent_user_login',
  'prevent_new_signups',
  'maintenance_mode',
]) {
  assert.ok(serverSettings.includes('"' + key + '"'), 'Missing server-side platform control: ' + key);
}

console.log('PASS: middleware uses the invoker-security allowlisted control RPC; server-only operational controls remain service-role-backed.');
