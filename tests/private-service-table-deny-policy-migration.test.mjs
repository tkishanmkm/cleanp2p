import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migration = readFileSync(join(
  process.cwd(),
  'supabase/migrations/20261215070417_explicit_deny_policies_for_private_service_tables.sql'
), 'utf8');

const TABLES = [
  'ad_inventory_allocations','ad_inventory_events','ad_inventory_reservations',
  'ad_offline_open_attempts','admin_audit_logs','confirmed_sweep_finality_incidents',
  'confirmed_sweep_finality_monitor','deposit_chain_integrity_events',
  'financial_idempotency_keys','gas_funding_operations','hot_wallet_nonces',
  'kyc_webhook_events','p2p_orders','support_admin_activity',
  'support_admin_dispute_recommendations','support_admin_emergency_sessions',
  'support_admin_grants','support_admin_kyc_retry_grants',
  'sweep_operation_audit_events','sweep_operations','trade_system_events',
  'user_feedbacks','utxo_sweep_conflict_proofs','utxo_sweep_finality_proofs',
];

test('private service tables migration covers the exact 24-table preflight inventory', () => {
  const preflight = migration.slice(migration.indexOf('DO $preflight$'), migration.indexOf('$preflight$;') + 12);
  assert.ok(preflight.includes("rolname='service_role' AND rolbypassrls"));
  assert.ok(preflight.includes("rolname='postgres' AND rolbypassrls"));
  assert.ok(preflight.includes("rolname IN ('anon','authenticated')"));
  for (const table of TABLES) {
    assert.ok(preflight.includes("'" + table + "'"), 'Missing fail-closed preflight for ' + table);
  }
  assert.equal(TABLES.length,24);
});

test('private service table policies are restrictive deny-all policies for PUBLIC', () => {
  assert.match(migration,/AS RESTRICTIVE FOR ALL TO PUBLIC USING \(false\) WITH CHECK \(false\)/i);
  assert.match(migration,/p\.permissive='RESTRICTIVE'/);
  assert.match(migration,/p\.qual='false'/);
  assert.match(migration,/p\.with_check='false'/);
  assert.match(migration,/v_count integer/);
  assert.match(migration,/Application\/PUBLIC table access appeared/);
});
