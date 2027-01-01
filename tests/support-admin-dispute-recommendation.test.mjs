import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");

test("Support Admin dispute recommendations are private and emergency-session gated", () => {
  const route = read("src/app/api/admin/support-admins/dispute-recommendation/route.ts");
  const auth = read("src/lib/server-admin-auth.ts");
  const ui = read("src/app/adminnarayan/disputes/[tradeId]/page.tsx");
  const migration = read("supabase/migrations/20261201104437_support_admin_private_dispute_recommendations.sql");
  const reviewApi = read("src/app/api/admin/support-admins/dispute-recommendations/route.ts");
  const reviewMigration = read("supabase/migrations/20261201104717_support_admin_dispute_recommendation_superadmin_review.sql");
  const duplicateGuardMigration = read("supabase/migrations/20261201105010_prevent_duplicate_approved_dispute_recommendations.sql");
  const splitMigration = read("supabase/migrations/20261201105427_admin_atomic_support_dispute_split_settlement.sql");
  const splitHardeningMigration = read("supabase/migrations/20261201105609_harden_admin_dispute_split_identity_and_terminal_state.sql");
  const splitFeeMigration = read("supabase/migrations/20261201110101_align_dispute_split_fee_with_escrow_release.sql");
  const splitGateMigration = read("supabase/migrations/20261201105805_require_explicit_db_gate_for_dispute_split_settlement.sql");
  const percentageMigration = read("supabase/migrations/20261201105901_enforce_exact_two_decimal_dispute_split_percentages.sql");
  const disputePage = read("src/app/adminnarayan/disputes/page.tsx");
  const disputeClient = read("src/app/adminnarayan/disputes/dispute-table-client.tsx");
  const legacyResolveApi = read("src/app/api/admin/disputes/resolve/route.ts");
  const legacyResolveAction = read("src/app/adminnarayan/disputes/actions.ts");

  assert.match(route, /allowSupportReadOnly: true, requireSupport2FA: true/);
  assert.match(route, /auth\.supportAdmin !== true/);
  assert.match(route, /auth\.supportReadOnly === true/);
  assert.match(route, /auth\.emergencySessionId/);
  assert.match(route, /support_admin_submit_dispute_recommendation/);
  assert.match(route, /readBoundedJsonObject\(req, 4096\)/);
  assert.match(route, /if \(!parsedBody\.ok\)/);
  assert.doesNotMatch(route, /rawBody\.length/);
  assert.match(auth, /isSupportDisputeRecommendationPath/);
  assert.match(auth, /isSupportGlobalWithdrawalsPath \|\| isSupportDisputeRecommendationPath/);
  assert.match(ui, /Submit Private Recommendation/);
  assert.match(ui, /supportEmergencyActive && trade\.dispute\?\.id/);
  assert.match(ui, /!isSupportAdmin && resolveModal/);
  assert.ok(ui.includes("Support Admins may join and guide the trade chat only in an audited emergency session."));
  assert.match(ui, /confirmJoinModal && \(!isSupportAdmin \|\| supportEmergencyActive\)/);
  assert.match(ui, /Support Admin chat is writable only during an audited emergency session/);
  assert.match(ui, /isSupportAdmin && !supportEmergencyActive/);
  assert.match(ui, /Support Admin emergency session is active/);
  const supportWriteBlock = auth.slice(auth.indexOf("const allowedWrite"), auth.indexOf("if (!allowedRead"));
  assert.match(supportWriteBlock, /isTradeIdPath/);
  assert.doesNotMatch(supportWriteBlock, /isTradeMessagesPath|isTradeSystemMessagePath/);
  const moderatorRoute = read("src/app/api/admin/trades/[tradeId]/route.ts");
  const tradeChatMigration = read("supabase/migrations/20261201124626_support_admin_atomic_trade_chat_write.sql");
  assert.match(moderatorRoute, /requireSupport2FA: true/);
  assert.ok(moderatorRoute.includes('!["join", "message"].includes(action)'));
  assert.match(moderatorRoute, /Support Admins may only join and send trade-chat guidance/);
  assert.match(moderatorRoute, /support_admin_trade_chat_write/);
  assert.match(moderatorRoute, /p_emergency_session_id: emergencySessionId/);
  assert.match(moderatorRoute, /message\.trim\(\)\.length > 1000/);
  assert.match(ui, /maxLength=\{1000\}/);
  const supportChatWriteBranch = moderatorRoute.slice(
    moderatorRoute.indexOf('if (auth.supportAdmin === true && (action === "join" || action === "message"))'),
    moderatorRoute.indexOf("// High-impact administrative mark-paid"),
  );
  assert.doesNotMatch(supportChatWriteBranch, /\.from\(["']trade_messages["']\)/);
  assert.doesNotMatch(supportChatWriteBranch, /\.from\(["']admin_audit_logs["']\)/);
  assert.match(tradeChatMigration, /two_factor_verified_at IS NOT NULL/);
  assert.match(tradeChatMigration, /expires_at > v_now/);
  assert.match(tradeChatMigration, /public\.acquire_support_admin_actor_lock\(p_support_admin_id\)/);
  assert.match(tradeChatMigration, /INSERT INTO public\.admin_audit_logs/);
  assert.match(tradeChatMigration, /INSERT INTO public\.support_admin_activity/);
  assert.match(tradeChatMigration, /visibility[\s\S]*'all'/);
  assert.match(tradeChatMigration, /GRANT EXECUTE ON FUNCTION public\.support_admin_trade_chat_write[\s\S]*TO service_role, postgres/);

  assert.match(ui, /No buyer or seller notification was sent/);
  assert.doesNotMatch(route, /from\(["']trade_messages["']\)/);
  assert.doesNotMatch(route, /from\(["']trade_system_events["']\)/);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /two_factor_verified_at IS NOT NULL/);
  assert.match(migration, /SUBMIT_DISPUTE_RECOMMENDATION/);
  assert.match(migration, /SUPPORT_ADMIN_DISPUTE_RECOMMENDATION_SUBMITTED/);
  assert.match(migration, /visibility', 'admin_private'/);
  assert.match(reviewApi, /is_active_superadmin_identity/);
  assert.match(reviewApi, /auth\.supportAdmin === true/);
  assert.match(reviewApi, /admin_review_support_dispute_recommendation/);
  assert.match(reviewApi, /approved_pending_settlement/);
  assert.match(reviewMigration, /public\.is_active_superadmin_identity/);
  assert.match(reviewMigration, /financial_settlement_executed', false/);
  assert.match(reviewMigration, /approved_pending_settlement/);
  assert.match(duplicateGuardMigration, /pending','approved_pending_settlement','settled/);
  assert.match(reviewApi, /PAXONES_ATOMIC_DISPUTE_SPLIT_SETTLEMENT_ENABLED/);
  assert.match(reviewApi, /admin_settle_support_dispute_split_atomic/);
  assert.match(reviewApi, /DISPUTE_SPLIT_SETTLEMENT_NOT_VERIFIED/);
  assert.match(splitMigration, /admin_settle_support_dispute_split_atomic/);
  assert.match(splitMigration, /record_platform_ledger_entry/);
  assert.match(splitMigration, /trade_dispute_split_seller/);
  assert.match(splitMigration, /trade_dispute_split_buyer/);
  assert.match(splitMigration, /status = 'cancelled'/);
  assert.match(splitMigration, /idempotent/i);
  assert.match(splitHardeningMigration, /DISPUTE_SPLIT_IDENTITY_MISMATCH/);
  assert.match(splitHardeningMigration, /is_disputed = false/);
  assert.ok(splitFeeMigration.includes("v_seller_credit := (v_principal - v_buyer_credit)"));
  assert.match(splitFeeMigration, /v_platform_fee := v_fee/);
  assert.match(splitFeeMigration, /fee follows normal release semantics/i);

  assert.match(splitGateMigration, /admin_dispute_split_settlement_enabled/);
  assert.match(splitGateMigration, /'false'::jsonb/);
  assert.match(splitGateMigration, /DISPUTE_SPLIT_SETTLEMENT_NOT_VERIFIED/);
  assert.match(percentageMigration, /round\(p_buyer_percent, 2\)/);
  assert.match(reviewApi, /isSplitSettlementEnabled/);

  assert.match(disputeClient, /Settle Approved Split/);
  assert.match(disputeClient, /!settlementEnabled/);
  assert.match(legacyResolveApi, /is_active_superadmin_identity/);
  assert.match(legacyResolveAction, /is_active_superadmin_identity/);
  assert.match(disputePage, /is_active_superadmin_identity/);
  assert.match(disputePage, /if \(isSuperadmin !== true\)/);
  assert.match(disputeClient, /canResolveDisputes/);


  assert.match(disputePage, /verifyServerAdmin\(\)/);
  assert.match(disputePage, /auth\.supportAdmin === true/);
  assert.match(disputeClient, /Private Support Admin Recommendations/);
  assert.match(disputeClient, /Approve Final Split/);
  assert.match(disputeClient, /Reject Recommendation/);

});
