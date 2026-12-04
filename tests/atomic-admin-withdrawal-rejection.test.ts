import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const migration = readFileSync(join(process.cwd(), "supabase/migrations/20261201040122_harden_active_admin_identity_for_privileged_rpcs.sql"), "utf8");
const route = readFileSync(join(process.cwd(), "src/app/api/admin/withdrawals/review/route.ts"), "utf8");
assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.reject_withdrawal_pending_approval"));
assert.ok(migration.includes("is_active_admin_identity"));
assert.ok(migration.includes("INSERT INTO public.admin_audit_logs"));
assert.ok(migration.includes("REVOKE ALL ON FUNCTION public.reject_withdrawal_pending_approval(uuid, uuid, text)"));
assert.ok(migration.includes("FROM PUBLIC, anon, authenticated"));
assert.ok(migration.includes("TO service_role, postgres"));
assert.ok(migration.includes("IF NOT public.is_active_admin_identity(p_admin_id)"));
assert.ok(route.includes("rpc('reject_withdrawal_pending_approval'"));
assert.ok(!route.includes("rpc('process_failed_withdrawal'"));
assert.ok(!route.includes("auditLogError"));
console.log("PASS: admin withdrawal rejection routes through a service-role-only wrapper that couples refund and audit in one transaction.");
console.log("NOTE: static test only; verify function signatures, table columns, and refund semantics on a schema-matched disposable database.");
