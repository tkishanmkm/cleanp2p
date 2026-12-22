import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const routes = [
  "src/app/api/p2p/trade/release/route.ts",
  "src/app/api/p2p/trades/[tradeId]/release/route.ts",
];

test("seller escrow release authenticates user and verifies canonical trade ownership and dispute state", () => {
  for (const file of routes) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    assert.ok(source.includes("supabase.auth.getUser()"), file + ": authenticate caller");
    assert.ok(source.includes(".select('id, buyer_id, seller_id, status, escrow_status, is_disputed, paid_at, marked_paid_at')"), file + ": read canonical ownership and lifecycle state");
    assert.ok(source.includes("trade.seller_id !== user.id"), file + ": reject non-seller caller");
    assert.ok(source.includes(".from('disputes')"), file + ": check canonical dispute records");
    assert.ok(source.includes(".select('id, status')"), file + ": read dispute status");
    assert.ok(source.includes("disputeLookupError"), file + ": fail closed if dispute state cannot be read");
    assert.ok(source.includes("TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION"), file + ": deny participant dispute release");
    assert.ok(source.includes("status: 403"), file + ": return forbidden for disputed trades");
    assert.ok(source.includes("status: 503"), file + ": return unavailable if dispute lookup fails");
    assert.ok(source.includes("if (!isPaid)"), file + ": require buyer payment before release");
    assert.ok(source.includes("verifyUserTotpForSensitiveAction"), file + ": enforce enabled seller TOTP");
    assert.ok(source.includes("getSupabaseAdminClient()"), file + ": use server-side service client for canonical RPC");
    assert.ok(source.includes("rpc('release_trade_escrow'"), file + ": retain canonical escrow settlement RPC");
    assert.ok(source.indexOf("trade.seller_id !== user.id") < source.indexOf("rpc('release_trade_escrow'"), file + ": verify seller before settlement");
    assert.ok(source.indexOf("TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION") < source.indexOf("rpc('release_trade_escrow'"), file + ": block disputed seller release before RPC");
  }
});
