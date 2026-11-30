import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261129200558_quarantine_orphaned_deposit_addresses.sql', 'utf8');

test('orphan address quarantine refuses addresses referenced by deposits or sweeps', () => {
  assert.match(migration, /public\.onchain_deposits/);
  assert.match(migration, /public\.deposits/);
  assert.match(migration, /public\.sweep_operations/);
  assert.match(migration, /RAISE EXCEPTION/);
});

test('only active rows without any auth/profile owner are quarantined', () => {
  assert.match(migration, /d\.is_active IS TRUE/);
  assert.match(migration, /NOT EXISTS \(SELECT 1 FROM auth\.users/);
  assert.match(migration, /NOT EXISTS \(SELECT 1 FROM public\.profiles/);
  assert.match(migration, /is_active = FALSE/);
  assert.match(migration, /status = 'orphaned'/);
});
