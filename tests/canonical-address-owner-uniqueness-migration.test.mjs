import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sql = readFileSync(
  path.join(root, 'supabase', 'migrations', '20261128191012_enforce_canonical_address_owner_uniqueness.sql'),
  'utf8'
);

test('canonical address keys match EVM, Bech32 and Base58 case semantics', () => {
  assert.ok(sql.includes("IF v_address ~ '^0x[0-9a-fA-F]{40}$' THEN"));
  assert.ok(sql.includes("IF v_lower ~ '^(bc1|tb1|bcrt1|ltc1)' THEN"));
  assert.ok(sql.includes('Mixed-case Bech32 custody addresses are invalid.'));
  assert.ok(sql.includes('Invalid Bech32 custody address.'));
  assert.ok(sql.includes('RETURN v_address;'));
  assert.ok(sql.includes('Base58Check is case-sensitive'));
});

test('all address registries have canonical uniqueness and cross-owner triggers', () => {
  assert.ok(sql.includes('uq_wallets_canonical_address'));
  assert.ok(sql.includes('uq_deposit_addresses_canonical_address'));
  assert.ok(sql.includes('idx_user_deposit_addresses_canonical'));
  for (const table of ['wallets','deposit_addresses','user_deposit_addresses','profiles']) {
    assert.ok(sql.includes('trg_' + table + '_cross_registry_owner_guard'));
  }
  assert.ok(sql.includes('pg_advisory_xact_lock'));
  assert.ok(sql.includes('DEPOSIT_ADDRESS_OWNER_CONFLICT'));
  assert.ok(sql.includes('profiles AS p'));
  assert.match(sql, /COMMIT;\s*$/);
});

test('existing canonical data is checked before uniqueness indexes are replaced', () => {
  assert.ok(sql.includes('Existing duplicate canonical address keys'));
  assert.ok(sql.includes('Existing cross-registry owner conflicts'));
  assert.ok(sql.includes('DROP INDEX IF EXISTS public.idx_user_deposit_addresses_canonical'));
});
