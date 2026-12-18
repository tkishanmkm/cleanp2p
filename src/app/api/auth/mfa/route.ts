import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceSupabaseMfaAal2, getSupabaseMfaStatus } from '@/lib/security/supabase-mfa';

export const dynamic = 'force-dynamic';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function noStoreJson(payload: unknown, status = 200): NextResponse {
  return NextResponse.json(payload, {
    status,
    headers: { 'Cache-Control': 'no-store, max-age=0' },
  });
}

async function logMfaAuditEvent(
  userId: string,
  action: string,
  details: Record<string, string | boolean | null>,
): Promise<void> {
  try {
    const adminClient = getSupabaseAdminClient();
    await adminClient.from('user_security_audit_logs').insert({
      user_id: userId,
      action,
      details,
    });
  } catch {
    // Audit logging should never leak secrets or crash after verified Auth state changes.
  }
}

export async function GET(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return noStoreJson({ error: 'Unauthorized' }, 401);
  }

  const rateLimited = await enforceApiRateLimit(req, {
    scope: 'auth:mfa_status',
    userId: user.id,
    maxRequests: 40,
    windowSeconds: 300,
  });
  if (rateLimited) return rateLimited;

  const status = await getSupabaseMfaStatus(supabase);
  return noStoreJson({
    success: true,
    ...status,
  });
}

export async function POST(req: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return noStoreJson({ error: 'Unauthorized' }, 401);
  }

  const rateLimited = await enforceApiRateLimit(req, {
    scope: 'auth:mfa_mutation',
    userId: user.id,
    maxRequests: 25,
    windowSeconds: 300,
  });
  if (rateLimited) return rateLimited;

  const parsed = await readBoundedJsonObject(req, 4 * 1024);
  if (!parsed.ok) {
    return noStoreJson({ error: parsed.error }, parsed.status);
  }

  const body = parsed.data;
  const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';

  if (action === 'enroll') {
    const rawName = typeof body.friendlyName === 'string' ? body.friendlyName.trim() : '';
    const friendlyName =
      rawName.replace(/[^A-Za-z0-9 ._@-]/g, '').slice(0, 48) ||
      `WAYONES Authenticator (${new Date().toISOString().slice(0, 10)})`;

    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName,
      issuer: 'WAYONES',
    });

    if (error || !data) {
      return noStoreJson(
        { error: 'Unable to start TOTP authenticator enrollment.' },
        400,
      );
    }

    await logMfaAuditEvent(user.id, 'supabase_mfa_enroll_started', {
      factorId: data.id,
      friendlyName: data.friendly_name || friendlyName,
    });

    return noStoreJson({
      success: true,
      factorId: data.id,
      friendlyName: data.friendly_name || friendlyName,
      qrCodeSvg: data.totp?.qr_code || null,
      otpauthUri: data.totp?.uri || null,
    });
  }

  if (action === 'challenge') {
    const factorId = typeof body.factorId === 'string' ? body.factorId.trim() : '';
    if (!UUID_REGEX.test(factorId)) {
      return noStoreJson({ error: 'Valid factorId is required.' }, 400);
    }

    const { data, error } = await supabase.auth.mfa.challenge({ factorId });
    if (error || !data) {
      return noStoreJson({ error: 'Unable to initiate MFA challenge.' }, 400);
    }

    return noStoreJson({
      success: true,
      factorId,
      challengeId: data.id,
      expiresAt: data.expires_at ?? null,
    });
  }

  if (action === 'verify') {
    const factorId = typeof body.factorId === 'string' ? body.factorId.trim() : '';
    const code = typeof body.code === 'string' ? body.code.replace(/\s+/g, '').trim() : '';
    let challengeId = typeof body.challengeId === 'string' ? body.challengeId.trim() : '';

    if (!UUID_REGEX.test(factorId)) {
      return noStoreJson({ error: 'Valid factorId is required.' }, 400);
    }
    if (!/^\d{6}$/.test(code)) {
      return noStoreJson({ error: 'A 6-digit numeric TOTP code is required.' }, 400);
    }

    if (!challengeId) {
      const challengeRes = await supabase.auth.mfa.challenge({ factorId });
      if (challengeRes.error || !challengeRes.data?.id) {
        return noStoreJson({ error: 'Unable to create MFA verification challenge.' }, 400);
      }
      challengeId = challengeRes.data.id;
    } else if (!UUID_REGEX.test(challengeId)) {
      return noStoreJson({ error: 'Invalid challengeId.' }, 400);
    }

    const { error: verifyError } = await supabase.auth.mfa.verify({
      factorId,
      challengeId,
      code,
    });

    if (verifyError) {
      await logMfaAuditEvent(user.id, 'supabase_mfa_verify_failed', {
        factorId,
      });
      return noStoreJson({ error: 'Invalid or expired 6-digit authenticator code.' }, 403);
    }

    await logMfaAuditEvent(user.id, 'supabase_mfa_verified', {
      factorId,
      aal2: true,
    });

    const updatedStatus = await getSupabaseMfaStatus(supabase);
    return noStoreJson({
      success: true,
      ...updatedStatus,
    });
  }

  if (action === 'unenroll') {
    const factorId = typeof body.factorId === 'string' ? body.factorId.trim() : '';
    if (!UUID_REGEX.test(factorId)) {
      return noStoreJson({ error: 'Valid factorId is required.' }, 400);
    }

    // Check target factor ownership/status first. Verified factors strictly require AAL2 session.
    const statusBefore = await getSupabaseMfaStatus(supabase);
    if (!statusBefore.available) {
      return noStoreJson({ error: 'Unable to verify MFA factor status.', code: 'MFA_STATUS_UNAVAILABLE' }, 503);
    }

    const targetFactor = statusBefore.factors.find((f) => f.id === factorId);
    if (!targetFactor) {
      return noStoreJson({ error: 'Authenticator factor not found.' }, 404);
    }

    if (targetFactor.status === 'verified') {
      const aalGate = await enforceSupabaseMfaAal2(supabase, {
        requireEnrollment: true,
        actionLabel: 'remove a verified TOTP authenticator factor',
      });
      if (!aalGate.ok) {
        return aalGate.response;
      }
    }

    const { error: unenrollError } = await supabase.auth.mfa.unenroll({ factorId });
    if (unenrollError) {
      return noStoreJson({ error: 'Unable to remove TOTP authenticator factor.' }, 400);
    }

    await logMfaAuditEvent(user.id, 'supabase_mfa_unenrolled', {
      factorId,
      wasVerified: targetFactor.status === 'verified',
    });

    const updatedStatus = await getSupabaseMfaStatus(supabase);
    return noStoreJson({
      success: true,
      ...updatedStatus,
    });
  }

  return noStoreJson({ error: 'Unsupported MFA action.' }, 400);
}
