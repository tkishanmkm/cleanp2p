import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261220270000_enforce_internal_transfer_global_kill_switch.sql',
  'utf8',
);
const route = readFileSync('src/app/api/wallet/transfer/route.ts', 'utf8');
const rehearsal = readFileSync(
  'tests/rehearsal-internal-transfer-global-kill-switch.pg17.mjs',
  'utf8',
);

test('internal transfer migration preflights exact service-role-only SECURITY DEFINER contract', () => {
  assert.match(migration, /execute_internal_transfer\(uuid,text,text,numeric,text\)/);
  assert.match(migration, /v_owner IS DISTINCT FROM 'postgres'/);
  assert.match(migration, /v_secdef IS DISTINCT FROM TRUE/);
  assert.match(migration, /v_config IS DISTINCT FROM ARRAY\['search_path=""'\]::text\[\]/);
  assert.match(migration, /has_function_privilege\('anon',v_oid,'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('authenticated',v_oid,'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('service_role',v_oid,'EXECUTE'\)/);
});

test('database transfer RPC requires an explicit open global kill switch under a row lock', () => {
  assert.match(migration, /global_kill_switch_active IS FALSE/);
  assert.match(migration, /FOR SHARE/);
  assert.match(migration, /IF NOT FOUND THEN/);
  assert.match(migration, /PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/);
  assert.match(migration, /WAYONES_INTERNAL_TRANSFER_GLOBAL_KILL_SWITCH_V1/);
  assert.match(migration, /expected one emergency-mode anchor/);
});

test('transfer API checks the global switch before invoking the privileged RPC and fails closed', () => {
  const check = route.indexOf(".select('global_kill_switch_active')");
  const rpc = route.indexOf("admin.rpc('execute_internal_transfer'");
  assert.ok(check >= 0 && rpc > check);
  assert.match(route, /typeof platformSettings\.global_kill_switch_active !== 'boolean'/);
  assert.match(route, /PLATFORM_GLOBAL_KILL_SWITCH_UNAVAILABLE/);
  assert.match(route, /PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/);
  assert.match(route, /status: 423/);
  assert.match(route, /isProductionFundsMovementReleased\(\)/);
});

test('PG17 rehearsal covers enabled, disabled, NULL and missing switch while preserving service-role ACL', () => {
  assert.match(rehearsal, /20261220270000_enforce_internal_transfer_global_kill_switch\.sql/);
  assert.match(rehearsal, /VALUES \(1, TRUE\)/);
  assert.match(rehearsal, /global_kill_switch_active=FALSE/);
  assert.match(rehearsal, /global_kill_switch_active=NULL/);
  assert.match(rehearsal, /DELETE FROM public\.platform_settings/);
  assert.match(rehearsal, /service_role.*EXECUTE/);
  assert.match(rehearsal, /authenticated.*EXECUTE/);
});
