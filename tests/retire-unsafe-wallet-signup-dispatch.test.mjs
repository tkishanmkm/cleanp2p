import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261130085244_retire_unsafe_wallet_signup_http_dispatch.sql',
  'utf8',
);
const brandingPreflight = readFileSync('supabase/tests/wayones_database_branding_preflight.sql', 'utf8');
const authCallback = readFileSync('src/app/auth/callback/route.ts', 'utf8');
const apiAuthCallback = readFileSync('src/app/api/auth/callback/route.ts', 'utf8');
const provisionRoute = readFileSync('src/app/api/auth/provision-wallets/route.ts', 'utf8');
const depositAddressesRoute = readFileSync('src/app/api/wallet/deposit-addresses/route.ts', 'utf8');

test('legacy signup dispatch is retired only after matching the reviewed bearer-over-pg_net implementation', () => {
  assert.match(migration, /wallet_provisioning_bearer/);
  assert.match(migration, /net\.http_post/);
  assert.match(migration, /DROP TRIGGER IF EXISTS trg_provision_user_wallets ON public\.profiles/);
  assert.match(migration, /DROP FUNCTION public\.trigger_provision_user_wallets\(\)/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON FUNCTION public\.trigger_provision_user_wallets\(\)/);
  assert.match(migration, /tgfoid = v_function_oid/);
  assert.match(migration, /unexpected trigger/);
  assert.doesNotMatch(migration, /net\.http_post\s*\(/);
});

test('database branding preflight requires the unsafe signup dispatcher to remain absent', () => {
  assert.doesNotMatch(brandingPreflight, /'public\.trigger_provision_user_wallets\(\)'\s*,/);
  assert.match(brandingPreflight, /unsafe bearer-authenticated wallet signup HTTP dispatch must remain retired/);
  assert.match(brandingPreflight, /trigger_withdrawal_worker/);
});

test('OAuth callbacks retry provisioning using the authenticated session access token', () => {
  for (const source of [authCallback, apiAuthCallback]) {
    assert.match(source, /data\.session\?\.access_token/);
    assert.match(source, /Authorization:\s*`Bearer \$\{accessToken\}`/);
    assert.match(source, /\/api\/auth\/provision-wallets/);
  }
});

test('authenticated provisioning and deposit-address reads remain self-bound', () => {
  assert.match(provisionRoute, /bodyUserId !== authenticatedUserId/);
  assert.match(provisionRoute, /getOrDeriveUserDepositAddresses\(targetUserId\)/);
  assert.match(depositAddressesRoute, /auth\.getUser\(token\)/);
  assert.match(depositAddressesRoute, /getOrDeriveUserDepositAddresses\(userId\)/);
  assert.match(depositAddressesRoute, /Unauthorized/);
});
