import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const route = readFileSync(join(process.cwd(), "src/app/api/p2p/trades/[tradeId]/pay/route.ts"), "utf8");

assert.match(route, /supabase\.auth\.getUser\(\)/);
assert.match(route, /\.select\('buyer_id'\)/);
assert.match(route, /if \(trade\.buyer_id !== user\.id\)/);
assert.match(route, /Only the buyer can mark this trade as paid/);
assert.match(route, /const adminClient = getSupabaseAdminClient\(\)/);
assert.match(route, /adminClient\.rpc\('mark_p2p_trade_paid'/);
assert.match(route, /p_caller_id: user\.id/);
assert.match(route, /if \(!data \|\| typeof data !== 'object' \|\| data\.success !== true\)/);
assert.doesNotMatch(route, /p_caller_id:\s*(?:body|requestBody)/);
console.log("PASS: P2P payment endpoint verifies buyer identity before invoking the service-role participant RPC.");
