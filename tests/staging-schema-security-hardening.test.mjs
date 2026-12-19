import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/staging-migrations/20261216071932_staging_schema_security_hardening.sql', import.meta.url),
  'utf8'
);

test('legacy public platform and nonce controls are fail-closed with RLS', () => {
  assert.match(migration, /ALTER TABLE public\.platform_settings ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /CREATE POLICY "Enable all access for service role on platform_settings"[\s\S]*?TO service_role/i);
  assert.match(migration, /ALTER TABLE public\.hot_wallet_nonces ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /CREATE POLICY deny_all_hot_wallet_nonces[\s\S]*?USING \(false\) WITH CHECK \(false\)/i);
  assert.match(migration, /REVOKE ALL ON TABLE public\.hot_wallet_nonces FROM PUBLIC, anon, authenticated, service_role/i);
});

test('legacy wallet view is replaced only through security-invoker handling and owner-scoped tables', () => {
  assert.match(migration, /ALTER TABLE public\.wallets ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /ALTER TABLE public\.wallet_assets ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /ALTER VIEW public\.user_wallets SET \(security_invoker = true\)/i);
  assert.match(migration, /FROM pg_class c[\s\S]*?c\.relkind = 'v'/i);
});

test('legacy staging public profiles project only allowlisted fields', () => {
  assert.match(migration, /CREATE TABLE public\.public_profiles \([\s\S]*?is_trading_eligible boolean/i);
  assert.match(migration, /CREATE POLICY public_profiles_public_read[\s\S]*?TO anon, authenticated[\s\S]*?USING \(true\)/i);
  assert.match(migration, /CREATE FUNCTION public\.sync_public_profile_projection\(\)[\s\S]*?SET search_path = ''/i);
  const projectionColumns = migration.match(/CREATE TABLE public\.public_profiles \(([\s\S]*?)\n    \);/)?.[1] || '';
  assert.ok(projectionColumns.length > 0);
  assert.doesNotMatch(projectionColumns, /email|dob|kyc|2fa|wallet|address/i);
  assert.match(migration, /CREATE TRIGGER trg_sync_public_profile_projection/i);
});

test('legacy base profiles loses broad public and column-level grants', () => {
  assert.match(migration, /REVOKE ALL ON TABLE public\.profiles FROM PUBLIC, anon, authenticated/i);
  assert.match(migration, /FROM information_schema\.column_privileges[\s\S]*?REVOKE %s \(%I\) ON TABLE public\.profiles/i);
  assert.match(migration, /GRANT SELECT \(id, username, display_name, avatar_url, country, preferred_currency/i);
  assert.match(migration, /CREATE POLICY profiles_select_own[\s\S]*?\(SELECT auth\.uid\(\)\) = id/i);
  assert.match(migration, /CREATE POLICY profiles_update_own[\s\S]*?WITH CHECK \(\(SELECT auth\.uid\(\)\) = id\)/i);
});

test('legacy financial credit and escrow SECURITY DEFINER RPCs cannot be invoked by Data API roles', () => {
  for (const signature of [
    'check_is_admin',
    'complete_trade',
    'credit_user_deposit',
    'handle_new_user',
    'ingest_and_credit_deposit',
    'process_confirmed_deposit',
    'resolve_system_alert',
  ]) {
    assert.match(migration, new RegExp(`'${signature}'`));
  }
  assert.match(migration, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(migration, /allocate_hot_wallet_nonce\(text,text,bigint\)[\s\S]*?FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(migration, /ALTER FUNCTION public\.is_admin\(\) SET search_path = ''/i);
  assert.match(migration, /ALTER FUNCTION public\.set_my_presence\(boolean\) SET search_path = ''/i);
});


test('legacy wallet view grants are read-only to authenticated/service roles', () => {
  const followup = readFileSync(
    new URL('../supabase/staging-migrations/20261216072056_tighten_user_wallets_view_grants.sql', import.meta.url),
    'utf8'
  );
  assert.match(followup, /REVOKE ALL ON TABLE public\.user_wallets FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(followup, /GRANT SELECT ON TABLE public\.user_wallets TO authenticated, service_role/i);
});


test('profile owner and admin read access is combined into one permissive SELECT policy', () => {
  const policyMigration = readFileSync(
    new URL('../supabase/staging-migrations/20261216072249_consolidate_profile_read_policy.sql', import.meta.url),
    'utf8'
  );
  assert.match(policyMigration, /DROP POLICY IF EXISTS profiles_select_own/i);
  assert.match(policyMigration, /DROP POLICY IF EXISTS profiles_select_admin/i);
  assert.match(policyMigration, /CREATE POLICY profiles_select_owner_or_admin[\s\S]*?TO authenticated/i);
  assert.ok(policyMigration.includes('USING (((SELECT auth.uid()) = id) OR (SELECT public.is_admin()));'));
});


test('wallet RLS is authenticated-only, owner/admin scoped, and uses statement-level identity checks', () => {
  const walletMigration = readFileSync(
    new URL('../supabase/staging-migrations/20261216072848_optimize_wallet_rls_initplans.sql', import.meta.url),
    'utf8'
  );
  assert.match(walletMigration, /FOR v_policy IN[\s\S]*?FROM pg_policies[\s\S]*?DROP POLICY/i);
  assert.match(walletMigration, /wallets_authenticated_owner_or_admin[\s\S]*?FOR SELECT TO authenticated/i);
  assert.match(walletMigration, /wallet_assets_authenticated_owner_or_admin[\s\S]*?FOR SELECT TO authenticated/i);
  assert.match(walletMigration, /\(SELECT auth\.uid\(\)\)/i);
  assert.match(walletMigration, /wallets_service_role_all[\s\S]*?FOR ALL TO service_role/i);
  assert.match(walletMigration, /wallet_assets_service_role_all[\s\S]*?FOR ALL TO service_role/i);
  assert.match(walletMigration, /REVOKE ALL ON TABLE public\.wallets, public\.wallet_assets FROM PUBLIC, anon, authenticated/i);
});
