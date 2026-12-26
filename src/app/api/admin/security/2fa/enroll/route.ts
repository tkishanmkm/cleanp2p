import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import speakeasy from 'speakeasy';
import { logAdminSecurityAudit, encryptAdminTOTPSecret } from '@/lib/admin-security';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { isActiveAdminProfile } from '@/lib/admin-2fa-request';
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

    const adminId = user.id;
    const adminEmail = user.email || 'admin';

    // Verify admin status
    const adminDb = createAdminClient();
    const { data: profile, error: profileError } = await adminDb
      .from('profiles')
      .select('id, is_admin, is_admin_account, role, is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted, status, account_status, admin_2fa_enabled, is_2fa_enabled')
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
        return NextResponse.json({ error: 'Support Admin 2FA enrollment must begin outside emergency mode.' }, { status: 403 });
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
      return NextResponse.json({ error: 'Administrator 2FA is already enabled. Disable it or use recovery before enrolling a replacement authenticator.' }, { status: 409 });
    }

    // Generate TOTP secret
    const secret = speakeasy.generateSecret({
      length: 20,
      name: `Wayones Admin (${adminEmail})`,
      issuer: 'Wayones Exchange',
    });

    const otpauthUrl = secret.otpauth_url || '';
    const encryptedSecret = encryptAdminTOTPSecret(secret.base32);

    // Save AES-256-GCM encrypted secret to admin_2fa_secret (pending confirmation)
    const { data: savedSecretRows, error: saveSecretError } = await adminDb
      .from('profiles')
      .update({
        admin_2fa_secret: encryptedSecret,
      })
      .eq('id', adminId)
      .select('id');

    if (saveSecretError || !Array.isArray(savedSecretRows) || savedSecretRows.length !== 1) {
      console.error('Failed to save pending admin 2FA secret:', saveSecretError?.code || null);
      return NextResponse.json({ error: 'Failed to save 2FA enrollment. Please try again.' }, { status: 500 });
    }

    let auditSaved = false;
    if (adminAuth.supportAdmin === true) {
      const { error: supportAuditError } = await adminDb.from('support_admin_activity').insert({
        support_admin_id: adminId,
        emergency_session_id: null,
        action: 'SUPPORT_ADMIN_2FA_ENROLLMENT_STARTED',
        target_type: 'admin_security',
        target_id: adminId,
        outcome: 'succeeded',
        details: { secret_generated: true },
      });
      auditSaved = !supportAuditError;
    } else {
      auditSaved = await logAdminSecurityAudit({
        adminId,
        adminEmail,
        action: 'ADMIN_2FA_ENROLLMENT_STARTED',
        details: { secret_generated: true },
        ipAddress: 'server-observed',
      });
    }
    if (!auditSaved) {
      return NextResponse.json({ error: '2FA enrollment could not be securely audited. Please contact support.' }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      secret: secret.base32,
      otpauthUrl,
    });
  } catch (error: unknown) {
    console.error('2FA Enrollment failed safely.', { errorCode: safeErrorLabel(error) });
    return NextResponse.json({ error: 'Enrollment failed' }, { status: 500 });
  }
}
