import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL(
    "../supabase/migrations/20261220320000_account_deletion_cleanup_leases.sql",
    import.meta.url,
  ),
  "utf8",
);
const route = readFileSync(
  new URL(
    "../src/app/api/cron/process-account-deletion-cleanup/route.ts",
    import.meta.url,
  ),
  "utf8",
);

test("cleanup queue has bounded leases, retry attempts and an availability index", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS lease_token uuid/);
  assert.match(
    migration,
    /ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz/,
  );
  assert.match(migration, /ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz/);
  assert.match(migration, /attempt_count integer NOT NULL DEFAULT 0/);
  assert.match(migration, /CHECK \(attempt_count >= 0\)/);
  assert.match(migration, /q\.next_attempt_at IS NULL OR q\.next_attempt_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(migration, /WHERE completed_at IS NULL/);
  assert.match(migration, /CREATE INDEX IF NOT EXISTS account_deletion_cleanup_retry_due_idx/);
  assert.match(migration, /IF NOT EXISTS \([\s\S]*pg_catalog\.pg_constraint/);
});

test("only service_role can claim rows and claims are atomic with SKIP LOCKED", () => {
  assert.match(migration, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(migration, /FOR UPDATE SKIP LOCKED/);
  assert.match(
    migration,
    /LIMIT LEAST\(GREATEST\(COALESCE\(p_limit, 50\), 1\), 100\)/,
  );
  assert.match(migration, /gen_random_uuid\(\)/);
  assert.match(
    migration,
    /make_interval\(secs => LEAST\(GREATEST\(COALESCE\(p_lease_seconds, 240\), 30\), 900\)\)/,
  );
  assert.match(
    migration,
    /GRANT EXECUTE ON FUNCTION public\.claim_account_deletion_cleanup_batch\(integer, integer\)\s+TO service_role/,
  );
});

test("cleanup route claims via the database RPC and never selects the queue directly", () => {
  assert.match(route, /claim_account_deletion_cleanup_batch/);
  assert.match(route, /p_lease_seconds: 240/);
  assert.doesNotMatch(
    route,
    /\.from\(["']account_deletion_cleanup_queue["']\)\s*\n\s*\.select\(/,
  );
});

test("completion and failure writes are fenced by the exact lease token", () => {
  assert.equal(
    (route.match(/\.eq\("lease_token", item\.lease_token\)/g) || []).length,
    2,
  );
  assert.match(route, /lease_token: null/);
  assert.match(route, /lease_expires_at: null/);
  assert.match(route, /next_attempt_at: null/);
  assert.match(route, /retryDelaySeconds = Math\.min\([\s\S]*3600/);
  assert.match(route, /next_attempt_at: new Date\([\s\S]*retryDelaySeconds/);
  assert.match(
    route,
    /Cleanup lease expired or was reclaimed before completion/,
  );
  assert.equal((route.match(/\.is\("completed_at", null\)/g) || []).length, 2);
});

test("cleanup failure persistence never stores raw provider or SDK error text", () => {
  assert.match(route, /const safeError = "Cleanup attempt failed; retry scheduled\."/);
  assert.doesNotMatch(route, /String\(error\?\.message/);
});

test("worker keeps B2 object keys scoped to the deleting user", () => {
  assert.match(route, /key\.startsWith\("avatars\/" \+ userId \+ "\."/);
  assert.match(route, /ACCOUNT_DELETION_CLEANUP_SECRET/);
});
