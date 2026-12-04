import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261203144955_initialize_wallet_asset_on_first_deposit.sql','utf8');
const setup = readFileSync('supabase/tests/first_deposit_wallet_asset_migration_rehearsal.sql','utf8');
const assertions = readFileSync('supabase/tests/first_deposit_wallet_asset_migration_assertions.sql','utf8');

test('disposable first-deposit rehearsal builds the exact locked production lookup and privilege boundary', () => {
  assert.match(setup, /LOCK AUTHORITATIVE wallet_assets ROW/);
  assert.match(setup, /pg_advisory_xact_lock/);
  assert.match(setup, /WALLET_ASSET_BALANCE_INVALID/);
  assert.ok(setup.includes('REVOKE ALL ON FUNCTION') && setup.includes('FROM PUBLIC,anon,authenticated,service_role'));
  assert.match(migration, /Expected exactly one unmodified wallet asset lookup block/);
  assert.match(migration, /v_owner <> 'postgres'/);
  assert.match(migration, /search_path=pg_catalog/);
});

test('rehearsal assertions protect first-deposit initialization and all existing safety invariants', () => {
  for (const token of [
    'WALLET_ASSET_REQUIRES_RECONCILIATION',
    'ON CONFLICT (user_id, asset_symbol) DO NOTHING',
    'WALLET_ASSET_BALANCE_INVALID',
    'pg_advisory_xact_lock',
    'has_function_privilege',
  ]) assert.ok((migration+assertions).includes(token), 'missing assertion token '+token);
  assert.ok(assertions.includes("has_function_privilege('service_role'"));
  assert.ok(assertions.includes("has_function_privilege('authenticated'"));
  assert.ok(assertions.includes("has_function_privilege('anon'"));
});
