import { NextRequest, NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { isTier2User } from '@/lib/kyc';
import { getDiditConfigurationReadiness, getDiditServerConfig } from '@/lib/didit-config';
import { getDiditWorkflowPreflight } from '@/lib/didit-workflow-preflight';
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
  let reservationClient: ReturnType<typeof getSupabaseAdminClient> | null = null;
  let initiationReservation: { reservationId: string; leaseToken: string } | null = null;

  const releaseInitiationReservation = async (
    failureCode:
      | 'PROVIDER_REQUEST_FAILED'
      | 'PROVIDER_RESPONSE_INVALID'
      | 'PROVIDER_SESSION_UNTRUSTED'
      | 'PROVIDER_SESSION_REGISTRATION_FAILED'
      | 'REQUEST_ABORTED',
  ) => {
    if (!reservationClient || !initiationReservation) return;
    const reservation = initiationReservation;
    initiationReservation = null;
    const { error: releaseError } = await reservationClient.rpc(
      'finish_didit_kyc_session_initiation',
      {
        p_reservation_id: reservation.reservationId,
        p_lease_token: reservation.leaseToken,
        p_failure_code: failureCode,
      },
    );
    if (releaseError) {
      console.error('[KYC INITIATE] Session reservation release failed safely.', {
        code: releaseError.code || null,
        failureCode,
      });
    }
  };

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

    // Identity documents and personal address data are collected only in the
    // hosted verification flow. The two booleans are explicit, versioned declarations.
    const allowedBodyKeys = new Set(['userId', 'nonUsResident', 'notPoliticallyExposed']);
    const unsupportedFields = Object.keys(body).filter((key) => !allowedBodyKeys.has(key));
    if (unsupportedFields.length > 0) {
      return NextResponse.json(
        { error: 'Only the authenticated user reference and the two required declarations are accepted. Complete document capture in the hosted verification session.' },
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

    const isSelfInitiated = targetUserId === user.id;
    if (isSelfInitiated &&
        (body.nonUsResident !== true || body.notPoliticallyExposed !== true)) {
      return NextResponse.json(
        {
          error: 'Both regulatory declarations must be confirmed before identity verification.',
          code: 'KYC_REGULATORY_DECLARATIONS_REQUIRED',
        },
        { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    if (!isSelfInitiated &&
        (body.nonUsResident !== undefined || body.notPoliticallyExposed !== undefined)) {
      return NextResponse.json(
        { error: 'An administrator cannot submit regulatory declarations on behalf of another person.' },
        { status: 400, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const userId = targetUserId;
    const supabase = getSupabaseAdminClient();
    reservationClient = supabase;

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

    // The secure database boundary must exist before we persist compliance
    // documents or create an external Didit session. A NULL actor deliberately
    // returns actor_required before any database mutation.
    const { data: initiationProbe, error: initiationProbeError } = await supabase.rpc('initiate_didit_kyc_secure', {
      p_user_id: userId,
      p_session_id: '__availability_probe__',
      p_actor_id: null,
    });
    if (initiationProbeError || initiationProbe?.error !== 'actor_required' || initiationProbe.success !== false) {
      console.error('[KYC INITIATE] Secure session registration RPC is unavailable.', {
        code: initiationProbeError?.code || null,
      });
      return NextResponse.json(
        {
          error: 'KYC session registration is temporarily unavailable. Please try again later.',
          code: 'SECURE_KYC_INITIATION_RPC_UNAVAILABLE',
        },
        { status: 503 },
      );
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

    // Persist the user's self-attestation as a minimal immutable audit record.
    // A full administrator may initiate a session only when the target user has
    // already made the same declarations in their own authenticated session.
    const declarationVersion = 'wayones-kyc-2026-12-20.v1';
    if (isSelfInitiated) {
      const { error: declarationError } = await supabase
        .from('kyc_regulatory_declarations')
        .insert({
          user_id: userId,
          declaration_version: declarationVersion,
          non_us_resident: true,
          not_politically_exposed_person: true,
        });
      if (declarationError) {
        console.error('[KYC INITIATE] Regulatory declaration persistence failed:', {
          code: declarationError.code || null,
        });
        return NextResponse.json(
          { error: 'Your regulatory declarations could not be recorded. No verification session was started.', code: 'KYC_DECLARATION_PERSIST_FAILED' },
          { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }
    } else {
      const { data: declaration, error: declarationLookupError } = await supabase
        .from('kyc_regulatory_declarations')
        .select('id')
        .eq('user_id', userId)
        .eq('declaration_version', declarationVersion)
        .eq('non_us_resident', true)
        .eq('not_politically_exposed_person', true)
        .order('declared_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (declarationLookupError) {
        return NextResponse.json(
          { error: 'The target user declarations could not be verified.', code: 'KYC_DECLARATION_LOOKUP_FAILED' },
          { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }
      if (!declaration) {
        return NextResponse.json(
          { error: 'The target user must submit both regulatory declarations before an administrator can start verification.', code: 'KYC_REGULATORY_DECLARATIONS_REQUIRED' },
          { status: 403, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }
    }

    // The user declaration is retained even while the external verification
    // provider is disabled. The disabled-provider gate still prevents session creation.
    const diditReadiness = getDiditConfigurationReadiness();
    const diditConfig = getDiditServerConfig();
    if (!diditReadiness.ready || !diditConfig ||
        process.env.WAYONES_DISABLE_DIDIT_KYC?.trim().toLowerCase() === 'true') {
      return NextResponse.json(
        {
          error: 'Identity verification is temporarily unavailable. Your declarations were recorded, but no verification session was created.',
          code: diditReadiness.status === 'disabled' || process.env.WAYONES_DISABLE_DIDIT_KYC?.trim().toLowerCase() === 'true'
            ? 'KYC_PROVIDER_DISABLED'
            : 'DIDIT_CONFIGURATION_NOT_READY',
          declarationsRecorded: true,
        },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    const workflowPreflight = await getDiditWorkflowPreflight(diditConfig);
    if (!workflowPreflight.ready) {
      console.error('[KYC INITIATE] Workflow safety preflight blocked session creation.', {
        code: workflowPreflight.code,
      });
      return NextResponse.json(
        {
          error: 'Identity verification is not ready. No provider session was created.',
          code: workflowPreflight.code,
          declarationsRecorded: true,
        },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const { apiKey, workflowId, sessionUrl: targetUrl, callbackUrl } = diditConfig;

    const { data: reservationData, error: reservationError } = await supabase.rpc(
      'reserve_didit_kyc_session_initiation',
      { p_user_id: userId, p_actor_id: user.id },
    );
    const reservationResult = reservationData as Record<string, unknown> | null;
    const reservationId = typeof reservationResult?.reservation_id === 'string'
      ? reservationResult.reservation_id
      : '';
    const leaseToken = typeof reservationResult?.lease_token === 'string'
      ? reservationResult.lease_token
      : '';
    if (
      reservationError ||
      reservationResult?.success !== true ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reservationId) ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(leaseToken)
    ) {
      const reason = typeof reservationResult?.error === 'string'
        ? reservationResult.error
        : 'kyc_initiation_reservation_failed';
      const rpcMissing = reservationError?.code === 'PGRST202' || reservationError?.code === '42883';
      const status = rpcMissing ? 503
        : ['user_banned', 'account_restricted', 'max_attempts_exceeded'].includes(reason) ? 403
          : ['already_verified', 'already_in_review', 'initiation_in_progress'].includes(reason) ? 409
            : 503;
      console.error('[KYC INITIATE] Session reservation was not granted.', {
        code: reservationError?.code || reason,
      });
      return NextResponse.json(
        {
          error: 'A verification session could not be reserved. No provider session was created.',
          code: rpcMissing ? 'KYC_SESSION_RESERVATION_RPC_UNAVAILABLE' : reason,
        },
        { status, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }
    initiationReservation = { reservationId, leaseToken };

    // Create a hosted Didit session. Government ID images and OCR payloads remain in Didit.
    // WAYONES never accepts or stores raw identity documents in this initiation request.
    // Request a hosted session from the pre-validated Didit V3 endpoint.
    let res: Response;
    try {
      res = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workflow_id: workflowId,
          vendor_data: userId,
          callback: callbackUrl,
          callback_method: 'initiator',
        }),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (fetchErr: unknown) {
      await releaseInitiationReservation('PROVIDER_REQUEST_FAILED');
      console.error('[KYC INITIATE] Verification provider request failed:', fetchErr instanceof Error ? fetchErr.name : 'unknown error');
      return NextResponse.json({ error: 'Verification service is temporarily unavailable. Please try again later.' }, { status: 502, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    if (!res.ok) {
      // Do not return the provider response body to the browser; it may contain
      // internal diagnostics or user/provider metadata.
      await releaseInitiationReservation('PROVIDER_REQUEST_FAILED');
      console.error('[KYC INITIATE] Verification provider rejected session request:', res.status);
      return NextResponse.json({ error: 'Failed to create verification session. Please try again later.' }, { status: 502, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    let session: Record<string, unknown>;
    try {
      session = await readDiditSessionResponse(res);
    } catch {
      await releaseInitiationReservation('PROVIDER_RESPONSE_INVALID');
      return NextResponse.json({ error: 'Didit returned an invalid session response.' }, { status: 502, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }
    const sessionId = session.session_id;
    const sessionUrl = typeof session.url === 'string' ? session.url : '';
    let parsedSessionUrl: URL;
    try {
      parsedSessionUrl = new URL(sessionUrl);
    } catch {
      await releaseInitiationReservation('PROVIDER_SESSION_UNTRUSTED');
      return NextResponse.json({ error: 'Verification service returned an invalid session URL' }, { status: 502, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }
    const sessionHost = parsedSessionUrl.hostname.toLowerCase();
    const trustedDiditHost = sessionHost === 'verify.didit.me';
    if (
      typeof sessionId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId) ||
      typeof session.workflow_id !== 'string' ||
      session.workflow_id !== workflowId ||
      parsedSessionUrl.protocol !== 'https:' ||
      !trustedDiditHost ||
      parsedSessionUrl.username ||
      parsedSessionUrl.password ||
      parsedSessionUrl.port !== ''
    ) {
      await releaseInitiationReservation('PROVIDER_SESSION_UNTRUSTED');
      console.error('[KYC INITIATE] Verification provider returned an invalid or untrusted session URL.');
      return NextResponse.json({ error: 'Verification service returned an invalid session' }, { status: 502, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    // Finalization atomically consumes the short-lived reservation and calls the
    // existing secure KYC registration RPC. A provider session is never created
    // without a reservation, and a reservation is never left open on known failure.
    const { data: initiationResult, error: initiationError } = await supabase.rpc(
      'finalize_didit_kyc_session_initiation',
      {
        p_reservation_id: initiationReservation!.reservationId,
        p_lease_token: initiationReservation!.leaseToken,
        p_user_id: userId,
        p_actor_id: user.id,
        p_session_id: sessionId,
      },
    );
    if (initiationError) {
      const rpcMissing = initiationError.code === 'PGRST202' || initiationError.code === '42883';
      const actorDenied = initiationError.code === '42501';
      await releaseInitiationReservation('PROVIDER_SESSION_REGISTRATION_FAILED');
      console.error('[KYC INITIATE] Secure session registration failed:', { code: initiationError.code || null });
      return NextResponse.json(
        {
          error: rpcMissing
            ? 'KYC session registration is temporarily unavailable until the database migration is installed.'
            : actorDenied
              ? 'You are not authorized to initiate KYC for this account.'
              : 'Could not save verification session. Please retry or contact support.',
          code: rpcMissing ? 'SECURE_KYC_INITIATION_RPC_NOT_INSTALLED' : actorDenied ? 'KYC_ACTOR_NOT_AUTHORIZED' : 'KYC_SESSION_REGISTRATION_FAILED',
        },
        { status: rpcMissing ? 503 : actorDenied ? 403 : 503 },
      );
    }
    if (!initiationResult || initiationResult.success !== true) {
      await releaseInitiationReservation('PROVIDER_SESSION_REGISTRATION_FAILED');
      const reason = String(initiationResult?.error || 'session_registration_failed');
      const status = reason === 'max_attempts_exceeded' || reason === 'user_banned' || reason === 'account_restricted' ? 403 : reason === 'already_in_review' || reason === 'already_verified' || reason === 'session_already_registered' ? 409 : 400;
      return NextResponse.json({ error: reason, message: initiationResult?.message || 'Could not register verification session.' }, { status });
    }

    initiationReservation = null;
    return NextResponse.json({
      success: true,
      url: sessionUrl,
      session_id: sessionId,
      didit_session_id: sessionId,
      status: 'in_review',
    }, { headers: { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' } });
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
