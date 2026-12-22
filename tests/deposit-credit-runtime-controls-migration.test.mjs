import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261220250000_enforce_deposit_credit_runtime_controls.sql',
  'utf8',
);
const kytMigration = readFileSync(
  'supabase/migrations/20261217130000_publicaml_kyt_audit_and_deposit_credit_gate.sql',
  'utf8',
);
const confirmations = readFileSync('src/jobs/confirmationsWorker.ts', 'utf8');
const confirmationRoute = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
const rehearsal = readFileSync('tests/rehearsal-publicaml-kyt-credit-gate.pg17.mjs', 'utf8');

test('deposit-credit runtime migration preflights the exact global and asset/network controls', () => {
  assert.match(migration, /public\.platform_settings/);
  assert.match(migration, /global_kill_switch_active boolean/);
  assert.match(migration, /public\.asset_networks/);
  assert.match(migration, /asset_code text/);
  assert.match(migration, /network_code text/);
  assert.match(migration, /is_enabled boolean/);
  assert.match(migration, /is_deposit_enabled boolean/);
  assert.match(migration, /v_global_kill_switch IS DISTINCT FROM FALSE/);
  assert.match(migration, /v_asset_enabled IS DISTINCT FROM TRUE/);
  assert.match(migration, /v_deposit_enabled IS DISTINCT FROM TRUE/);
  assert.match(migration, /IF NOT FOUND/);
  assert.doesNotMatch(migration, /COALESCE\([^)]*global_kill_switch_active[^)]*,\s*FALSE\)/);
});

test('runtime helper is private, postgres-owned, SECURITY DEFINER and has an empty search path', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.deposit_credit_runtime_controls_allow/);
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(migration, /ALTER FUNCTION public\.deposit_credit_runtime_controls_allow\(text, text\) OWNER TO postgres/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.deposit_credit_runtime_controls_allow\(text, text\)\s+FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /FOR SHARE/);
  assert.match(migration, /has_function_privilege\('service_role', v_function_oid, 'EXECUTE'\)/);
});

test('the database KYT trigger enforces the runtime controls after KYT approval and before credit commits', () => {
  assert.match(kytMigration, /CREATE TRIGGER trg_onchain_deposit_credit_requires_kyt/);
  assert.match(migration, /WAYONES_DEPOSIT_RUNTIME_CONTROLS_V1/);
  assert.match(migration, /deposit_credit_runtime_controls_allow\(NEW\.asset_symbol, NEW\.network\)/);
  assert.match(migration, /DEPOSIT_PROCESSING_DISABLED/);
  assert.match(migration, /expected exactly one known KYT approval tail/);
  assert.match(migration, /pg_get_functiondef\(v_function_oid\)/);
});

test('environment worker approval flag and PublicAML screening remain separate defense layers', () => {
  assert.match(confirmations, /resolveWorkerFeatureFlags\(process\.env\)\.depositConfirmations/);
  assert.match(confirmationRoute, /resolveWorkerFeatureFlags\(process\.env\)\.depositConfirmations/);
  const screenAt = confirmations.indexOf('screenOnchainOperation({');
  const auditAt = confirmations.indexOf("from('onchain_kyt_screenings').insert({", screenAt);
  const creditAt = confirmations.indexOf("rpc('process_deposit_atomic_with_lease'", screenAt);
  assert.ok(screenAt >= 0 && auditAt > screenAt && creditAt > auditAt);
});

test('PG17 rehearsal proves both global kill-switch and exact network deposit-enable denial', () => {
  assert.match(rehearsal, /20261220250000_enforce_deposit_credit_runtime_controls\.sql/);
  assert.match(rehearsal, /global_kill_switch_active=FALSE/);
  assert.match(rehearsal, /is_deposit_enabled=TRUE/);
  assert.match(rehearsal, /DEPOSIT_PROCESSING_DISABLED/);
});
