import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { isTier2User } from '@/lib/kyc';
import { getDiditConfigurationReadiness, getDiditServerConfig } from '@/lib/didit-config';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const MAX_KYC_INITIATION_BODY_BYTES = 16 * 1024;

async function readBoundedBody(req: Request): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return '';

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_KYC_INITIATION_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

type DiditSessionInitiationReservation = {
  reservationId: string;
  leaseToken: string;
};

type DiditSessionInitiationFailureCode =
  | 'PROVIDER_REQUEST_FAILED'
  | 'PROVIDER_RESPONSE_INVALID'
  | 'PROVIDER_SESSION_UNTRUSTED'
  | 'PROVIDER_SESSION_REGISTRATION_FAILED'
  | 'REQUEST_ABORTED';

async function readDiditSessionResponse(response: Response): Promise<Record<string, unknown>> {
  const maxBytes = 64 * 1024;
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error('Didit session response exceeded the allowed size.');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('Didit returned an empty session response.');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Didit session response exceeded the allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* Stream may already be released. */ }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Didit returned an invalid session response.');
  return parsed as Record<string, unknown>;
}

export async function POST(req: NextRequest) {
  let reservationSupabase: ReturnType<typeof getSupabaseAdminClient> | null = null;
  let initiationReservation: DiditSessionInitiationReservation | null = null;

  const releaseInitiationReservation = async (failureCode: DiditSessionInitiationFailureCode): Promise<void> => {
    if (!reservationSupabase || !initiationReservation) return;
    const current = initiationReservation;
    // Clear the local lease before awaiting the network; one request can never
    // accidentally release the same reservation twice.
    initiationReservation = null;
    try {
      const { data, error } = await reservationSupabase.rpc('finish_didit_kyc_session_initiation', {
        p_reservation_id: current.reservationId,
        p_lease_token: current.leaseToken,
        p_failure_code: failureCode,
      });
      if (error || data !== true) {
        console.warn('[KYC INITIATE] Could not release billable-session reservation', {
          code: error?.code || null,
        });
      }
    } catch (releaseError) {
      console.warn('[KYC INITIATE] Reservation release failed safely', {
        error: releaseError instanceof Error ? releaseError.name : 'UnknownError',
      });
    }
  };

  if (process.env.WAYONES_DISABLE_DIDIT_KYC?.trim().toLowerCase() === 'true') {
    return NextResponse.json(
      {
        error: 'KYC_PROVIDER_DISABLED',
        code: 'KYC_PROVIDER_DISABLED',
        message: 'Identity verification is temporarily disabled. No Didit session was created; your existing account restrictions remain in place.',
      },
      { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }

  try {
    // 1. Authenticate one explicit credential source. A supplied Bearer token
    // must validate independently and may not fall back to a different cookie user.
    const supabaseUser = await createClient();
    const authHeader = req.headers.get("authorization");
    let user = null as Awaited<ReturnType<typeof supabaseUser.auth.getUser>>["data"]["user"];

    if (authHeader !== null) {
      const bearerMatch = /^Bearer\s+(.+)$/i.exec(authHeader);
      const bearerToken = bearerMatch?.[1]?.trim() || null;
      if (!bearerToken) {
        return NextResponse.json(
          { error: "unauthorized", message: "A valid Bearer authorization token is required." },
          { status: 401 }
        );
      }

      const adminClient = getSupabaseAdminClient();
      const { data: tokenData, error: tokenError } = await adminClient.auth.getUser(bearerToken);
      if (tokenError || !tokenData?.user) {
        return NextResponse.json(
          { error: "unauthorized", message: "Authentication token is invalid or expired." },
          { status: 401 }
        );
      }
      user = tokenData.user;
    } else {
      const { data: cookieAuth, error: cookieError } = await supabaseUser.auth.getUser();
      if (cookieError || !cookieAuth?.user) {
        return NextResponse.json(
          { error: "unauthorized", message: "Authentication session required to initiate KYC." },
          { status: 401 }
        );
      }
      user = cookieAuth.user;
    }

    if (!user) {
      return NextResponse.json(
        { error: "unauthorized", message: "Authentication session required to initiate KYC." },
        { status: 401 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'kyc:initiate',
      userId: user.id,
      maxRequests: 10,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const contentLength = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_KYC_INITIATION_BODY_BYTES) {
      return NextResponse.json({ error: 'KYC request body is too large.' }, { status: 413 });
    }

    let rawBody: string | null;
    try {
      rawBody = await readBoundedBody(req);
    } catch {
      return NextResponse.json({ error: 'Malformed UTF-8 request body.' }, { status: 400 });
    }
    if (rawBody === null) {
      return NextResponse.json({ error: 'KYC request body is too large.' }, { status: 413 });
    }

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'A valid KYC request object is required.' }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Malformed KYC request JSON.' }, { status: 400 });
    }

    // Hosted Didit collects identity documents directly. WAYONES accepts only
    // the authenticated user reference; no browser-supplied document data is stored.
    const allowedBodyKeys = new Set(['userId']);
    const unsupportedFields = Object.keys(body).filter((key) => !allowedBodyKeys.has(key));
    if (unsupportedFields.length > 0) {
      return NextResponse.json(
        { error: 'Only the authenticated user reference is accepted. Complete document capture on Didit.' },
        { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const requestedUserId = body.userId;
    if (requestedUserId !== undefined &&
        (typeof requestedUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedUserId))) {
      return NextResponse.json({ error: 'Invalid target user ID.' }, { status: 400 });
    }
    let targetUserId = user.id;
    if (requestedUserId && requestedUserId !== user.id) {
      const adminAuth = await verifyServerAdmin(req);
      if (!adminAuth.authorized || !adminAuth.adminId || adminAuth.supportAdmin === true) {
        return NextResponse.json(
          { error: "forbidden", message: "A full verified administrator is required to initiate KYC for another user." },
          { status: 403 }
        );
      }
      targetUserId = requestedUserId;
    }

    const userId = targetUserId;
    const diditReadiness = getDiditConfigurationReadiness();
    const diditConfig = getDiditServerConfig();
    if (!diditReadiness.ready || !diditConfig) {
      return NextResponse.json(
        {
          error: 'Didit verification is not configured or has invalid server settings.',
          code: diditReadiness.status === 'disabled' ? 'KYC_PROVIDER_DISABLED' : 'DIDIT_CONFIGURATION_NOT_READY',
        },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const { apiKey, workflowId, sessionUrl: targetUrl, callbackUrl } = diditConfig;
    const supabase = getSupabaseAdminClient();
    reservationSupabase = supabase;

    // 1. Fetch user status
    const { data: profile, error } = await supabase
      .from('profiles')
      .select('kyc_status, is_banned, is_suspended, is_on_hold, status, kyc_retry_count, kyc_attempts, kyc_last_attempt_at, kyc_submitted_at, is_verified, id_verified, is_kyc_locked')
      .eq('id', userId)
      .single();

    if (error || !profile) {
      return NextResponse.json({ error: 'User profile not found' }, { status: 404 });
    }

    // Rule: Immediately reject if already banned
    if (profile.is_banned || profile.kyc_status === 'banned') {
      return NextResponse.json({ error: 'Account is banned from performing KYC' }, { status: 403 });
    }
    if (
      profile.is_suspended ||
      profile.is_on_hold ||
      ['banned', 'suspended', 'disabled', 'deleted', 'inactive', 'on_hold', 'hold'].includes(
        String(profile.status || '').toLowerCase(),
      )
    ) {
      return NextResponse.json({ error: 'Account is restricted from starting KYC verification.' }, { status: 403 });
    }

    const isApprovedTier2 = isTier2User(profile);
    if (isApprovedTier2) {
      return NextResponse.json({
        success: true,
        message: 'Account is already verified with Tier 2 privileges.',
        status: 'approved',
      });
    }

    if (!isApprovedTier2) {
      const { data: regulatoryDeclaration, error: declarationError } = await supabase
        .from('kyc_regulatory_declarations')
        .select('id')
        .eq('user_id', userId)
        .eq('declaration_version', 'wayones-kyc-regulatory-2026-12-v1')
        .limit(1)
        .maybeSingle();

      if (declarationError) {
        console.error('[KYC INITIATE] Regulatory declaration lookup failed.', {
          code: declarationError.code || null,
        });
        return NextResponse.json(
          { error: 'Unable to verify regulatory declarations. Please retry.', code: 'KYC_REGULATORY_DECLARATION_LOOKUP_FAILED' },
          { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }

      if (!regulatoryDeclaration) {
        return NextResponse.json(
          {
            error: 'Both regulatory declarations are required before identity verification.',
            code: 'KYC_REGULATORY_DECLARATIONS_REQUIRED',
          },
          { status: 403, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }
    }

    // A previously approved identity must never be cleared or sent through a new
    // KYC attempt. Verification flags are compliance state, not stale UI cache.
    if (
      profile.is_verified === true ||
      profile.id_verified === true ||
      ['approved', 'verified'].includes(String(profile.kyc_status || '').toLowerCase())
    ) {
      return NextResponse.json({
        error: 'KYC_ALREADY_APPROVED',
        message: 'Your identity verification is already approved.',
      }, { status: 409 });
    }

    const lastAttemptTime = profile.kyc_last_attempt_at || profile.kyc_submitted_at;
    const hoursSinceLastAttempt = lastAttemptTime ? (Date.now() - new Date(lastAttemptTime).getTime()) / (1000 * 60 * 60) : 999;

    const retryCount = Math.max(Number(profile.kyc_retry_count || 0), Number(profile.kyc_attempts || 0));

    // Retry allowance is support-controlled; elapsed time never resets attempts.
    // A support grant must explicitly clear the lock and replenish the allowance.
    const normalizedKycStatus = String(profile.kyc_status || '').toLowerCase();
    if (profile.is_kyc_locked === true || ['permanently_rejected', 'support_required'].includes(normalizedKycStatus) || retryCount >= 3) {
      return NextResponse.json({
        error: 'KYC_LIMIT_REACHED',
        message: 'Maximum KYC attempts (3/3) reached. Your verification is locked until Support grants another set of attempts. Please contact support.',
      }, { status: 403 });
    }

    // Rule: If under review and within 24 hours, inform user
    if (['in_review', 'under_review', 'pending_review', 'pending'].includes(normalizedKycStatus) && hoursSinceLastAttempt < 24) {
      return NextResponse.json({
        error: 'KYC_UNDER_REVIEW',
        message: 'Your verification is currently under review (active for up to 24 hours). Please wait or sync status.',
      }, { status: 400 });
    }

    // Reserve a single billable KYC attempt in Supabase before calling Didit.
    // The RPC locks the user, rechecks bans/restrictions/retry allowance and
    // prevents concurrent requests from creating multiple paid provider sessions.
    const { data: reservationResult, error: reservationError } = await supabase.rpc(
      'reserve_didit_kyc_session_initiation',
      { p_user_id: userId, p_actor_id: user.id },
    );
    const reservationId = typeof reservationResult?.reservation_id === 'string'
      ? reservationResult.reservation_id
      : '';
    const leaseToken = typeof reservationResult?.lease_token === 'string'
      ? reservationResult.lease_token
      : '';
    const reservationUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    if (reservationError || reservationResult?.success !== true ||
        !reservationUuidPattern.test(reservationId) ||
        !reservationUuidPattern.test(leaseToken)) {
      const reason = typeof reservationResult?.error === 'string' ? reservationResult.error : '';
      console.error('[KYC INITIATE] Session reservation failed safely', {
        code: reservationError?.code || null,
        reason: /^[a-z_]{1,64}$/.test(reason) ? reason : 'unknown',
      });
      const status =
        reason === 'user_not_found' ? 404 :
        ['user_banned', 'account_restricted', 'max_attempts_exceeded'].includes(reason) ? 403 :
        ['already_verified', 'already_in_review', 'initiation_in_progress'].includes(reason) ? 409 : 503;
      return NextResponse.json(
        {
          error: reason || 'KYC session reservation is temporarily unavailable.',
          code: reservationError ? 'KYC_SESSION_RESERVATION_UNAVAILABLE' : 'KYC_SESSION_RESERVATION_REJECTED',
        },
        { status, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    initiationReservation = { reservationId, leaseToken };

    // Create a hosted Didit session only after the database reservation succeeds.
    // Government ID images and OCR payloads remain in Didit; WAYONES never
    // accepts or stores raw identity documents in this initiation request.
    let res: Response;
    try {
      res = await fetch(targetUrl, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflow_id: workflowId,
          vendor_data: userId,
          callback: callbackUrl,
          callback_method: 'initiator',
          metadata: {
            wayones_kyc_initiation_reservation_id: initiationReservation.reservationId,
          },
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (fetchErr: unknown) {
      await releaseInitiationReservation('PROVIDER_REQUEST_FAILED');
      console.error('[KYC INITIATE] Verification provider request failed:', fetchErr instanceof Error ? fetchErr.name : 'unknown error');
      return NextResponse.json({ error: 'Verification service is temporarily unavailable. Please try again later.' }, { status: 502 });
    }

    if (!res.ok) {
      // Do not return the provider response body to the browser; it may contain
      // internal diagnostics or user/provider metadata.
      await releaseInitiationReservation('PROVIDER_REQUEST_FAILED');
      console.error('[KYC INITIATE] Verification provider rejected session request:', res.status);
      return NextResponse.json({ error: 'Failed to create verification session. Please try again later.' }, { status: 502 });
    }

    let session: Record<string, unknown>;
    try {
      session = await readDiditSessionResponse(res);
    } catch {
      await releaseInitiationReservation('PROVIDER_RESPONSE_INVALID');
      return NextResponse.json({ error: 'Didit returned an invalid session response.' }, { status: 502 });
    }
    const sessionId = session.session_id;
    const sessionUrl = typeof session.url === 'string' ? session.url : '';
    let parsedSessionUrl: URL;
    try {
      parsedSessionUrl = new URL(sessionUrl);
    } catch {
      await releaseInitiationReservation('PROVIDER_SESSION_UNTRUSTED');
      return NextResponse.json({ error: 'Verification service returned an invalid session URL' }, { status: 502 });
    }
    const sessionHost = parsedSessionUrl.hostname.toLowerCase();
    const trustedDiditHost = sessionHost === 'verify.didit.me';
    if (
      typeof sessionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) ||
      (typeof session.workflow_id !== 'string' || session.workflow_id !== workflowId) ||
      parsedSessionUrl.protocol !== 'https:' ||
      !trustedDiditHost ||
      parsedSessionUrl.username ||
      parsedSessionUrl.password ||
      parsedSessionUrl.port !== ''
    ) {
      await releaseInitiationReservation('PROVIDER_SESSION_UNTRUSTED');
      console.error('[KYC INITIATE] Verification provider returned an invalid or untrusted session URL.');
      return NextResponse.json({ error: 'Verification service returned an invalid session' }, { status: 502 });
    }

    // The finalizer fences the reservation token and invokes the existing
    // actor-bound secure registration RPC inside one database transaction.
    const currentReservation = initiationReservation;
    if (!currentReservation) {
      return NextResponse.json(
        { error: 'KYC initiation reservation is no longer available.' },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    const { data: finalizeResult, error: finalizeError } = await supabase.rpc(
      'finalize_didit_kyc_session_initiation',
      {
        p_reservation_id: currentReservation.reservationId,
        p_lease_token: currentReservation.leaseToken,
        p_user_id: userId,
        p_actor_id: user.id,
        p_session_id: sessionId,
      },
    );
    if (finalizeError) {
      await releaseInitiationReservation('PROVIDER_SESSION_REGISTRATION_FAILED');
      console.error('[KYC INITIATE] Atomic session finalization failed', {
        code: finalizeError.code || null,
      });
      return NextResponse.json(
        { error: 'KYC session registration is temporarily unavailable.', code: 'KYC_SESSION_FINALIZATION_FAILED' },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    // The finalizer transitions the reservation to COMPLETED or FAILED before
    // returning. Clear the local copy so the catch path cannot release it again.
    initiationReservation = null;
    if (!finalizeResult || finalizeResult.success !== true) {
      const reason = typeof finalizeResult?.error === 'string' ? finalizeResult.error : 'session_registration_failed';
      const status =
        ['max_attempts_exceeded', 'user_banned', 'account_restricted'].includes(reason) ? 403 :
        ['already_in_review', 'already_verified', 'session_already_registered', 'initiation_reservation_expired'].includes(reason) ? 409 : 503;
      return NextResponse.json(
        { error: reason, code: 'KYC_SESSION_REGISTRATION_REJECTED' },
        { status, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    return NextResponse.json({
      success: true,
      url: sessionUrl,
      session_id: sessionId,
      didit_session_id: sessionId,
      status: 'in_review',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch (err) {
    await releaseInitiationReservation('REQUEST_ABORTED');
    console.error('[KYC INITIATE] Request failed safely:', {
      error: err instanceof Error ? err.name : 'UnknownError',
    });
    return NextResponse.json(
      { error: 'Unable to start identity verification. Please try again or contact Support.' },
      { status: 500, headers: { 'Cache-Control': 'no-store, max-age=0' } },
    );
  }
}
