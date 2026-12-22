import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261219205000_harden_deposit_sweep_worker_service_role_jwt.sql', import.meta.url),
  'utf8',
);

test('worker JWT hardening covers all 30 exact worker RPC signatures', () => {
  const signatures = [...migration.matchAll(/\('public\.[^']+'\)/g)].map(match => match[0]);
  assert.equal(signatures.length, 30);
  assert.equal(new Set(signatures).size, 30);
});

test('worker guard accepts only the trusted JWT claim and rejects session-role fallback', () => {
  assert.ok(migration.includes("v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;"));
  assert.ok(migration.includes('v_legacy_pattern text := $pattern$'));
  assert.ok(migration.includes("current_setting[(]'role',[[:space:]]*true[)]"));
  assert.ok(migration.includes('v_hardened_count <> 1'));
  assert.ok(migration.includes("current_setting(''role'', true)"));
});

test('migration preflights service-role-only ACL, SECURITY DEFINER and empty search_path before rewriting', () => {
  assert.ok(migration.includes("has_function_privilege('service_role', v_signature, 'EXECUTE')"));
  assert.ok(migration.includes("has_function_privilege('anon', v_signature, 'EXECUTE')"));
  assert.ok(migration.includes("has_function_privilege('authenticated', v_signature, 'EXECUTE')"));
  assert.ok(migration.includes('v_is_definer'));
  assert.ok(migration.includes("v_config @> ARRAY['search_path=\"\"']"));
});
