import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261220260000_enforce_trade_creation_global_kill_switch.sql',
  'utf8',
);
const rehearsal = readFileSync(
  'tests/rehearsal-trade-global-kill-switch.pg17.mjs',
  'utf8',
);
const tradeMigration = readFileSync(
  'supabase/migrations/20261005040000_canonical_global_emergency_mode.sql',
  'utf8',
);

test('trade RPC migration preflights the exact production signature and security boundary', () => {
  assert.match(migration, /initiate_trade_with_escrow\(text,numeric,numeric,text,numeric,text,text,text,uuid\)/);
  assert.match(migration, /v_owner IS DISTINCT FROM 'postgres'/);
  assert.match(migration, /v_secdef IS DISTINCT FROM TRUE/);
  assert.match(migration, /search_path=""\.*/);
  assert.match(migration, /has_function_privilege\('authenticated', v_oid, 'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('service_role', v_oid, 'EXECUTE'\)/);
  assert.match(migration, /has_function_privilege\('anon', v_oid, 'EXECUTE'\)/);
});

test('direct authenticated P2P trade creation requires the canonical global kill switch to be explicitly open', () => {
  assert.match(migration, /column_name='global_kill_switch_active'[\s\S]{0,80}data_type='boolean'/);
  assert.match(migration, /ps\.global_kill_switch_active IS FALSE/);
  assert.match(migration, /PERFORM 1[\s\S]{0,260}FOR SHARE/);
  assert.match(migration, /IF NOT FOUND THEN[\s\S]{0,260}PLATFORM_GLOBAL_KILL_SWITCH_ACTIVE/);
  assert.match(migration, /WAYONES_TRADE_GLOBAL_KILL_SWITCH_V1/);
});

test('existing per-feature emergency, prevent-new-trades and maintenance controls remain intact', () => {
  assert.match(tradeMigration, /IF v_emergency_mode THEN/);
  assert.match(tradeMigration, /IF v_prevent_new_trades THEN/);
  assert.match(tradeMigration, /IF v_maintenance_mode THEN/);
  assert.match(migration, /v_anchor text := E'    IF v_emergency_mode THEN'/);
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.initiate_trade_with_escrow/);
  assert.doesNotMatch(migration, /REVOKE ALL ON FUNCTION public\.initiate_trade_with_escrow/);
});

test('rehearsal covers enabled/disabled/null/missing platform kill-switch rows and preserves existing RPC grants', () => {
  assert.match(rehearsal, /20261220260000_enforce_trade_creation_global_kill_switch\.sql/);
  assert.match(rehearsal, /global_kill_switch_active\) VALUES \(1, TRUE\)/);
  assert.match(rehearsal, /global_kill_switch_active=FALSE/);
  assert.match(rehearsal, /global_kill_switch_active=NULL/);
  assert.match(rehearsal, /DELETE FROM public\.platform_settings/);
  assert.match(rehearsal, /authenticated.*EXECUTE/);
  assert.match(rehearsal, /service_role.*EXECUTE/);
});
