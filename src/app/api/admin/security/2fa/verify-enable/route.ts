import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  verifyAdminTOTPToken,
  generateRecoveryPassword,
  hashRecoveryPassword,
  encryptAdminTOTPSecret,
  logAdminSecurityAudit,
} from '@/lib/admin-security';
import { createAdmin2FASessionToken, setAdmin2FACookie } from '@/lib/admin-2fa-session';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { readAdmin2FABody, isActiveAdminProfile } from '@/lib/admin-2fa-request';
import { checkAdmin2FARateLimit, resetAdmin2FAFailures } from '@/lib/admin-2fa-rate-limit';
import { safeErrorLabel } from '@/lib/security/safe-log';

export async function POST(req: NextRequest) {
  try {
    const adminAuth = await verifyServerAdmin(req, { allowSupportReadOnly: true, allowUnenrolled2FA: true });
    if (!adminAuth.authorized) return adminAuth.response!;

    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const parsedBody = await readAdmin2FABody(req);
    if (!parsedBody.ok) return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    if (Object.keys(parsedBody.body).some((key) => key !== 'code')) {
      return NextResponse.json({ error: 'Unsupported 2FA request field.' }, { status: 400 });
    }
    const code = parsedBody.body.code;
    if (typeof code !== 'string' || !/^\d{6,8}$/.test(code)) {
      return NextResponse.json({ error: 'A valid 6-8 digit authenticator code is required.' }, { status: 400 });
    }

    const adminId = user.id;
    const adminEmail = user.email || 'admin';
    const adminDb = createAdminClient();
    const writeSecurityAudit = async (action: string, details: Record<string, unknown>) => {
      if (adminAuth.supportAdmin === true) {
        const { error } = await adminDb.from('support_admin_activity').insert({
          support_admin_id: adminId,
          emergency_session_id: null,
          action,
          target_type: 'admin_security',
          target_id: adminId,
          outcome: 'attempted',
          details,
        });
        return !error;
      }
      return logAdminSecurityAudit({
        adminId,
        adminEmail,
        action,
        details,
        ipAddress: 'server-observed',
      });
    };

    const { data: profile, error: profileError } = await adminDb
      .from('profiles')
      .select('id, admin_2fa_secret, two_factor_secret, is_admin, is_admin_account, role, is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted, status, account_status, admin_2fa_enabled, is_2fa_enabled')
      .eq('id', adminId)
      .single();

    if (profileError) {
      return NextResponse.json({ error: 'Administrator profile could not be verified.' }, { status: 503 });
    }
    if (!profile) {
      return NextResponse.json({ error: 'Administrator profile could not be verified.' }, { status: 503 });
    }
    if (adminAuth.supportAdmin === true) {
      if (adminAuth.supportReadOnly !== true) {
        return NextResponse.json({ error: 'Support Admin 2FA enrollment must be completed outside emergency mode.' }, { status: 403 });
      }
      const { data: supportGrant, error: supportGrantError } = await adminDb
        .from('support_admin_grants')
        .select('is_enabled')
        .eq('user_id', adminId)
        .eq('is_enabled', true)
        .maybeSingle();
      if (supportGrantError) {
        return NextResponse.json({ error: 'Support-admin authorization could not be verified.' }, { status: 503 });
      }
      if (!supportGrant || profile.status !== 'active' ||
          ['banned', 'suspended', 'restricted', 'frozen', 'blocked', 'inactive', 'deleted', 'closed', 'on_hold', 'hold', 'deletion_pending'].includes(String(profile.account_status || '').toLowerCase()) ||
          profile.is_banned || profile.is_suspended || profile.is_restricted || profile.is_on_hold || profile.is_emergency_frozen || profile.is_minor_restricted) {
        return NextResponse.json({ error: 'This Support Admin account is disabled.' }, { status: 403 });
      }
    } else if (!isActiveAdminProfile(profile)) {
      return NextResponse.json({ error: 'This administrator account is disabled.' }, { status: 403 });
    }
    if (profile.admin_2fa_enabled || profile.is_2fa_enabled) {
      return NextResponse.json({ error: 'Administrator 2FA is already enabled.' }, { status: 409 });
    }
    let rateLimit;
    try {
      rateLimit = await checkAdmin2FARateLimit(adminId);
    } catch {
      return NextResponse.json({ error: 'Administrator 2FA protection is temporarily unavailable.' }, { status: 503 });
    }
    if (!rateLimit.allowed) {
      const auditSaved = await writeSecurityAudit('ADMIN_2FA_ENABLE_RATE_LIMITED', {
        retryAfterSeconds: rateLimit.retryAfterSeconds,
      });
      if (!auditSaved) return NextResponse.json({ error: 'Rate-limited enrollment could not be securely audited.' }, { status: 503 });
      return NextResponse.json({ error: 'Too many 2FA attempts. Try again later.', retryAfterSeconds: rateLimit.retryAfterSeconds }, { status: 429 });
    }

    const secret = profile.admin_2fa_secret || profile.two_factor_secret;
    if (!secret) {
      return NextResponse.json({ error: 'No 2FA enrollment pending. Please start 2FA setup first.' }, { status: 400 });
    }

    const isValid = verifyAdminTOTPToken(secret, code);
    if (!isValid) {
      const remaining = rateLimit;
      const auditSaved = await writeSecurityAudit('ADMIN_2FA_VERIFICATION_FAILED', {
        reason: 'Invalid TOTP code during enablement',
        remainingAttempts: remaining.remainingAttempts,
      });
      if (!auditSaved) {
        return NextResponse.json({ error: '2FA failure could not be securely audited.' }, { status: 503 });
      }
      return NextResponse.json({ error: 'Invalid 6-digit authenticator code', remainingAttempts: remaining.remainingAttempts }, { status: 400 });
    }

    // Code is valid! Generate Recovery Password and enable 2FA
    const rawRecoveryPassword = generateRecoveryPassword();
    const recoveryHash = hashRecoveryPassword(rawRecoveryPassword);
    const nowIso = new Date().toISOString();
    const encryptedSecret = encryptAdminTOTPSecret(secret);

    const { data: enableResult, error: enableError } = await adminDb.rpc('enable_admin_2fa_atomic', {
      p_admin_id: adminId,
      p_expected_encrypted_secret: encryptedSecret,
      p_admin_email: adminEmail,
      p_recovery_hash: recoveryHash,
      p_now: nowIso,
    });
    if (enableError || enableResult !== true) {
      console.error('Failed to atomically enable admin 2FA:', enableError?.code || null);
      return NextResponse.json({ error: 'Failed to enable 2FA. Please try again.' }, { status: 503 });
    }
    try {
      await resetAdmin2FAFailures(adminId);
    } catch {
      return NextResponse.json({ error: '2FA was enabled but the security rate limit could not be reset. Contact support.' }, { status: 503 });
    }

    const sessionToken = createAdmin2FASessionToken(adminId, nowIso);

    const response = NextResponse.json({
      success: true,
      recoveryPassword: rawRecoveryPassword,
      message: 'Admin 2FA Authenticator successfully enabled.',
    });

    setAdmin2FACookie(response, sessionToken);
    return response;
  } catch (error: unknown) {
    console.error('2FA Enable failed safely.', { errorCode: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Verification failed' }, { status: 500 });
  }
}
