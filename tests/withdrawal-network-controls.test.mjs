import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261220300000_harden_withdrawal_network_controls_and_jwt.sql', import.meta.url),
  'utf8',
);
const service = readFileSync(
  new URL('../src/lib/services/withdrawalService.ts', import.meta.url),
  'utf8',
);
const worker = readFileSync(
  new URL('../src/jobs/withdrawalWorker.ts', import.meta.url),
  'utf8',
);

test('withdrawal migration covers the exact four privileged RPC signatures', () => {
  const signatures = [
    'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)',
    'public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)',
    'public.claim_pending_withdrawals(integer,text)',
    'public.approve_withdrawal(uuid,uuid)',
  ];
  for (const signature of signatures) assert.ok(migration.includes(signature), signature);
  assert.equal(new Set(signatures).size, 4);
});

test('all four withdrawal RPCs replace session-role fallback with signed JWT-only service role', () => {
  assert.ok(migration.includes("v_legacy_pattern text := $pattern$"));
  assert.ok(migration.includes("v_hardened_guard text := $hardened$IF auth.role() IS DISTINCT FROM 'service_role' THEN$hardened$;"));
  assert.ok(migration.includes("regexp_replace(v_definition,v_legacy_pattern,v_hardened_guard,'g')"));
  assert.ok(migration.includes("position('current_setting(''role'', true)' in v_definition)>0"));
});

test('request reservation fails closed unless the exact asset/network is enabled for withdrawals', () => {
  assert.ok(migration.includes('WAYONES_WITHDRAWAL_NETWORK_REGISTRY_V1'));
  assert.ok(migration.includes('an.is_enabled IS TRUE'));
  assert.ok(migration.includes('an.is_withdrawal_enabled IS TRUE'));
  assert.ok(migration.includes('FOR SHARE'));
  assert.ok(migration.includes('idempotent wrapper no longer delegates to canonical request_withdrawal'));
});

test('withdrawal queue CTE materializes and locks only enabled asset/network pairs', () => {
  assert.ok(migration.includes('WAYONES_WITHDRAWAL_CLAIM_NETWORK_REGISTRY_V1'));
  assert.ok(migration.includes('eligible_networks AS MATERIALIZED'));
  assert.ok(migration.includes('JOIN eligible_networks AS en'));
  assert.ok(migration.includes('FOR SHARE'));
  assert.ok(migration.includes('en.asset_code = pg_catalog.upper(pg_catalog.btrim(w.asset_symbol))'));
  assert.ok(migration.includes('en.network_code = pg_catalog.upper(pg_catalog.btrim(w.network))'));
});

test('admin approval requires canonical full-admin identity and all platform/system/network controls', () => {
  assert.ok(migration.includes('WAYONES_WITHDRAWAL_APPROVAL_NETWORK_GATE_V1'));
  assert.ok(migration.includes('public.is_active_full_admin_actor(p_admin_id)'));
  assert.ok(migration.includes('support_admin_grants'));
  assert.ok(migration.includes('acquire_support_admin_actor_lock(p_admin_id)'));
  assert.ok(migration.includes('ps.global_kill_switch_active IS FALSE'));
  assert.ok(migration.includes('ps.withdrawals_enabled IS TRUE'));
  assert.ok(migration.includes("ss.key = 'prevent_withdrawals'"));
  assert.ok(migration.includes("ss.key = 'emergency_mode'"));
  assert.ok(migration.includes('ps.utxo_withdrawals_enabled IS TRUE'));
});

test('withdrawal request service checks the exact per-network withdrawal flag', () => {
  assert.ok(service.includes(".select('asset_code, network_code, is_enabled, is_withdrawal_enabled, min_withdrawal')"));
  assert.ok(service.includes('networkConfig.is_withdrawal_enabled !== true'));
});

test('worker rechecks global, legacy, UTXO and exact network controls before signing or broadcast', () => {
  assert.ok(worker.includes('async function isWithdrawalDispatchAllowed(assetSymbol: string, network: string)'));
  assert.ok(worker.includes(".select('global_kill_switch_active, withdrawals_enabled, utxo_withdrawals_enabled')"));
  assert.ok(worker.includes(".in('key', ['prevent_withdrawals', 'emergency_mode'])"));
  assert.ok(worker.includes(".select('is_enabled, is_withdrawal_enabled')"));
  assert.equal([...worker.matchAll(/await isWithdrawalDispatchAllowed\(assetSymbol, network\)/g)].length, 7);
});

test('each of the six actual broadcast calls has an immediately preceding fail-closed control recheck', () => {
  const calls = [...worker.matchAll(/const (?:rebroadcast|sent) = await (?:broadcastSignedTrc20Transfer|broadcastSignedUtxoWithdrawal|provider\.broadcastTransaction)\(/g)];
  assert.equal(calls.length, 6);
  for (const call of calls) {
    const preceding = worker.slice(Math.max(0, call.index - 650), call.index);
    assert.ok(preceding.includes('await isWithdrawalDispatchAllowed(assetSymbol, network)'), 'missing guard before ' + call[0]);
  }
});
