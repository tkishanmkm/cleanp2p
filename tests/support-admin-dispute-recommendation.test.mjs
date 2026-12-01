import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(path, `file://${process.cwd()}/`).pathname, "utf8");

test("Support Admin dispute recommendations are private and emergency-session gated", () => {
  const route = read("src/app/api/admin/support-admins/dispute-recommendation/route.ts");
  const auth = read("src/lib/server-admin-auth.ts");
  const ui = read("src/app/adminnarayan/disputes/[tradeId]/page.tsx");
  const migration = read("supabase/migrations/20261201104500_support_admin_private_dispute_recommendations.sql");

  assert.match(route, /allowSupportReadOnly: true, requireSupport2FA: true/);
  assert.match(route, /auth\.supportAdmin !== true/);
  assert.match(route, /auth\.supportReadOnly === true/);
  assert.match(route, /auth\.emergencySessionId/);
  assert.match(route, /support_admin_submit_dispute_recommendation/);
  assert.match(route, /rawBody\.length > 4096/);
  assert.match(auth, /isSupportDisputeRecommendationPath/);
  assert.match(auth, /isSupportGlobalWithdrawalsPath \|\| isSupportDisputeRecommendationPath/);
  assert.match(ui, /Submit Private Recommendation/);
  assert.match(ui, /supportEmergencyActive && trade\.dispute\?\.id/);
  assert.match(ui, /!isSupportAdmin && resolveModal/);
  assert.match(ui, /No buyer or seller notification was sent/);
  assert.doesNotMatch(route, /from\(["']trade_messages["']\)/);
  assert.doesNotMatch(route, /from\(["']trade_system_events["']\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /two_factor_verified_at IS NOT NULL/);
  assert.match(migration, /SUBMIT_DISPUTE_RECOMMENDATION/);
  assert.match(migration, /SUPPORT_ADMIN_DISPUTE_RECOMMENDATION_SUBMITTED/);
  assert.match(migration, /visibility', 'admin_private'/);
});
