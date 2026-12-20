import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const migration = readFileSync("supabase/migrations/20261220232000_restrict_p2p_helper_rpc_acl.sql", "utf8");
const p2pPolicy = readFileSync("src/lib/p2p-safety/p2p-policy.ts", "utf8");
const safetyRoute = readFileSync("src/app/api/p2p/safety-status/route.ts", "utf8");

const helpers = [
  "count_user_active_trades",
  "compute_user_p2p_30d_reputation",
  "get_user_p2p_trade_capacity",
];

test("only the three backend P2P helper RPCs lose direct authenticated execution", () => {
  for (const helper of helpers) {
    assert.ok(migration.includes(`REVOKE EXECUTE ON FUNCTION public.${helper}(uuid) FROM authenticated`));
  }
  assert.ok(!migration.includes("REVOKE EXECUTE ON FUNCTION public.create_buy_ad_atomic"));
  assert.ok(!migration.includes("REVOKE EXECUTE ON FUNCTION public.initiate_trade_with_escrow"));
  assert.ok(!migration.includes("REVOKE EXECUTE ON FUNCTION public.raise_trade_dispute"));
});

test("migration preflights postgres ownership, SECURITY DEFINER, empty search_path and service-role access", () => {
  assert.ok(migration.includes("pg_catalog.pg_get_userbyid(p.proowner)"));
  assert.ok(migration.includes("v_security_definer IS DISTINCT FROM TRUE"));
  assert.ok(migration.includes("search_path=\"\""));
  assert.ok(migration.includes("has_function_privilege('authenticated'"));
  assert.ok(migration.includes("has_function_privilege('service_role'"));
  assert.ok(migration.includes("has_function_privilege('anon'"));
  assert.ok(migration.includes("P2P trigger-side helper call graph differs"));
  assert.ok(migration.includes("p2p_helper_acl_postflight"));
});

test("application uses service-role admin clients for P2P helper reads", () => {
  assert.ok(p2pPolicy.includes("adminClient.rpc('get_user_p2p_trade_capacity'"));
  assert.ok(p2pPolicy.includes("adminClient.rpc('compute_user_p2p_30d_reputation'"));
  assert.ok(safetyRoute.includes("admin.rpc('compute_user_p2p_30d_reputation'"));
});
