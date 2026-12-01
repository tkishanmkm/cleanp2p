import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "no-store, max-age=0" };

export async function POST(req: NextRequest) {
  const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true, requireSupport2FA: true });
  if (!auth.authorized || !auth.user || auth.supportAdmin !== true ||
      auth.supportReadOnly === true || !auth.emergencySessionId) {
    return auth.response || NextResponse.json(
      { success: false, error: "An active Support Admin emergency session with verified 2FA is required." },
      { status: 403, headers: noStore },
    );
  }

  const contentLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 4096) {
    return NextResponse.json({ success: false, error: "Request body is too large." }, { status: 413, headers: noStore });
  }
  const rawBody = await req.text();
  if (rawBody.length > 4096) {
    return NextResponse.json({ success: false, error: "Request body is too large." }, { status: 413, headers: noStore });
  }
  const body = (() => { try { return JSON.parse(rawBody); } catch { return null; } })();
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.disputeId !== "string" ||
      typeof body.buyerPercent !== "number" || !Number.isFinite(body.buyerPercent) ||
      typeof body.reason !== "string") {
    return NextResponse.json(
      { success: false, error: "A dispute ID, finite buyer percentage, and reason are required." },
      { status: 400, headers: noStore },
    );
  }

  const disputeId = body.disputeId.trim();
  const reason = body.reason.trim();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuid.test(disputeId) || body.buyerPercent < 0 || body.buyerPercent > 100 ||
      Math.abs(body.buyerPercent * 100 - Math.round(body.buyerPercent * 100)) > 1e-7 ||
      reason.length < 10 || reason.length > 2000) {
    return NextResponse.json(
      { success: false, error: "Use a valid dispute UUID, buyer percentage from 0 to 100 (up to 2 decimals), and reason between 10 and 2000 characters." },
      { status: 400, headers: noStore },
    );
  }

  const db = getSupabaseAdminClient();
  const { data, error } = await db.rpc("support_admin_submit_dispute_recommendation", {
    p_support_admin_id: auth.user.id,
    p_emergency_session_id: auth.emergencySessionId,
    p_dispute_id: disputeId,
    p_buyer_percent: body.buyerPercent,
    p_reason: reason,
  });

  if (error || !data || data.success !== true || !data.recommendation_id) {
    console.error("[SUPPORT_ADMIN_DISPUTE_RECOMMENDATION] submission failed:", error?.code || "invalid_rpc_response");
    const status = error?.code === "42501" ? 403
      : error?.code === "P0002" ? 404
      : error?.code === "22023" ? 400
      : error?.code === "55000" ? 409
      : error?.code === "23505" ? 409
      : 503;
    return NextResponse.json({
      success: false,
      error: status === 403 ? "Support Admin authorization or emergency-session verification failed."
        : status === 404 ? "The dispute or associated trade was not found."
        : status === 400 ? "The recommendation details are invalid."
        : status === 409 ? "The dispute is no longer open or already has a pending recommendation."
        : "The private recommendation could not be safely recorded.",
    }, { status, headers: noStore });
  }

  return NextResponse.json({
    success: true,
    recommendation: {
      id: data.recommendation_id,
      disputeId: data.dispute_id,
      tradeId: data.trade_id,
      buyerPercent: data.buyer_percent,
      sellerPercent: data.seller_percent,
      status: data.status,
    },
    message: "Private recommendation submitted for Superadmin review. No message or award notice was sent to either trader.",
  }, { headers: noStore });
}
