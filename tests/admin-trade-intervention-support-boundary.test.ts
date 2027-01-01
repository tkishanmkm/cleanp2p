import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const file = "src/app/api/admin/trades/[tradeId]/route.ts";
const source = readFileSync(join(process.cwd(), file), "utf8");
const post = source.slice(source.indexOf("export async function POST"));

assert.match(post, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, requireSupport2FA: true \}\)/);
assert.match(post, /if \(!auth\.authorized \|\| !auth\.adminId\)/);
assert.match(post, /auth\.supportAdmin === true/);
assert.match(post, /!\["join", "message"\]\.includes\(action\)/);
assert.match(post, /Support administrators cannot intervene in escrow settlement/);
assert.match(post, /DISPUTE_ATOMIC_SETTLEMENT_UNVERIFIED/);
const interventionGuard = post.indexOf('if (action === "intervene")');
const adminClientCreation = post.indexOf("const supabase = getSupabaseAdminClient()");
assert.ok(interventionGuard >= 0 && adminClientCreation > interventionGuard);
const blockedIntervention = post.slice(interventionGuard, adminClientCreation);
assert.match(blockedIntervention, /DISPUTE_ATOMIC_SETTLEMENT_UNVERIFIED/);
assert.doesNotMatch(blockedIntervention, /\.rpc\(/);
assert.match(post, /if \(auth\.supportAdmin === true && \(action === "join" \|\| action === "message"\)\)/);

console.log("PASS: Support Admin can only participate in 2FA-scoped trade chat; all settlement intervention remains denied and fail-closed.");
