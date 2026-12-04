import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const migration = readFileSync('supabase/migrations/20261203074809_separate_wallet_probe_config_from_readiness.sql', 'utf8');
const runner = readFileSync('supabase/functions/wallet-cron-runner/index.ts', 'utf8');

test('provider URLs are removed from persisted custody readiness output', () => {
  assert.match(migration, /provider_endpoint_presence/);
  assert.match(migration, /FROM vault\.secrets WHERE name=/);
  assert.match(migration, /Provider endpoint output anchor was not found/);
  assert.match(migration, /Counts output anchor was not found/);
  assert.match(migration, /v_definition, 'vault\.decrypted_secrets'/);
  assert.match(migration, /does not meet the non-secret response contract/);
});

test('provider probe RPC is a separate hardened service-only function', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.get_wallet_provider_probe_configuration()');
  const end = migration.indexOf('$function$;', start);
  assert.ok(start >= 0 && end > start);
  const fn = migration.slice(start, end);
  assert.match(fn, /SECURITY DEFINER/);
  assert.match(fn, /SET search_path = ''/);
  assert.match(fn, /auth\.role\(\).*service_role/s);
  assert.match(migration, /ALTER FUNCTION public\.get_wallet_provider_probe_configuration\(\) OWNER TO postgres/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_wallet_provider_probe_configuration\(\)[\s\S]*?FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.get_wallet_provider_probe_configuration\(\)[\s\S]*?TO service_role, postgres/);
  assert.match(migration, /pg_catalog\.has_function_privilege\('anon', v_probe, 'EXECUTE'\)/);
  assert.match(migration, /pg_catalog\.has_function_privilege\('authenticated', v_probe, 'EXECUTE'\)/);
});

test('probe RPC excludes signing material and Tron API credentials', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.get_wallet_provider_probe_configuration()');
  const end = migration.indexOf('$function$;', start);
  const fn = migration.slice(start, end);
  assert.match(fn, /ethereum_primary/);
  assert.match(fn, /bitcoin_primary/);
  assert.match(fn, /litecoin_primary/);
  assert.doesNotMatch(fn, /tron_api_key|mnemonic|private_key|hot_wallet/);
});

test('read-only runner consumes the dedicated probe RPC rather than readiness URL fields', () => {
  assert.match(runner, /get_wallet_provider_probe_configuration/);
  assert.match(runner, /probeConfiguration\?\.provider_endpoints/);
  assert.equal(runner.includes('custodyReadiness.provider_endpoints'), false);
  assert.match(runner, /const ALLOWED_TASK = "read_only_reconciliation"/);
});
