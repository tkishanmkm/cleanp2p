import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128190133_public_platform_control_flags_invoker.sql'),
  'utf8'
);

test('public platform control RPC uses invoker security and an allowlisted RLS policy', () => {
  assert.match(sql, /SECURITY INVOKER/i);
  assert.match(sql, /USING \(key IN \('emergency_mode','maintenance_mode','prevent_user_login'\)\)/);
  assert.match(sql, /GRANT SELECT \(key, value\)[\s\S]*TO anon, authenticated/);
  assert.match(sql, /REVOKE ALL PRIVILEGES ON TABLE public\.system_settings[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.get_public_platform_control_flags\(\)[\s\S]*TO anon, authenticated, service_role, postgres/);
  assert.match(sql, /SET search_path = ''/);
});

test('public control RPC does not expose non-operational system settings', () => {
  assert.ok(sql.includes("'emergency_mode'"));
  assert.ok(sql.includes("'maintenance_mode'"));
  assert.ok(sql.includes("'prevent_user_login'"));
  assert.doesNotMatch(sql, /GRANT SELECT ON TABLE public\.system_settings TO anon/i);
  assert.doesNotMatch(sql, /GRANT SELECT ON TABLE public\.system_settings TO authenticated/i);
  assert.match(sql, /COMMIT;\s*$/);
});
