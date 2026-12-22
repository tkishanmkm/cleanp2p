import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (name) => readFileSync(`supabase/migrations/${name}`, 'utf8').replaceAll(String.fromCharCode(13), '');

function extractValuesTargets(sql) {
  return sql
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith("('public."))
    .map((line) => line.slice(2, line.lastIndexOf("')")));
}

test('trade and admin RPC hardening migrations require the exact live definitions before replacing role-GUC fallback', () => {
  const trade = read('20261219200000_harden_trade_rpc_service_role_jwt_fallback.sql');
  const admin = read('20261219201000_harden_admin_login_service_role_jwt.sql');
  for (const file of [trade, admin]) {
    assert.ok(file.includes('BEGIN;'));
    assert.ok(file.includes('COMMIT;'));
    assert.ok(file.includes('current_setting'));
    assert.ok(file.includes('auth.role()'));
    assert.ok(file.includes('pg_get_functiondef'));
    assert.ok(file.includes('refusing rewrite'));
  }
  for (const signature of [
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)',
    'public.mark_p2p_trade_paid(uuid,uuid,text)',
    'public.cancel_p2p_trade(uuid,uuid,text)',
    'public.raise_trade_dispute(uuid,uuid,text)',
  ]) assert.ok(trade.includes(signature), `trade target missing: ${signature}`);
  assert.ok(admin.includes('public.verify_admin_login(uuid,uuid)'));
  assert.ok(admin.includes("pg_get_userbyid(p.proowner) = 'postgres'"));
  assert.ok(admin.includes('p.prosecdef IS TRUE'));
  assert.ok(admin.includes("ARRAY['search_path=\"\"']"));
  assert.ok(admin.includes("has_function_privilege('service_role'"));
  assert.ok(admin.includes("has_function_privilege('authenticated'"));
  assert.ok(admin.includes("has_function_privilege('anon'"));
  assert.ok(admin.includes('p_user_uuid'));
  assert.ok(admin.includes('public.is_active_admin_identity(v_uid)'));
});

test('withdrawal worker and reservation migrations target the exact deployed service-only routines', () => {
  const worker = read('20261219203000_harden_withdrawal_worker_service_role_jwt.sql');
  const reservation = read('20261219204000_harden_withdrawal_reservation_service_role_jwt.sql');
  const workerTargets = extractValuesTargets(worker);
  const reservationTargets = extractValuesTargets(reservation);
  assert.equal(workerTargets.length, 14, 'withdrawal worker target list changed; re-audit exact production call graph');
  assert.equal(reservationTargets.length, 4, 'withdrawal reservation target list changed; re-audit wrapper/raw ACL');
  for (const file of [worker, reservation]) {
    assert.ok(file.includes("has_function_privilege('service_role'"));
    assert.ok(file.includes("has_function_privilege('anon'"));
    assert.ok(file.includes("has_function_privilege('authenticated'"));
    assert.ok(file.includes('search_path=""'));
    assert.ok(file.includes("current_setting(''role'', true)"));
    assert.ok(file.includes("auth.role() IS DISTINCT FROM 'service_role'"));
    assert.ok(file.includes('Unexpected service-role guard'));
  }
  assert.ok(reservation.includes('20261219135042 migration deliberately makes the raw'));
  assert.ok(reservation.includes('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'));
  assert.ok(reservation.includes('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)'));
});

test('deposit and sweep worker migration exactly matches the current EVM gas receipt worker RPC signature', () => {
  const migration = read('20261219205000_harden_deposit_sweep_worker_service_role_jwt.sql');
  const worker = readFileSync('src/jobs/sweeperWorker.ts', 'utf8').replaceAll(String.fromCharCode(13), '');
  const expected = 'public.record_evm_gas_funding_receipt(uuid,text,text,smallint,integer,numeric,numeric,bigint,text)';
  const stale = 'public.record_evm_gas_funding_receipt(uuid,text,smallint,integer,numeric,numeric,bigint,text)';
  const targets = extractValuesTargets(migration);
  assert.equal(targets.length, 30, 'deposit/sweep RPC target list changed; re-audit all deployed worker callers');
  assert.ok(targets.includes(expected), 'JWT migration must target the current 9-argument EVM gas receipt RPC');
  assert.ok(!targets.includes(stale), 'stale 8-argument gas receipt overload must not be targeted');
  assert.ok(worker.includes("rpc('record_evm_gas_funding_receipt'"));
  assert.ok(migration.includes("has_function_privilege('service_role'"));
  assert.ok(migration.includes("has_function_privilege('anon'"));
  assert.ok(migration.includes("has_function_privilege('authenticated'"));
  assert.ok(migration.includes('search_path=""'));
  assert.ok(migration.includes("auth.role() IS DISTINCT FROM 'service_role'"));
});

test('financial table MAINTAIN revocation does not revoke application reads or service writes', () => {
  const migration = read('20261219202000_revoke_browser_maintain_financial_tables.sql');
  assert.ok(migration.includes('BEGIN;'));
  assert.ok(migration.includes('REVOKE MAINTAIN'));
  assert.ok(migration.includes('ON TABLE public.ads, public.p2p_ads, public.transfers'));
  assert.ok(migration.includes('FROM PUBLIC, anon, authenticated'));
  assert.ok(migration.includes('REVOKE SELECT\n  ON TABLE public.transfers\n  FROM PUBLIC, anon;'));
  assert.ok(!migration.includes('REVOKE SELECT\n  ON TABLE public.transfers\n  FROM PUBLIC, anon, authenticated;'));
  assert.ok(migration.includes('COMMIT;'));
});
