import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { getDiditConfigurationReadiness } from "@/lib/didit-config";

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true, requireSupport2FA: true });
  if (
    !auth.authorized ||
    !auth.user ||
    auth.supportAdmin !== true ||
    auth.supportReadOnly === true ||
    !auth.emergencySessionId
  ) {
    return auth.response || NextResponse.json(
      { success: false, error: "An active Support Admin emergency session with verified 2FA is required." },
      { status: 403, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  // A support retry grant is meaningful only when the configured Didit integration
  // can create a session. This checks local server configuration only; the operator
  // must separately ensure the configured stable workflow is published and billable.
  const providerReadiness = getDiditConfigurationReadiness();
  if (!providerReadiness.ready) {
    return NextResponse.json(
      {
        success: false,
        error: 'KYC retry grants are unavailable until the Didit integration is configured.',
        code: providerReadiness.status === 'disabled' ? 'KYC_PROVIDER_DISABLED' : 'DIDIT_CONFIGURATION_NOT_READY',
        missing: providerReadiness.missing,
        invalid: providerReadiness.invalid,
      },
      { status: 503, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  const contentLength = Number(req.headers.get("content-length") || 0);
  if (Number.isFinite(contentLength) && contentLength > 4096) {
    return NextResponse.json({ success: false, error: "Request body is too large." }, { status: 413 });
  }

  const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ success: false, error: "A valid JSON object is required." }, { status: 400 });
  }

  const targetUserId = typeof body.targetUserId === "string" ? body.targetUserId.trim() : "";
  const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!UUID_PATTERN.test(targetUserId) || !UUID_PATTERN.test(requestId) || reason.length < 10 || reason.length > 2000) {
    return NextResponse.json(
      { success: false, error: "A valid target UUID, request ID, and reason between 10 and 2000 characters are required." },
      { status: 400 },
    );
  }
  if (targetUserId === auth.user.id) {
    return NextResponse.json({ success: false, error: "Support Admins cannot grant KYC retries to their own account." }, { status: 403 });
  }

  const db = getSupabaseAdminClient();
  const { data, error } = await db.rpc("grant_support_admin_kyc_retries", {
    p_support_admin_id: auth.user.id,
    p_emergency_session_id: auth.emergencySessionId,
    p_target_user_id: targetUserId,
    p_request_id: requestId,
    p_reason: reason,
  });
  if (error || !data || data.success !== true) {
    console.error("[SUPPORT_KYC_RETRY_GRANT] database grant failed:", error?.code || "unsuccessful_rpc_result");
    const status = error?.code === "42501" ? 403 : error?.code === "P0002" ? 404 : error?.code === "22023" || error?.code === "23505" ? 409 : 503;
    return NextResponse.json(
      { success: false, error: status === 403
        ? "Support Admin authorization or target eligibility was rejected."
        : status === 404
          ? "The target user was not found."
          : status === 409
            ? "The retry grant cannot be applied to the user's current KYC state."
            : "KYC retry grant and audit could not be safely completed." },
      { status, headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }

  return NextResponse.json({
    success: true,
    grantId: data.grant_id,
    grantedAttempts: 3,
    idempotentReplay: data.idempotent_replay === true,
    message: "Three additional KYC attempts have been granted and recorded in the audit history.",
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
