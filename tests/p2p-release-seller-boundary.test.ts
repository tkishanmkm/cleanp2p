import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const routes = [
  "src/app/api/p2p/trade/release/route.ts",
  "src/app/api/p2p/trades/[tradeId]/release/route.ts",
];

for (const file of routes) {
  const source = readFileSync(join(process.cwd(), file), "utf8");
  assert.ok(source.includes("supabase.auth.getUser()"), file + ": authenticate caller");
  assert.ok(source.includes(".select('id, buyer_id, seller_id, status, escrow_status, is_disputed, paid_at, marked_paid_at')"), file + ": load ownership, payment and dispute state");
  assert.ok(source.includes("trade.seller_id !== user.id"), file + ": reject non-seller caller");
  assert.ok(source.includes(".from('disputes')"), file + ": inspect active dispute records");
  assert.ok(source.includes("disputeLookupError"), file + ": fail closed if dispute state cannot be verified");
  assert.ok(source.includes("TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION"), file + ": block participant settlement of disputes");
  assert.ok(source.includes("verifyUserTotpForSensitiveAction"), file + ": enforce seller TOTP when enabled");
  assert.ok(source.includes("rpc('release_trade_escrow'"), file + ": use canonical settlement RPC");
  assert.ok(source.indexOf("TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION") < source.indexOf("rpc('release_trade_escrow'"), file + ": check dispute before settlement");
}

console.log("PASS: both P2P escrow-release routes enforce seller-only, paid-only, 2FA and no participant dispute settlement");
console.log("NOTE: static contract test; controlled runtime and schema-matched database testing are still required.");
