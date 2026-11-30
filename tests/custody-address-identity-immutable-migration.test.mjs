import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128183733_freeze_custody_address_identity.sql'),
  'utf8'
);

test('custody address identity fields are immutable on all three registries', () => {
  for (const table of ['wallets', 'deposit_addresses', 'user_deposit_addresses']) {
    assert.ok(sql.includes('CREATE TRIGGER trg_' + table + '_identity_immutable'));
    assert.ok(sql.includes('ON public.' + table));
  }
  for (const field of ['user_id', 'chain', 'address', 'derivation_index', 'network_code', 'asset_code']) {
    assert.ok(sql.includes("'" + field + "'"));
  }
  assert.ok(sql.includes('IS DISTINCT FROM'));
  assert.ok(sql.includes("USING ERRCODE='23514'"));
});

test('custody balance and status columns are deliberately not identity-locked', () => {
  assert.ok(!sql.includes("'balance'"));
  assert.ok(!sql.includes("'available_balance'"));
  assert.ok(!sql.includes("'reserved_balance'"));
  assert.ok(!sql.includes("'locked_balance'"));
  assert.ok(!sql.includes("'is_active'"));
  assert.ok(!sql.includes('BEFORE DELETE'));
  assert.ok(sql.includes("SET search_path = ''"));
  assert.match(sql, /COMMIT;\s*$/);
});
