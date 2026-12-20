import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/supabase/server";
import { verifyServerAdmin } from "@/lib/server-admin-auth";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  // This own-account status endpoint is the sole support read surface before
  // TOTP enrollment. It returns no customer or platform data.
  const auth = await verifyServerAdmin(req, {
    allowSupportReadOnly: true,
    allowUnenrolled2FA: true,
  });
  if (!auth.authorized || !auth.user) {
    return auth.response || NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  if (auth.supportAdmin !== true && auth.supportReadOnly !== true) {
    return NextResponse.json({ success: true, isSupportAdmin: false, emergencyActive: false, twoFactorEnabled: true });
  }

  const db = getSupabaseAdminClient();
  const [{ data: grant, error: grantError }, { data: profile, error: profileError }] = await Promise.all([
    db.from("support_admin_grants")
      .select("is_enabled, emergency_uses_granted, emergency_uses_consumed, emergency_uses_remaining")
      .eq("user_id", auth.user.id)
      .maybeSingle(),
    db.from("profiles")
      .select("admin_2fa_enabled, is_2fa_enabled")
      .eq("id", auth.user.id)
      .maybeSingle(),
  ]);

  if (grantError || profileError || !profile) {
    console.error("[SUPPORT_ADMIN_STATUS] own-account lookup failed:", grantError?.code || profileError?.code || "profile_missing");
    return NextResponse.json({ success: false, error: "Support-admin status is unavailable." }, { status: 503 });
  }

  const twoFactorEnabled = profile.admin_2fa_enabled === true || profile.is_2fa_enabled === true;
  if (!grant || !grant.is_enabled) {
    return NextResponse.json({
      success: true,
      isSupportAdmin: false,
      emergencyActive: false,
      twoFactorEnabled,
    }, { headers: { "Cache-Control": "no-store, max-age=0" } });
  }

  const { data: session, error: sessionError } = await db
    .from("support_admin_emergency_sessions")
    .select("id, activated_at, expires_at")
    .eq("support_admin_id", auth.user.id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("activated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (sessionError) {
    console.error("[SUPPORT_ADMIN_STATUS] session lookup failed:", sessionError.code || "unknown");
    return NextResponse.json({ success: false, error: "Emergency-mode status is unavailable." }, { status: 503 });
  }

  return NextResponse.json({
    success: true,
    isSupportAdmin: true,
    emergencyActive: Boolean(session),
    emergencySessionId: session?.id ?? null,
    emergencyExpiresAt: session?.expires_at ?? null,
    usesGranted: grant.emergency_uses_granted,
    usesConsumed: grant.emergency_uses_consumed,
    usesRemaining: grant.emergency_uses_remaining,
    supportReadOnly: !session,
    twoFactorEnabled,
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
