import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  new URL(
    "../supabase/migrations/20261220290000_schedule_wayones_maintenance_jobs.sql",
    import.meta.url,
  ),
  "utf8",
);

test("maintenance scheduling is fail-closed and requires trusted Supabase services", () => {
  assert.ok(migration.includes("current_user <> 'postgres'"));
  assert.ok(migration.includes("to_regclass('cron.job')"));
  assert.ok(migration.includes("to_regclass('vault.decrypted_secrets')"));
  assert.ok(
    migration.includes(
      "has_function_privilege('service_role', v_fn, 'EXECUTE')",
    ),
  );
  assert.ok(
    migration.includes("has_function_privilege('anon', v_fn, 'EXECUTE')"),
  );
  assert.ok(
    migration.includes(
      "has_function_privilege('authenticated', v_fn, 'EXECUTE')",
    ),
  );
});

test("P2P expiry and GCRA purge run as an explicit trusted service-role claim", () => {
  assert.ok(migration.includes("'wayones-p2p-restriction-expiry'"));
  assert.ok(migration.includes("'1-59/5 * * * *'"));
  assert.ok(
    migration.includes(
      "set_config('request.jwt.claim.role', 'service_role', true)",
    ),
  );
  assert.ok(
    migration.includes(
      "public.expire_and_restore_eligible_p2p_restrictions(NULL)",
    ),
  );
  assert.ok(migration.includes("'wayones-gcra-bucket-purge'"));
  assert.ok(migration.includes("'3,18,33,48 * * * *'"));
  assert.ok(
    migration.includes("public.purge_expired_api_rate_limit_buckets(5000)"),
  );
});

test("account deletion requires non-empty Vault secrets at scheduler and finalizer boundaries", () => {
  assert.ok(
    migration.includes(
      "COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> ''",
    ),
  );
  assert.ok(
    migration.includes(
      "Account-deletion media-cleanup Vault secrets are missing or empty.",
    ),
  );
  assert.ok(
    migration.includes(
      "Configure non-empty paxones_app_url and paxones_cron_secret",
    ),
  );
  assert.ok(
    migration.includes(
      "CREATE OR REPLACE FUNCTION public.finalize_due_account_deletions()",
    ),
  );
  assert.ok(
    migration.includes(
      "CREATE OR REPLACE FUNCTION public.schedule_account_deletion_media_cleanup()",
    ),
  );
});

test("account deletion cannot schedule or finalize before the lease-backed worker migration exists", () => {
  assert.equal((migration.match(/WAYONES_ACCOUNT_DELETION_LEASE_DEPENDENCY_V1/g) || []).length, 2);
  assert.ok(migration.includes("public.claim_account_deletion_cleanup_batch(integer,integer)"));
  assert.ok(migration.includes("'lease_token','lease_expires_at','next_attempt_at','attempt_count'"));
  assert.ok(migration.includes("claim_rpc.prosecdef IS TRUE"));
  assert.ok(migration.includes("pg_catalog.pg_get_userbyid(claim_rpc.proowner) = 'postgres'"));
  assert.ok(migration.includes("claim_rpc.proconfig @> ARRAY['search_path=\"\"']::text[]"));
  assert.ok(migration.includes("pg_catalog.has_function_privilege('service_role', claim_rpc.oid, 'EXECUTE')"));
  assert.ok(migration.includes("NOT pg_catalog.has_function_privilege('anon', claim_rpc.oid, 'EXECUTE')"));
  assert.ok(migration.includes("NOT pg_catalog.has_function_privilege('authenticated', claim_rpc.oid, 'EXECUTE')"));
  assert.ok(migration.includes("Lease-backed account-deletion media cleanup migration is not installed."));
  assert.ok(migration.includes("Apply the lease-backed account-deletion media cleanup migration before scheduling the worker."));
});

test("account deletion function declarations keep valid CREATE FUNCTION option syntax", () => {
  assert.doesNotMatch(migration, /SET search_path = '';\s*AS \$function\$/);
  assert.equal((migration.match(/CREATE OR REPLACE FUNCTION public\.(?:finalize_due_account_deletions|schedule_account_deletion_media_cleanup)\(\)/g) || []).length, 2);
});
test("account deletion remains disabled until both Vault secrets exist and media cleanup is scheduled first", () => {
  assert.ok(migration.includes("'wayones-account-deletion-finalizer'"));
  assert.ok(migration.includes("'15 4 * * *'"));
  assert.ok(migration.includes("name = 'paxones_app_url'"));
  assert.ok(migration.includes("name = 'paxones_cron_secret'"));
  assert.ok(
    migration.includes("public.schedule_account_deletion_media_cleanup()"),
  );
  assert.ok(migration.includes("public.finalize_due_account_deletions()"));
  assert.ok(
    migration.lastIndexOf("public.schedule_account_deletion_media_cleanup()") <
      migration.lastIndexOf("public.finalize_due_account_deletions()"),
  );
  assert.ok(
    migration.includes(
      "required Vault media-cleanup secrets are not configured",
    ),
  );
});
