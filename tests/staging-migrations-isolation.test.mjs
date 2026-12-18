import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const versions = [
  '20261128175038_restore_2fa_rate_limit_contracts.sql',
  '20261128175530_prepare_profile_presence_columns_for_rpc_test.sql',
  '20261128175538_restore_authenticated_presence_rpc.sql',
  '20261216071932_staging_schema_security_hardening.sql',
  '20261216072056_tighten_user_wallets_view_grants.sql',
  '20261216072249_consolidate_profile_read_policy.sql',
  '20261216072848_optimize_wallet_rls_initplans.sql',
];

test('staging-only migrations stay outside the default production migration directory', () => {
  for (const filename of versions) {
    assert.equal(existsSync(join(process.cwd(), 'supabase', 'migrations', filename)), false, filename);
    assert.equal(existsSync(join(process.cwd(), 'supabase', 'staging-migrations', filename)), true, filename);
  }
});

test('staging migration README explicitly blocks production migration use and identifies the staging scripts', () => {
  const readme = readFileSync(join(process.cwd(), 'supabase', 'staging-migrations', 'README.md'), 'utf8');
  assert.match(readme, /DO NOT move these files into supabase\/migrations/i);
  assert.match(readme, /production paxonesflow project/i);
  assert.match(readme, /outside the\s+default Supabase CLI production migration path/i);
  assert.match(readme, /seven staging\/test-only scripts/i);
});
