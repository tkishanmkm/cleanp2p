import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const migrationPath = path.join(
  process.cwd(),
  'supabase/migrations/20261217110000_database_p2p_production_release_interlocks.sql',
);
const sql = fs.readFileSync(migrationPath, 'utf8');

test('database P2P release gate defaults closed in a non-API private schema', () => {
  assert.match(sql, /CREATE SCHEMA IF NOT EXISTS private/i);
  assert.match(sql, /new_p2p_trades_enabled boolean NOT NULL DEFAULT false/i);
  assert.match(sql, /p2p_advertisements_enabled boolean NOT NULL DEFAULT false/i);
  assert.match(sql, /ALTER TABLE private\.production_p2p_release_gate ENABLE ROW LEVEL SECURITY/i);
  assert.match(
    sql,
    /REVOKE ALL ON TABLE private\.production_p2p_release_gate FROM PUBLIC, anon, authenticated, service_role/i,
  );
  assert.match(sql, /REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role/i);
});

test('direct trade inserts require the private release bit and canonical platform controls', () => {
  assert.match(sql, /private\.assert_p2p_production_release\('new_trade'\)/i);
  assert.match(sql, /BEFORE INSERT ON public\.trades/i);
  assert.match(sql, /prevent_new_trades/i);
  assert.match(sql, /global_kill_switch_active IS FALSE/i);
  assert.match(sql, /emergency_mode/i);
  assert.match(sql, /maintenance_mode/i);
  assert.match(sql, /PRODUCTION_P2P_TRADE_RELEASE_DISABLED/i);
});

test('active ad inserts and re-publication require the private advertisement release bit', () => {
  assert.match(sql, /private\.assert_p2p_production_release\('advertisements'\)/i);
  assert.match(sql, /BEFORE INSERT OR UPDATE OF active, is_active, status ON public\.ads/i);
  assert.match(sql, /BEFORE INSERT OR UPDATE OF active, is_active, status ON public\.p2p_ads/i);
  assert.match(sql, /prevent_new_ads/i);
  assert.match(sql, /PRODUCTION_P2P_ADS_RELEASE_DISABLED/i);
});

test('release-gate helper functions are not exposed to API roles', () => {
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION private\.assert_p2p_production_release\(text\)\s+FROM PUBLIC, anon, authenticated, service_role/i,
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION private\.enforce_p2p_trade_production_release\(\)\s+FROM PUBLIC, anon, authenticated, service_role/i,
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION private\.enforce_p2p_advertisement_production_release\(\)\s+FROM PUBLIC, anon, authenticated, service_role/i,
  );
});

test('migration is forward-only and leaves existing trade settlement and user records untouched', () => {
  assert.match(sql.trim(), /^-- WAYONES:[\s\S]*BEGIN;[\s\S]*COMMIT;$/);
  assert.doesNotMatch(sql, /DROP TABLE|TRUNCATE|DELETE FROM public\.(trades|profiles|wallets|ledger_entries)/i);
  assert.doesNotMatch(sql, /UPDATE public\.(trades|profiles|wallets|ledger_entries)/i);
});
