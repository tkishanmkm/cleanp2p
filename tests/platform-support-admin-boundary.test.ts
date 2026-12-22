import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const route = readFileSync(join(process.cwd(), "src/app/api/admin/platform-settings/route.ts"), "utf8");
const auth = readFileSync(join(process.cwd(), "src/lib/server-admin-auth.ts"), "utf8");
const middleware = readFileSync(join(process.cwd(), "src/middleware.ts"), "utf8");
const post = route.slice(route.indexOf("export async function POST"));
const supportAllowlist = auth.slice(auth.indexOf("const allowedRead"), auth.indexOf("if (!allowedRead && !allowedWrite)"));

assert.match(post, /verifyServerAdmin\(req\)/);
assert.ok(post.indexOf("verifyServerAdmin(req)") < post.indexOf("readBoundedJsonObject(req"),
  "admin identity verification must occur before parsing platform-control writes");
assert.match(post, /if \(!auth\.authorized \|\| !auth\.adminId\)/);
assert.match(auth, /method === "POST" && isSupportRestrictUserPath/);
assert.doesNotMatch(supportAllowlist, /isSupportGlobalWithdrawalsPath|platform-settings/);
assert.doesNotMatch(middleware, /'\/api\/admin\/platform-settings'/);
assert.match(post, /Support administrators cannot change global platform settings/);
assert.match(post, /isProductionFundsMovementReleased/);
assert.match(post, /PRODUCTION_FUNDS_CONTROLS_CANNOT_BE_CLEARED/);
assert.match(post, /admin_set_platform_controls_authorized/);
assert.match(post, /p_actor_id: adminId/);
assert.match(post, /p_actor_email: adminEmail/);
assert.match(post, /updateResult\.success !== true/);

const get = route.slice(route.indexOf("export async function GET"), route.indexOf("export async function POST"));
assert.match(get, /canReadFullAdminSettings/);
assert.match(get, /auth\.supportAdmin !== true && auth\.supportReadOnly !== true/);
assert.match(get, /if \(!canReadFullAdminSettings\)/);
assert.match(get, /funds_release_ready/);
console.log("PASS: support-admin cannot read full platform controls or write global settings; Superadmin controls remain actor-audited and fund-movement gated.");
