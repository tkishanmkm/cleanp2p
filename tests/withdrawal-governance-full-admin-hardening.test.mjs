import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync(
  "supabase/migrations/20261220310000_harden_admin_withdrawal_governance_full_admin.sql",
  "utf8",
);
const action = readFileSync("src/app/adminnarayan/settings/actions.ts", "utf8");

test("withdrawal governance hardening targets the exact deployed RPC and preflights trusted dependencies", () => {
  assert.ok(
    migration.includes(
      "public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric)",
    ),
  );
  assert.ok(migration.includes("pg_catalog.pg_get_functiondef(v_oid)"));
  assert.ok(migration.includes("refusing a blind patch"));
  assert.ok(migration.includes("public.is_active_full_admin_actor(uuid)"));
  assert.ok(
    migration.includes("public.acquire_support_admin_actor_lock(uuid)"),
  );
});

test("withdrawal governance RPC requires canonical full-admin identity and excludes active Support Admin grants", () => {
  const replacement =
    migration
      .split("v_new_authorization constant text := $new$")[1]
      ?.split("$new$;")[0] ?? "";
  assert.ok(
    replacement.includes(
      "PERFORM public.acquire_support_admin_actor_lock(p_admin_id)",
    ),
  );
  assert.ok(
    replacement.includes("public.is_active_full_admin_actor(p_admin_id)"),
  );
  assert.ok(
    replacement.includes("FROM public.support_admin_grants AS support_grant"),
  );
  assert.ok(replacement.includes("support_grant.is_enabled IS TRUE"));
  assert.doesNotMatch(
    replacement,
    /is_active_admin_identity|raw_app_meta_data|app_admins/,
  );
  assert.ok(
    migration.includes("WAYONES_WITHDRAWAL_GOVERNANCE_FULL_ADMIN_BOUNDARY_V1"),
  );
});

test("migration preserves the postgres-owned SECURITY DEFINER empty-search-path service-only contract", () => {
  assert.match(migration, /p\.prosecdef IS TRUE/);
  assert.match(migration, /pg_get_userbyid\(p\.proowner\)='postgres'/);
  assert.match(migration, /'search_path=""' = ANY/);
  assert.match(
    migration,
    /has_function_privilege\('service_role',p\.oid,'EXECUTE'\)/,
  );
  assert.match(
    migration,
    /NOT pg_catalog\.has_function_privilege\('anon',p\.oid,'EXECUTE'\)/,
  );
  assert.match(
    migration,
    /NOT pg_catalog\.has_function_privilege\('authenticated',p\.oid,'EXECUTE'\)/,
  );
});

test("application action independently rejects Support Admin sessions before privileged RPC use", () => {
  const gate = action.indexOf(
    "auth.supportAdmin === true || auth.supportReadOnly === true",
  );
  const rpc = action.indexOf(
    'adminSupabase.rpc("admin_update_withdrawal_governance_atomic"',
  );
  assert.ok(gate >= 0 && rpc > gate);
  assert.match(action, /p_admin_id: auth\.adminId/);
});
