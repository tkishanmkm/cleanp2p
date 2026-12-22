import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const auth = read("../src/lib/server-admin-auth.ts");
const middleware = read("../src/middleware.ts");
const shell = read("../src/app/adminnarayan/admin-shell.tsx");
const submitRecommendation = read("../src/app/api/admin/support-admins/dispute-recommendation/route.ts");
const reviewRecommendation = read("../src/app/api/admin/support-admins/dispute-recommendations/route.ts");

test("Support Admin cannot access trade cases, chat or dispute recommendation APIs", () => {
  const allowlist = auth.slice(auth.indexOf("const allowedRead"), auth.indexOf("if (!allowedRead && !allowedWrite)"));
  assert.doesNotMatch(allowlist, /isTradeIdPath|isTradeMessagesPath|isTradeSystemMessagePath|dispute-recommendation/);
  assert.doesNotMatch(middleware, /'\/api\/admin\/trades/);
  assert.doesNotMatch(shell, /Private Support Admin Recommendations|Submit Private Recommendation|supportMode === "emergency"[\s\S]*trade chat/);
  assert.match(submitRecommendation, /verifyServerAdmin\(req, \{ allowSupportReadOnly: true, requireSupport2FA: true \}\)/);
  assert.match(submitRecommendation, /auth\.supportAdmin !== true/);
  assert.match(submitRecommendation, /auth\.supportReadOnly === true/);
});

test("Dispute recommendation review and any escrow settlement remain Superadmin-only", () => {
  assert.match(reviewRecommendation, /async function requireSuperadmin/);
  assert.match(reviewRecommendation, /is_active_superadmin_identity/);
  assert.match(reviewRecommendation, /auth\.supportAdmin === true/);
  assert.match(reviewRecommendation, /PRODUCTION_DISPUTE_SETTLEMENT_DISABLED/);
});
