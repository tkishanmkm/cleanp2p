import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/20261220231000_secure_wallet_cron_pgnet_hmac.sql", "utf8");
const walletRunner = readFileSync("supabase/functions/wallet-cron-runner/index.ts", "utf8");
const marketRunner = readFileSync("supabase/functions/market-price-runner/index.ts", "utf8");

test("wallet Cron HMAC verifier is service-role-only, time-bounded, task-bound and replay protected", () => {
  assert.match(migration, /verify_wallet_cron_signature/);
  assert.match(migration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.doesNotMatch(migration, /current_setting\('role'/);
  assert.match(migration, /p_task IS NULL\s+OR p_task NOT IN/);
  assert.match(migration, /\) > 120/);
  assert.match(migration, /extensions\.hmac\([\s\S]*?'sha256'/);
  assert.match(migration, /ON CONFLICT \(request_id\) DO NOTHING/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.verify_wallet_cron_signature[\s\S]*TO service_role/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
});

test("wallet Cron rollout preflights every Vault dependency and the exact live pg_cron signature", () => {
  assert.match(migration, /wayones_project_url/);
  assert.match(migration, /wayones_wallet_cron_apikey/);
  assert.ok(migration.includes("decrypted_secret ~ '^https://"));
  assert.match(migration, /auth\.token_hash = extensions\.digest/);
  assert.match(migration, /cron\.alter_job\(bigint,text,text,text,text,boolean\)/);
  assert.match(migration, /Wallet reconciliation Cron HMAC command postflight failed/i);
  assert.match(migration, /Market-price Cron HMAC command postflight failed/i);
  assert.match(migration, /v_schedule IS DISTINCT FROM v_expected_schedule/);
  assert.match(migration, /v_active IS DISTINCT FROM v_expected_active/);
  assert.match(migration, /x-wayones-cron-signature/);
  assert.match(migration, /x-wayones-cron-token/);
});

test("pg_net request headers contain only a public API key and short-lived HMAC metadata", () => {
  assert.match(migration, /x-wayones-cron-timestamp/);
  assert.match(migration, /x-wayones-cron-request-id/);
  assert.match(migration, /x-wayones-cron-signature/);
  assert.match(migration, /'x-wayones-cron-signature', v_signature/);
  assert.doesNotMatch(migration, /'x-wayones-cron-token',\s*v_signing_key/);
  assert.match(migration, /strpos\(v_existing_command, 'x-wayones-cron-token'\) > 0/);
  assert.doesNotMatch(migration, /'Authorization'\s*,/i);
  assert.match(migration, /wayones-wallet-readonly-reconciliation/);
  assert.match(migration, /wayones-market-price-update/);
  assert.match(migration, /active := v_active/);
});

test("both Edge Functions reject the reusable token header and verify task-specific signatures", () => {
  for (const source of [walletRunner, marketRunner]) {
    assert.match(source, /verify_wallet_cron_signature/);
    assert.match(source, /x-wayones-cron-timestamp/);
    assert.match(source, /x-wayones-cron-request-id/);
    assert.match(source, /x-wayones-cron-signature/);
    assert.doesNotMatch(source, /x-wayones-cron-token|validate_wallet_cron_token/);
  }
});
