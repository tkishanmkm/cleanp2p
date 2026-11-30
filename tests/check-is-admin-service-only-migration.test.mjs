import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128190302_restrict_check_is_admin_to_service_role.sql'),
  'utf8'
);

test('check_is_admin is no longer a browser-callable SECURITY DEFINER RPC', () => {
  assert.match(sql, /public\.check_is_admin\(uuid,uuid\)/);
  assert.match(sql, /FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /TO service_role, postgres/);
  assert.match(sql, /p_user_id <> v_auth_uid/);
  assert.match(sql, /user_uuid <> v_auth_uid/);
  assert.match(sql, /v_is_banned OR v_is_suspended/);
  assert.match(sql, /COMMIT;\s*$/);
});

test('service-only admin balance wrapper remains executable only by the backend', () => {
  assert.match(sql, /public\.admin_adjust_balance\(uuid,uuid,text,text,numeric,text\)/);
  assert.match(sql, /Admin balance wrapper is not service-role-only/);
});
