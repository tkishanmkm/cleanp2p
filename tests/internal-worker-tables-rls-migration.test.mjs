import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migrationPath = join(
  process.cwd(),
  'supabase',
  'migrations',
  '20261211180000_enable_rls_on_internal_worker_tables.sql'
);

const INTERNAL_TABLES = [
  'wallet_cron_auth',
  'wallet_cron_state',
  'wallet_cron_runs',
  'deposit_confirmation_worker_auth',
  'deposit_confirmation_worker_requests',
];

test('internal worker tables RLS migration validates prerequisites and locks down all 5 tables', () => {
  const sql = readFileSync(migrationPath, 'utf8');
  assert.match(sql, /\bBEGIN;/);
  assert.match(sql, /\bCOMMIT;/);
  assert.match(sql, /to_regnamespace\('internal'\)\s+IS\s+NULL/i);
  assert.match(
    sql,
    /REVOKE\s+ALL\s+ON\s+SCHEMA\s+internal\s+FROM\s+PUBLIC,\s*anon,\s*authenticated,\s*service_role/i
  );

  for (const table of INTERNAL_TABLES) {
    assert.match(
      sql,
      new RegExp(`ALTER\\s+TABLE\\s+internal\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'),
      `Missing ENABLE ROW LEVEL SECURITY for internal.${table}`
    );
    assert.match(
      sql,
      new RegExp(`ON\\s+internal\\.${table}[\\s\\S]*?AS\\s+RESTRICTIVE[\\s\\S]*?USING\\s*\\(false\\)[\\s\\S]*?WITH\\s+CHECK\\s*\\(false\\)`, 'i'),
      `Missing restrictive deny-all policy for internal.${table}`
    );
  }
});
