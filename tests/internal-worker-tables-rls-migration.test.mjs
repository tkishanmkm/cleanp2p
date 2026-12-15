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

const WORKER_FUNCTIONS = [
  'public.claim_wallet_cron_lease(text,integer)',
  'public.record_wallet_cron_run(text,text,jsonb,timestamp with time zone,text)',
  'public.release_wallet_cron_lease(text)',
  'public.validate_wallet_cron_token(text)',
  'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)',
];

test('internal worker table migration validates its schema and routine prerequisites', () => {
  const sql = readFileSync(migrationPath, 'utf8');
  assert.match(sql, /\bBEGIN;/);
  assert.match(sql, /\bCOMMIT;/);
  assert.match(sql, /to_regnamespace\('internal'\)\s+IS\s+NULL/);

  for (const table of INTERNAL_TABLES) {
    assert.ok(sql.includes("'" + table + "'"), 'Missing preflight table ' + table);
    assert.ok(
      sql.includes('ALTER TABLE internal.' + table + ' ENABLE ROW LEVEL SECURITY;'),
      'Missing ENABLE ROW LEVEL SECURITY for internal.' + table
    );
    assert.ok(
      sql.includes('CREATE POLICY internal_' + table + '_deny_all'),
      'Missing restrictive deny-all policy for internal.' + table
    );
  }

  for (const signature of WORKER_FUNCTIONS) {
    assert.ok(sql.includes(signature), 'Missing worker function preflight for ' + signature);
  }
  assert.match(sql, /pg_get_userbyid\(p\.proowner\)/);
  assert.match(sql, /p\.prosecdef/);
  assert.match(sql, /p\.proconfig/);
  assert.match(sql, /search_path=""/);
  assert.match(sql, /has_function_privilege\('service_role'[\s\S]*?'EXECUTE'\)/);
  assert.match(sql, /has_function_privilege\('anon'[\s\S]*?'EXECUTE'\)/);
  assert.match(sql, /has_function_privilege\('authenticated'[\s\S]*?'EXECUTE'\)/);
  assert.match(sql, /aclexplode[\s\S]*?a\.grantee\s*=\s*0[\s\S]*?a\.privilege_type\s*=\s*'EXECUTE'/);
});

test('internal worker table migration verifies RLS, policies, and direct table ACLs after changes', () => {
  const sql = readFileSync(migrationPath, 'utf8');
  assert.match(sql, /c\.relrowsecurity/);
  assert.match(sql, /c\.relforcerowsecurity/);
  assert.match(sql, /p\.permissive\s*=\s*'RESTRICTIVE'/);
  assert.match(sql, /p\.cmd\s*=\s*'ALL'/);
  assert.match(sql, /p\.roles\s*@>\s*ARRAY\['public'\]::name\[\]/);
  assert.match(sql, /p\.qual\s*=\s*'false'/);
  assert.match(sql, /p\.with_check\s*=\s*'false'/);
  assert.match(sql, /Direct table privileges remain/);
  assert.match(sql, /has_table_privilege\('anon', v_relation, 'INSERT'\)/);
  assert.match(sql, /has_table_privilege\('authenticated', v_relation, 'DELETE'\)/);
  assert.match(sql, /acldefault\('r', c\.relowner\)/);
  assert.match(sql, /a\.privilege_type IN \('SELECT', 'INSERT', 'UPDATE', 'DELETE'\)/);
  assert.match(sql, /Unexpected USAGE privilege remains on schema internal/);
  assert.match(sql, /Worker routine ACL postflight failed/);
});
