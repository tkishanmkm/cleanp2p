import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(process.cwd(), "src/app/api/admin/platform-settings/route.ts"), "utf8");

assert.match(source, /const auth = await verifyServerAdmin\(req\)/);
assert.match(source, /if \(!auth\.authorized \|\| !auth\.adminId\)/);
assert.match(source, /if \(auth\.supportAdmin === true\)/);
assert.match(source, /getSupabaseAdminClient\(\)/);
assert.match(source, /adminClient\.rpc\(\s*"admin_set_platform_controls_authorized"/);
assert.match(source, /p_updates: updates/);
assert.match(source, /p_reason: reason \?\? null/);
assert.match(source, /p_actor_id: adminId/);
assert.match(source, /p_actor_email: adminEmail \|\| null/);
assert.match(source, /body\.emergency_mode === true && \(!reason \|\| reason\.length < 3\)/);
assert.doesNotMatch(source, /createClient|sessionClient\.rpc\(/);

const emergencyBranch = source.split("if (body.emergency_mode === true")[1]?.split("const updates =")[0] ?? "";
assert.ok(emergencyBranch.length > 0, "emergency-mode reason validation must occur before the atomic control RPC");
assert.match(emergencyBranch, /reason\.length < 3/);
console.log("PASS: global emergency controls require a verified full admin, reject Support Admins and use an atomic audited server-only RPC.");
