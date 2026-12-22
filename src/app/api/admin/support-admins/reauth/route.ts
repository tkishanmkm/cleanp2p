import { NextRequest, NextResponse } from "next/server";
import { createClient, getSupabaseAdminClient } from "@/lib/supabase/server";
import { ensureAdminTOTPSecretEncrypted } from "@/lib/admin-2fa-crypto";
import { verifyAdminTOTPToken } from "@/lib/admin-security";
import { createAdmin2FASessionToken, setAdmin2FACookie } from "@/lib/admin-2fa-session";
import { readAdmin2FABody, isActiveAdminProfile } from "@/lib/admin-2fa-request";
import { checkAdmin2FARateLimit, resetAdmin2FAFailures } from "@/lib/admin-2fa-rate-limit";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store, max-age=0" };

async function recordSupportReauthAudit(
  adminDb: ReturnType<typeof getSupabaseAdminClient>,
  adminId: string,
  action: string,
  outcome: "attempted" | "denied" | "succeeded",
  details: Record<string, unknown> = {},
): Promise<boolean> {
  const { error } = await adminDb.from("support_admin_activity").insert({
    support_admin_id: adminId,
    emergency_session_id: null,
    action,
    target_type: "admin_security",
    target_id: adminId,
    outcome,
    details: {
      ...details,
      reauthentication: true,
      emergency_session_created: false,
    },
  });
  if (error) {
    console.error("[SUPPORT_ADMIN_REAUTH] audit write failed:", error.code || "database_error");
    return false;
  }
  return true;
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json(
        { success: false, error: "Authentication required." },
        { status: 401, headers: noStore },
      );
    }

    const parsedBody = await readAdmin2FABody(req);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { success: false, error: parsedBody.error },
        { status: parsedBody.status, headers: noStore },
      );
    }
    if (Object.keys(parsedBody.body).some((key) => key !== "code")) {
      return NextResponse.json(
        { success: false, error: "Unsupported reauthentication request field." },
        { status: 400, headers: noStore },
      );
    }
    const code = parsedBody.body.code;
    if (typeof code !== "string" || !/^\d{6,8}$/.test(code)) {
      return NextResponse.json(
        { success: false, error: "Enter the current 6–8 digit authenticator code." },
        { status: 400, headers: noStore },
      );
    }

    const adminId = user.id;
    const adminDb = getSupabaseAdminClient();
    const [{ data: grant, error: grantError }, { data: profile, error: profileError }] = await Promise.all([
      adminDb.from("support_admin_grants")
        .select("user_id, is_enabled")
        .eq("user_id", adminId)
        .eq("is_enabled", true)
        .maybeSingle(),
      adminDb.from("profiles")
        .select("id, email, status, account_status, is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted, role, is_admin, is_admin_account, admin_2fa_enabled, is_2fa_enabled, admin_2fa_secret, two_factor_secret, totp_secret, is_mfa_enabled, two_factor_enabled, admin_2fa_recovery_updated_at")
        .eq("id", adminId)
        .maybeSingle(),
    ]);

    if (grantError || profileError || !profile) {
      console.error("[SUPPORT_ADMIN_REAUTH] eligibility lookup failed:", grantError?.code || profileError?.code || "profile_missing");
      return NextResponse.json(
        { success: false, error: "Support-admin authorization could not be verified." },
        { status: 503, headers: noStore },
      );
    }
    if (!grant || grant.is_enabled !== true || !isActiveAdminProfile(profile)) {
      return NextResponse.json(
        { success: false, error: "This Support Admin account is not eligible to sign in." },
        { status: 403, headers: noStore },
      );
    }

    // A full administrator must use the full-admin challenge and may not
    // downgrade to a support grant to obtain a replacement session.
    const { data: adminRows, error: adminVerificationError } = await adminDb.rpc(
      "verify_admin_login",
      { user_uuid: adminId },
    );
    if (adminVerificationError) {
      console.error("[SUPPORT_ADMIN_REAUTH] canonical full-admin lookup failed:", adminVerificationError.code || "database_error");
      return NextResponse.json(
        { success: false, error: "Administrator identity could not be verified." },
        { status: 503, headers: noStore },
      );
    }
    const adminVerification = Array.isArray(adminRows) ? adminRows[0] : null;
    if (adminVerification?.is_valid === true) {
      return NextResponse.json(
        { success: false, error: "Full administrators must use the full-admin authentication flow." },
        { status: 403, headers: noStore },
      );
    }

    if (profile.admin_2fa_enabled !== true && profile.is_2fa_enabled !== true) {
      return NextResponse.json(
        { success: false, error: "Administrator authenticator enrollment is required before reauthentication." },
        { status: 403, headers: noStore },
      );
    }

    let encryptedSecret = "";
    try {
      encryptedSecret = await ensureAdminTOTPSecretEncrypted(adminDb, adminId, profile);
    } catch {
      return NextResponse.json(
        { success: false, error: "The registered authenticator could not be securely verified." },
        { status: 503, headers: noStore },
      );
    }
    if (!encryptedSecret) {
      return NextResponse.json(
        { success: false, error: "The registered authenticator is unavailable." },
        { status: 503, headers: noStore },
      );
    }

    let rateLimit;
    try {
      rateLimit = await checkAdmin2FARateLimit(adminId);
    } catch {
      return NextResponse.json(
        { success: false, error: "Administrator 2FA protection is temporarily unavailable." },
        { status: 503, headers: noStore },
      );
    }

    if (!rateLimit.allowed) {
      const auditSaved = await recordSupportReauthAudit(
        adminDb,
        adminId,
        "SUPPORT_ADMIN_2FA_REAUTH_RATE_LIMITED",
        "denied",
        { retryAfterSeconds: rateLimit.retryAfterSeconds },
      );
      if (!auditSaved) {
        return NextResponse.json(
          { success: false, error: "The rate-limited attempt could not be securely audited." },
          { status: 503, headers: noStore },
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: "Too many authenticator attempts. Try again later.",
          retryAfterSeconds: rateLimit.retryAfterSeconds,
        },
        { status: 429, headers: noStore },
      );
    }

    if (!verifyAdminTOTPToken(encryptedSecret, code)) {
      const auditSaved = await recordSupportReauthAudit(
        adminDb,
        adminId,
        "SUPPORT_ADMIN_2FA_REAUTH_FAILED",
        "denied",
        { remainingAttempts: rateLimit.remainingAttempts },
      );
      if (!auditSaved) {
        return NextResponse.json(
          { success: false, error: "The failed authenticator attempt could not be securely audited." },
          { status: 503, headers: noStore },
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: "The authenticator code is invalid or expired.",
          remainingAttempts: rateLimit.remainingAttempts,
        },
        { status: 401, headers: noStore },
      );
    }

    try {
      await resetAdmin2FAFailures(adminId);
    } catch {
      return NextResponse.json(
        { success: false, error: "The authenticator was verified but the security rate limit could not be reset." },
        { status: 503, headers: noStore },
      );
    }

    const securityVersion = profile.admin_2fa_recovery_updated_at || adminId;
    let sessionToken: string;
    try {
      sessionToken = createAdmin2FASessionToken(adminId, securityVersion);
    } catch {
      return NextResponse.json(
        { success: false, error: "Secure administrator session signing is unavailable." },
        { status: 503, headers: noStore },
      );
    }

    const auditSaved = await recordSupportReauthAudit(
      adminDb,
      adminId,
      "SUPPORT_ADMIN_2FA_REAUTH_SUCCEEDED",
      "succeeded",
      { session_issued: true },
    );
    if (!auditSaved) {
      return NextResponse.json(
        { success: false, error: "Reauthentication could not be securely audited; no session was issued." },
        { status: 503, headers: noStore },
      );
    }

    const response = NextResponse.json(
      {
        success: true,
        message: "Support Admin session reauthenticated. Emergency access was not activated or extended.",
      },
      { headers: noStore },
    );
    setAdmin2FACookie(response, sessionToken);
    return response;
  } catch (error: unknown) {
    console.error("[SUPPORT_ADMIN_REAUTH] request failed:", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json(
      { success: false, error: "Support Admin reauthentication failed." },
      { status: 500, headers: noStore },
    );
  }
}
