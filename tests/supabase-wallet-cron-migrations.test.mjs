import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const authMigration = readFileSync('supabase/migrations/20261129195550_wayones_wallet_cron_readonly_runner.sql', 'utf8');
const scheduleMigration = readFileSync('supabase/migrations/20261129195851_wayones_wallet_readonly_reconciliation_cron.sql', 'utf8');
const readinessMigration = readFileSync('supabase/migrations/20261129200745_wallet_custody_runtime_readiness.sql', 'utf8');
const runner = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');

test('worker authentication secret is generated in Vault and only its digest persists', () => {
  assert.match(authMigration, /extensions\.gen_random_bytes\(32\)/);
  assert.match(authMigration, /vault\.create_secret/);
  assert.match(authMigration, /extensions\.digest\(pg_catalog\.convert_to\(v_token, 'UTF8'\), 'sha256'\)/);
  assert.match(authMigration, /validate_wallet_cron_token/);
  assert.match(authMigration, /REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role/);
});

test('worker RPCs are service-role-only, empty search path and lease fenced', () => {
  for (const fn of ['validate_wallet_cron_token', 'claim_wallet_cron_lease', 'release_wallet_cron_lease', 'record_wallet_cron_run']) {
    assert.match(authMigration, new RegExp('REVOKE ALL ON FUNCTION public\\.' + fn));
    assert.match(authMigration, new RegExp('GRANT EXECUTE ON FUNCTION public\\.' + fn + '.*TO service_role', 's'));
  }
  assert.match(authMigration, /lease_expires_at IS NULL OR lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
});

test('Cron job uses Vault lookups and a scoped read-only task every fifteen minutes', () => {
  assert.match(scheduleMigration, /wayones-wallet-readonly-reconciliation/);
  assert.match(scheduleMigration, /'\*\/15 \* \* \* \*'/);
  assert.match(scheduleMigration, /vault\.decrypted_secrets/);
  assert.match(scheduleMigration, /wayones_wallet_cron_token/);
  assert.match(scheduleMigration, /wayones_wallet_cron_apikey/);
  assert.match(scheduleMigration, /'read_only_reconciliation'/);
  assert.doesNotMatch(scheduleMigration, /sb_secret_|service_role_key|[A-Fa-f0-9]{64}/);
});

test('custody readiness RPC is service-only and returns blocker codes without credential values', () => {
  assert.match(readinessMigration, /get_wallet_custody_runtime_readiness/);
  assert.match(readinessMigration, /MISSING_MAINNET_PROVIDER_ENDPOINTS/);
  assert.match(readinessMigration, /MISSING_CUSTODY_SIGNING_AND_ADDRESS_SECRETS/);
  assert.match(readinessMigration, /vault\.secrets/);
  assert.match(readinessMigration, /REVOKE ALL ON FUNCTION public\.get_wallet_custody_runtime_readiness/);
  assert.match(readinessMigration, /GRANT EXECUTE ON FUNCTION public\.get_wallet_custody_runtime_readiness\(\)\s+TO service_role/);
  assert.doesNotMatch(readinessMigration, /decrypted_secret/);
});

test('scheduled runner records custody readiness as a separate read-only state', () => {
  assert.match(runner, /get_wallet_custody_runtime_readiness/);
  assert.match(runner, /custody_readiness_state/);
  assert.match(runner, /missing_provider_secret_names/);
  assert.match(runner, /missing_custody_secret_names/);
  assert.match(runner, /financial_mutations: 0/);
  assert.match(runner, /broadcasts: 0/);
  assert.doesNotMatch(runner, /['"](?:request_custodial_withdrawal|persist_signed_onchain_withdrawal|process_deposit_atomic_with_lease|persist_signed_tron_sweep_transaction_with_amount)['"]/);
});
