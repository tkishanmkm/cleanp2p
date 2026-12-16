import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";
import { isProductionFundsMovementReleased } from "@/lib/security/production-funds-readiness";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, max-age=0" };

export async function GET(req: NextRequest) {
  const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true });
  if (!auth.authorized) {
    return auth.response || NextResponse.json({ success: false, error: "Administrator access required." }, { status: 403, headers: noStore });
  }

  const fundsReleaseReady = isProductionFundsMovementReleased();
  const db = getSupabaseAdminClient();
  const [systemResult, platformResult, emergencyResult] = await Promise.all([
    db.from("system_settings").select("value, updated_at").eq("key", "prevent_withdrawals").maybeSingle(),
    db.from("platform_settings").select("withdrawals_enabled, global_kill_switch_active, updated_at").eq("id", 1).maybeSingle(),
    db.from("system_settings").select("value").eq("key", "emergency_mode").maybeSingle(),
  ]);

  if (systemResult.error || platformResult.error || emergencyResult.error ||
      !systemResult.data || !platformResult.data || !emergencyResult.data ||
      typeof systemResult.data.value !== "boolean" ||
      typeof platformResult.data.withdrawals_enabled !== "boolean" ||
      typeof platformResult.data.global_kill_switch_active !== "boolean" ||
      typeof emergencyResult.data.value !== "boolean") {
    return NextResponse.json({ success: false, error: "Global withdrawal status could not be verified." }, { status: 503, headers: noStore });
  }

  const preventWithdrawals = systemResult.data.value;
  const withdrawalsEnabled = platformResult.data.withdrawals_enabled;
  if (preventWithdrawals === withdrawalsEnabled) {
    return NextResponse.json({ success: false, error: "Global withdrawal controls disagree; changes are blocked pending reconciliation." }, { status: 503, headers: noStore });
  }

  const blockedByKillSwitch = platformResult.data.global_kill_switch_active;
  const blockedByEmergencyMode = emergencyResult.data.value;
  return NextResponse.json({
    success: true,
    withdrawalsEnabled: fundsReleaseReady && withdrawalsEnabled && !preventWithdrawals && !blockedByKillSwitch && !blockedByEmergencyMode,
    configuredEnabled: withdrawalsEnabled && !preventWithdrawals,
    fundsReleaseReady,
    preventWithdrawals,
    globalKillSwitchActive: blockedByKillSwitch,
    emergencyModeActive: blockedByEmergencyMode,
    canEnable: fundsReleaseReady && !blockedByKillSwitch && !blockedByEmergencyMode,
    updatedAt: platformResult.data.updated_at || systemResult.data.updated_at || null,
    supportReadOnly: auth.supportReadOnly === true,
  }, { headers: noStore });
}

export async function POST(req: NextRequest) {
  const auth = await verifyServerAdmin(req, { allowSupportReadOnly: true, requireSupport2FA: true });
  if (
    !auth.authorized || !auth.user || auth.supportAdmin !== true ||
    auth.supportReadOnly === true || !auth.emergencySessionId
  ) {
    return auth.response || NextResponse.json(
      { success: false, error: "An active Support Admin emergency session with verified 2FA is required." },
      { status: 403, headers: noStore },
    );
  }

  const rawBody = await req.text();
  if (rawBody.length > 4096) {
    return NextResponse.json({ success: false, error: "Request body is too large." }, { status: 413, headers: noStore });
  }
  const body = (() => { try { return JSON.parse(rawBody); } catch { return null; } })();
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      typeof body.enabled !== "boolean" || typeof body.reason !== "string") {
    return NextResponse.json({ success: false, error: "A boolean enabled value and reason are required." }, { status: 400, headers: noStore });
  }
  const reason = body.reason.trim();
  if (reason.length < 10 || reason.length > 2000) {
    return NextResponse.json({ success: false, error: "Reason must be between 10 and 2000 characters." }, { status: 400, headers: noStore });
  }

  if (body.enabled === true && !isProductionFundsMovementReleased()) {
    return NextResponse.json({
      success: false,
      error: "Global withdrawals cannot be enabled until production custody and on-chain screening are independently released.",
      code: "PRODUCTION_WITHDRAWALS_RELEASE_DISABLED",
    }, { status: 423, headers: noStore });
  }

  const db = getSupabaseAdminClient();
  const { data, error } = await db.rpc("support_admin_set_global_withdrawals", {
    p_support_admin_id: auth.user.id,
    p_emergency_session_id: auth.emergencySessionId,
    p_enabled: body.enabled,
    p_reason: reason,
  });
  if (error || !data || data.success !== true || data.withdrawals_enabled !== body.enabled) {
    console.error("[SUPPORT_ADMIN_GLOBAL_WITHDRAWALS] atomic control update failed:", error?.code || "invalid_rpc_response");
    const status = error?.code === "42501" ? 403
      : error?.code === "22023" ? 400
      : error?.code === "55000" ? 409
      : 503;
    return NextResponse.json({
      success: false,
      error: status === 403
        ? "Support Admin authorization or emergency-session verification failed."
        : status === 400
          ? "The supplied reason or control value is invalid."
          : status === 409
            ? "Withdrawals cannot be enabled while another global safety control is active, or required settings are unavailable."
            : "The global withdrawal control and audit records could not be safely completed.",
    }, { status, headers: noStore });
  }

  return NextResponse.json({
    success: true,
    withdrawalsEnabled: data.withdrawals_enabled,
    configuredEnabled: data.withdrawals_enabled && data.prevent_withdrawals === false,
    globalKillSwitchActive: data.global_kill_switch_active,
    emergencyModeActive: data.emergency_mode_active,
    message: body.enabled ? "Global withdrawals enabled." : "Global withdrawals disabled.",
  }, { headers: noStore });
}
