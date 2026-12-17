import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { isProductionFundsMovementReleased } from "@/lib/security/production-funds-readiness";
import { readBoundedJsonObject } from "@/lib/security/bounded-json";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, max-age=0" };

async function isSplitSettlementEnabled(db: ReturnType<typeof getSupabaseAdminClient>) {
  if (process.env.PAXONES_ATOMIC_DISPUTE_SPLIT_SETTLEMENT_ENABLED !== "true") return false;
  const { data, error } = await db
    .from("system_settings")
    .select("value")
    .eq("key", "admin_dispute_split_settlement_enabled")
    .maybeSingle();
  return !error && data?.value === true;
}

async function requireSuperadmin(req: NextRequest) {
  const auth = await verifyServerAdmin(req);
  if (!auth.authorized || !auth.adminId || auth.supportAdmin === true) {
    return { auth: null, response: auth.response || NextResponse.json({ success: false, error: "Superadmin access required." }, { status: 403, headers: noStore }) };
  }
  const db = getSupabaseAdminClient();
  const { data, error } = await db.rpc("is_active_superadmin_identity", { p_user_id: auth.adminId });
  if (error || data !== true) {
    return { auth: null, response: NextResponse.json({ success: false, error: "Active Superadmin privileges could not be verified." }, { status: error ? 503 : 403, headers: noStore }) };
  }
  return { auth, response: null };
}

export async function GET(req: NextRequest) {
  const { auth, response } = await requireSuperadmin(req);
  if (response || !auth) return response!;
  const db = getSupabaseAdminClient();
  const { data, error } = await db
    .from("support_admin_dispute_recommendations")
    .select("id, dispute_id, trade_id, support_admin_id, buyer_percent, seller_percent, reason, status, reviewed_by, reviewed_at, review_note, created_at, updated_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) {
    console.error("[SUPERADMIN_DISPUTE_RECOMMENDATIONS] lookup failed:", error.code || "unknown");
    return NextResponse.json({ success: false, error: "Private recommendation queue is unavailable." }, { status: 503, headers: noStore });
  }
  return NextResponse.json({
    success: true,
    recommendations: data || [],
    settlementEnabled: await isSplitSettlementEnabled(db),
  }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const { auth, response } = await requireSuperadmin(req);
  if (response || !auth) return response!;
  const parsedBody = await readBoundedJsonObject(req, 4096);
  if (!parsedBody.ok) {
    return NextResponse.json({ success: false, error: parsedBody.error }, { status: parsedBody.status, headers: noStore });
  }
  const body = parsedBody.data;
  if (typeof body.recommendationId !== "string" ||
      typeof body.decision !== "string" ||
      !["approve", "reject", "settle"].includes(body.decision) ||
      typeof body.reviewNote !== "string") {
    return NextResponse.json({ success: false, error: "A recommendation, approve/reject decision and review note are required." }, { status: 400, headers: noStore });
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const reviewNote = body.reviewNote.trim();
  const buyerPercent = body.buyerPercent;
  if (!uuid.test(body.recommendationId) || reviewNote.length < 10 || reviewNote.length > 2000 ||
      (body.decision === "approve" && (typeof buyerPercent !== "number" || !Number.isFinite(buyerPercent) || buyerPercent < 0 || buyerPercent > 100 || Math.abs(buyerPercent * 100 - Math.round(buyerPercent * 100)) > 1e-7))) {
    return NextResponse.json({ success: false, error: "The review note, recommendation ID or final percentage is invalid." }, { status: 400, headers: noStore });
  }

  if (body.decision === "settle" && !isProductionFundsMovementReleased()) {
    return NextResponse.json({
      success: false,
      error: "Split settlement is disabled until production custody and on-chain screening are independently released.",
      code: "PRODUCTION_DISPUTE_SETTLEMENT_DISABLED",
    }, { status: 423, headers: noStore });
  }

  const db = getSupabaseAdminClient();
  if (body.decision === "settle") {
    if (!(await isSplitSettlementEnabled(db))) {
      return NextResponse.json({
        success: false,
        error: "Split settlement remains disabled until isolated accounting, replay and concurrency tests are verified.",
        code: "DISPUTE_SPLIT_SETTLEMENT_NOT_VERIFIED",
      }, { status: 503, headers: noStore });
    }
    const { data: settlement, error: settlementError } = await db.rpc("admin_settle_support_dispute_split_atomic", {
      p_superadmin_id: auth.adminId,
      p_recommendation_id: body.recommendationId,
      p_reason: reviewNote,
    });
    if (settlementError || !settlement || settlement.success !== true || settlement.audit_logged !== true) {
      console.error("[SUPERADMIN_DISPUTE_SPLIT_SETTLEMENT] settlement failed:", settlementError?.code || "invalid_rpc_response");
      const status = settlementError?.code === "42501" ? 403 : settlementError?.code === "P0002" ? 404 : settlementError?.code === "55000" ? 409 : settlementError?.code === "22023" ? 400 : 503;
      return NextResponse.json({ success: false, error: status === 403 ? "Superadmin authorization failed." : status === 404 ? "Approved recommendation not found." : status === 409 ? "The recommendation or dispute is no longer eligible for settlement." : status === 400 ? "Settlement reason is invalid." : "Atomic split settlement was not confirmed." }, { status, headers: noStore });
    }
    return NextResponse.json({
      success: true,
      recommendation: settlement,
      settlementSucceeded: true,
      audit_logged: true,
      message: "Approved split settled atomically. The trade is marked cancelled and both wallet credits are audited.",
    }, { headers: noStore });
  }

  const { data, error } = await db.rpc("admin_review_support_dispute_recommendation", {
    p_superadmin_id: auth.adminId,
    p_recommendation_id: body.recommendationId,
    p_decision: body.decision,
    p_buyer_percent: body.decision === "approve" ? buyerPercent : null,
    p_review_note: reviewNote,
  });
  if (error || !data || data.success !== true) {
    console.error("[SUPERADMIN_DISPUTE_RECOMMENDATIONS] review failed:", error?.code || "invalid_rpc_response");
    const status = error?.code === "42501" ? 403 : error?.code === "P0002" ? 404 : error?.code === "55000" ? 409 : error?.code === "22023" ? 400 : 503;
    return NextResponse.json({ success: false, error: status === 403 ? "Superadmin authorization failed." : status === 404 ? "Recommendation not found." : status === 409 ? "The recommendation or dispute is no longer pending." : status === 400 ? "Review details are invalid." : "The recommendation review could not be safely recorded." }, { status, headers: noStore });
  }

  return NextResponse.json({
    success: true,
    recommendation: data,
    message: data.status === "approved_pending_settlement"
      ? "Recommendation approved and final split recorded. Escrow has not been settled yet."
      : "Recommendation rejected. The decision was audited.",
  }, { headers: noStore });
}
