import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
const migration = readFileSync('supabase/migrations/20261203190000_fail_closed_on_inconsistent_existing_trade_dispute.sql', 'utf8');
test('migration patches exactly the canonical existing-dispute branch without replacing the rest of the function', () => {
  assert.match(migration, /public\.raise_trade_dispute\(uuid,uuid,text\)/);
  assert.match(migration, /pg_get_functiondef\(v_function_oid\)/);
  assert.match(migration, /v_definition := replace/);
  assert.match(migration, /v_old_block TEXT/);
  assert.match(migration, /EXECUTE v_definition/);
  assert.equal((migration.match(/Trade already disputed; idempotent success\./g) ?? []).length, 1);
});
test('already-disputed trade requires exactly one open case before idempotent success', () => {
  assert.match(migration, /SELECT COUNT\(\*\)::INTEGER, \(ARRAY_AGG\(id\)\)\[1\]/);
  assert.match(migration, /v_open_dispute_count INTEGER/);
  assert.match(migration, /v_open_dispute_count = 0/);
  assert.match(migration, /DISPUTED_TRADE_CASE_MISSING/);
  assert.match(migration, /v_open_dispute_count <> 1/);
  assert.match(migration, /DISPUTED_TRADE_MULTIPLE_OPEN_CASES/);
  assert.match(migration, /verified idempotent success/);
  const replacement = migration.split('v_new_block TEXT := replace($new$')[1]?.split('$new$,')[0] || '';
  assert.ok(replacement.length > 0);
  assert.doesNotMatch(replacement, /LIMIT 1/);
});
test('migration preflights and preserves the canonical RPC security boundary', () => {
  assert.equal((migration.match(/'search_path=""' = ANY\(v_config\)/g) ?? []).length, 2,
    'pre- and post-patch checks must compare the actual empty search_path value');
  assert.match(migration, /v_owner <> 'postgres'/);
  assert.match(migration, /v_security_definer IS DISTINCT FROM TRUE/);
  assert.match(migration, /has_function_privilege\('authenticated', v_function_oid, 'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('service_role', v_function_oid, 'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('anon', v_function_oid, 'EXECUTE'\)/);
});
