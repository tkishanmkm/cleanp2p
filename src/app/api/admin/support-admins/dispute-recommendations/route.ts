import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, max-age=0" };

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
  return NextResponse.json({ success: true, recommendations: data || [] }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const { auth, response } = await requireSuperadmin(req);
  if (response || !auth) return response!;
  const rawBody = await req.text();
  if (rawBody.length > 4096) return NextResponse.json({ success: false, error: "Request body is too large." }, { status: 413, headers: noStore });
  const body = (() => { try { return JSON.parse(rawBody); } catch { return null; } })();
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.recommendationId !== "string" ||
      !["approve", "reject"].includes(body.decision) ||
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

  const db = getSupabaseAdminClient();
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
