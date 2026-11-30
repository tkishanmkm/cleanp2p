import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const refundInvariant = readFileSync(
  join(process.cwd(), "supabase/migrations/20260928020000_withdrawal_hardened_rpcs.sql"),
  "utf8",
);
const leaseBoundary = readFileSync(
  join(process.cwd(), "supabase/migrations/20261129054712_fence_withdrawal_confirmation_worker_leases.sql"),
  "utf8",
);

assert.ok(refundInvariant.includes("AND in_withdrawal >= v_total_refund"), "refund must require enough reserved liability");
assert.ok(refundInvariant.includes("IF NOT FOUND THEN"), "missing wallet asset row must fail closed");
assert.ok(refundInvariant.includes("in_withdrawal = in_withdrawal - v_total_refund"), "do not silently clamp the liability below zero");
assert.ok(refundInvariant.includes("Wallet asset liability row missing or insufficient"), "insufficient reserved liability must abort the transaction");
assert.ok(leaseBoundary.includes("REVOKE ALL ON FUNCTION public.process_failed_withdrawal"), "internal refund primitive must not be directly callable by service_role");
assert.ok(leaseBoundary.includes("TO postgres"), "internal refund primitive remains postgres-only");
assert.ok(leaseBoundary.includes("GRANT EXECUTE ON FUNCTION public.process_failed_withdrawal_with_confirmation_lease"), "confirmation refunds use the worker-lease wrapper");
assert.ok(leaseBoundary.includes("TO service_role, postgres"), "only trusted backend roles can call the lease wrapper");

console.log("PASS: refund candidate requires enough reserved liability and preserves the current postgres-internal / service-role lease-wrapper boundary.");
console.log("NOTE: this is a static source check; live catalog ACL and function-body checks remain separate.");
