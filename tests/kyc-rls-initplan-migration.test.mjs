import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migration = readFileSync(
  join(
    process.cwd(),
    'supabase',
    'migrations',
    '20261220181450_optimize_kyc_service_only_rls_initplans.sql',
  ),
  'utf8',
);

test('KYC service-only RLS policies use initplans without widening browser access', () => {
  assert.match(migration, /ALTER POLICY kyc_regulatory_declarations_service_only[\s\S]*USING \(\(SELECT auth\.role\(\)\) = 'service_role'\)[\s\S]*WITH CHECK \(\(SELECT auth\.role\(\)\) = 'service_role'\)/i);
  assert.match(migration, /ALTER POLICY kyc_verifications_service_read_only[\s\S]*USING \(\(SELECT auth\.role\(\)\) = 'service_role'\)/i);
  assert.match(migration, /roles = ARRAY\['service_role'\]::name\[\]/i);
  assert.match(migration, /Browser KYC table grants are present/i);
  assert.match(migration, /KYC browser read privileges were unexpectedly changed/i);
  assert.doesNotMatch(migration, /GRANT\s+[^;]+\s+TO\s+(PUBLIC|anon|authenticated)/i);
  assert.doesNotMatch(migration, /DROP POLICY/i);
});
