import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const migration = read("../supabase/migrations/20261220161923_account_deletion_public_anonymisation.sql");
const maintenanceMigration = read("../supabase/migrations/20261220290000_schedule_wayones_maintenance_jobs.sql");
const rehearsal = read("./rehearsal-wayones-maintenance-cron.pg17.mjs");

const finalizerBlock = (source) => {
  const match = source.match(/CREATE OR REPLACE FUNCTION public\.finalize_due_account_deletions\(\)[\s\S]*?\$function\$;/);
  assert.ok(match, "finalizer function must be present");
  return match[0].replace(/\r\n/g, "\n").trim();
};

test("anonymisation migration is guarded by exact current production dependencies", () => {
  assert.match(migration, /ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED/);
  assert.match(migration, /WAYONES_ACCOUNT_DELETION_LEASE_DEPENDENCY_V1/);
  assert.match(migration, /claim_account_deletion_cleanup_batch\(integer,integer\)/);
  assert.match(migration, /username_format_check/);
  assert.match(migration, /idx_profiles_username_unique/);
  assert.match(migration, /trg_sync_public_profile_projection/);
  assert.match(migration, /on_profile_username_update/);
  assert.match(migration, /enforce_username_change_limit/);
  assert.match(migration, /id_document_number/);
  assert.match(migration, /v_claim_rpc := pg_catalog\.to_regprocedure/);
  assert.match(migration, /queue_table\.relrowsecurity IS TRUE/);
  assert.match(migration, /has_table_privilege\('authenticated','public\.account_deletion_cleanup_queue','SELECT'\)/);
  assert.match(migration, /has_table_privilege\('service_role','public\.account_deletion_cleanup_queue','DELETE'\)/);
});

test("username one-time rule has only a deletion-transition bypass", () => {
  assert.match(migration, /current_user = 'postgres'/);
  assert.match(migration, /OLD\.account_status = 'DELETION_PENDING'/);
  assert.match(migration, /NEW\.account_status = 'DELETED'/);
  assert.match(migration, /OLD\.deletion_completed_at IS NULL/);
  assert.match(migration, /NEW\.deletion_completed_at IS NOT NULL/);
  assert.match(migration, /NEW\.username = \('deleted' \|\|/);
  assert.match(migration, /pg_catalog\.md5\(OLD\.id::text\)/);
  assert.match(migration, /COALESCE\(OLD\.username_changed_count, 0\) >= 1/);
  assert.match(migration, /Username can only be changed once!/);
});

test("finalizer clears personal profile identifiers while preserving financial history", () => {
  for (const field of [
    "username = 'deleted' || pg_catalog.substr",
    "full_name = NULL",
    "name = NULL",
    "display_name = 'Deleted Account'",
    "photo_url = NULL",
    "avatar_url = NULL",
    "dob = NULL",
    "date_of_birth = NULL",
    "email = NULL",
    "country = NULL",
    "country_code = NULL",
    "address = NULL",
    "address_street = NULL",
    "address_city = NULL",
    "address_postal_code = NULL",
    "id_document_number = NULL",
    "name_visibility = NULL",
    "name_privacy = NULL",
  ]) {
    assert.ok(migration.includes(field), "Missing anonymisation field: " + field);
  }
  assert.match(migration, /UPDATE auth\.users AS u/);
  assert.match(migration, /raw_user_meta_data = COALESCE/);
  for (const field of ["phone_number","first_name","last_name","middle_name","birthdate","postal_code","city","region","state"]) {
    assert.ok(migration.includes(field), "Auth metadata PII key not cleared: " + field);
  }
  assert.doesNotMatch(migration, /UPDATE auth\.users AS u\s+SET email\s*=/);
  assert.match(rehearsal, /public\.trades/);
  assert.match(rehearsal, /public\.feedback/);
  assert.match(rehearsal, /public\.user_blocks/);
  assert.match(rehearsal, /history must be retained/);
  assert.match(rehearsal, /id_document_number/);
});

test("later maintenance migration cannot overwrite account anonymisation", () => {
  assert.equal(
    finalizerBlock(maintenanceMigration),
    finalizerBlock(migration),
    "scheduled maintenance finalizer must exactly match the anonymisation finalizer",
  );
  assert.match(rehearsal, /scheduledFinalizerProfile\.rows\[0\]\.id_document_number, null/);
  assert.match(rehearsal, /Scheduled finalizer Auth metadata must not retain/);
});

test("finalizer retains its private server-only security boundary", () => {
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(migration, /ALTER FUNCTION public\.finalize_due_account_deletions\(\) OWNER TO postgres/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.finalize_due_account_deletions\(\)[\s\S]*FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.finalize_due_account_deletions\(\) TO postgres/);
  assert.match(migration, /ACCOUNT_DELETION_ANONYMISATION_POSTFLIGHT_FAILED/);
});
