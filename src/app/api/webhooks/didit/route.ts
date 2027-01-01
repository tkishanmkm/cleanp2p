import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { isStrongInternalSecret } from '@/lib/security/worker-auth';
import { assessDiditApproval } from '@/lib/didit-decision';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import {
  computeKycDocumentFingerprint,
  getKycDocumentFingerprintSecret,
  normalizeKycDocumentNumber,
} from '@/lib/security/kyc-fingerprint';

export const dynamic = 'force-dynamic';

const MAX_DIDIT_WEBHOOK_BYTES = 2 * 1024 * 1024;

const MAX_DIDIT_JSON_DEPTH = 64;
const MAX_DIDIT_JSON_NODES = 50_000;

/**
 * Validate untrusted provider JSON without recursion before canonical HMAC
 * serialization. The request byte limit alone does not prevent deeply nested
 * or extremely wide input from exhausting the JS call stack / CPU.
 */
function isWithinDiditWebhookJsonComplexity(value: unknown): boolean {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  let visitedNodes = 0;

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) continue;

    visitedNodes += 1;
    if (visitedNodes > MAX_DIDIT_JSON_NODES || current.depth > MAX_DIDIT_JSON_DEPTH) {
      return false;
    }

    if (current.value === null || typeof current.value !== 'object') continue;

    const children = Array.isArray(current.value)
      ? current.value
      : Object.values(current.value as Record<string, unknown>);

    for (const child of children) {
      pending.push({ value: child, depth: current.depth + 1 });
      if (visitedNodes + pending.length > MAX_DIDIT_JSON_NODES) return false;
    }
  }

  return true;
}

class InvalidDiditWebhookEncodingError extends Error {
  constructor() {
    super('Invalid UTF-8 Didit webhook body');
    this.name = 'InvalidDiditWebhookEncodingError';
  }
}

async function readRequestBodyBounded(req: NextRequest): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return '';

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_DIDIT_WEBHOOK_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }

  const rawBytes = Buffer.concat(chunks, totalBytes);
  try {
    // Reject malformed UTF-8 rather than replacement-decoding it. The raw
    // signature must be computed over the exact bytes the provider sent.
    return new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
  } catch {
    throw new InvalidDiditWebhookEncodingError();
  }
}

function getSupabaseClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error('Didit webhook Supabase configuration is missing');
  }
  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

function shortenFloats(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shortenFloats);
  if (v && typeof v === 'object' && v !== null) {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shortenFloats(x)])
    );
  }
  // JSON.parse already normalizes values such as 1.0 to the integer 1;
  // make whole-number handling explicit for the canonical V2 signing payload.
  if (typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v)) return Math.trunc(v);
  return v;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object' && v !== null) {
    const record = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record).sort().map((key) => [key, sortKeys(Object.getOwnPropertyDescriptor(record, key)?.value)]),
    );
  }
  return v;
}

// Parse provider DOB values as calendar dates, not local-time Date strings.
// Reject impossible dates and future dates so malformed identity data can never
// silently bypass the platform's 18+ KYC rule.
function getAgeFromDateOnly(value: unknown, now = new Date()): number | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const birthUtc = new Date(Date.UTC(year, month - 1, day));
  if (
    !Number.isFinite(birthUtc.getTime()) ||
    birthUtc.getUTCFullYear() !== year ||
    birthUtc.getUTCMonth() + 1 !== month ||
    birthUtc.getUTCDate() !== day
  ) return null;

  const todayYear = now.getUTCFullYear();
  const todayMonth = now.getUTCMonth() + 1;
  const todayDay = now.getUTCDate();
  if (birthUtc.getTime() > Date.UTC(todayYear, todayMonth - 1, todayDay)) return null;

  let age = todayYear - year;
  if (todayMonth < month || (todayMonth === month && todayDay < day)) age--;
  return age >= 0 ? age : null;
}

function safeProviderText(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export async function POST(req: NextRequest) {
  const rateLimited = await enforceApiRateLimit(req, {
    scope: 'webhook:didit',
    maxRequests: 120,
    windowSeconds: 60,
  });
  if (rateLimited) return rateLimited;

  let eventSupabase: any = null;
  let eventClaim: { sessionId: string; eventKey: string; payloadDigest: string; leaseToken: string } | null = null;

  const finishEventClaim = async (success: boolean): Promise<boolean> => {
    if (!eventClaim || !eventSupabase) return true;
    try {
      const { data, error } = await eventSupabase.rpc('finish_didit_webhook_event', {
        p_session_id: eventClaim.sessionId,
        p_event_key: eventClaim.eventKey,
        p_payload_digest: eventClaim.payloadDigest,
        p_lease_token: eventClaim.leaseToken,
        p_success: success,
      });
      if (error || data !== true) {
        console.error('[DIDIT WEBHOOK] Could not finalize durable event claim', { code: error?.code || null, success });
        return false;
      }
      eventClaim = null;
      return true;
    } catch (error) {
      console.error('[DIDIT WEBHOOK] Durable event finalization threw an exception', { error: error instanceof Error ? error.name : 'UnknownError' });
      return false;
    }
  };

  try {
    let raw: string | null;
    try {
      raw = await readRequestBodyBounded(req);
    } catch (bodyError) {
      if (bodyError instanceof InvalidDiditWebhookEncodingError) {
        return new NextResponse('Invalid UTF-8 webhook body', { status: 400 });
      }
      throw bodyError;
    }
    if (raw === null) {
      return new NextResponse('Webhook payload too large', { status: 413 });
    }
    const sigV2 = (req.headers.get('x-signature-v2') || '').trim();
    const sigV2Previous = (req.headers.get('x-signature-v2-previous') || '').trim();
    const sigV1 = (req.headers.get('x-signature') || '').trim();
    const sigV1Previous = (req.headers.get('x-signature-previous') || '').trim();
    const tsHeader = req.headers.get('x-timestamp');
    // Didit webhook timestamps are Unix seconds expressed as a 10-digit integer.
    // Reject fractions, malformed values, and stale events to prevent replay-window ambiguity.
    if (!tsHeader || !/^\d{10}$/.test(tsHeader.trim())) {
      return new NextResponse('Missing or invalid timestamp', { status: 401 });
    }
    const ts = Number(tsHeader.trim());
    if (!Number.isSafeInteger(ts) || ts <= 0 || Math.abs(Date.now() / 1000 - ts) > 300) {
      return new NextResponse('Stale timestamp', { status: 401 });
    }

    const webhookSecret = process.env.DIDIT_WEBHOOK_SECRET?.trim() || '';
    const previousWebhookSecret = process.env.DIDIT_WEBHOOK_PREVIOUS_SECRET?.trim() || '';
    if (!isStrongInternalSecret(webhookSecret)) {
      console.error('[DIDIT WEBHOOK] DIDIT_WEBHOOK_SECRET is missing or weaker than 32 bytes');
      return new NextResponse('Webhook secret not configured', { status: 500 });
    }
    if (previousWebhookSecret &&
        (!isStrongInternalSecret(previousWebhookSecret) || previousWebhookSecret === webhookSecret)) {
      console.error('[DIDIT WEBHOOK] Previous signing secret is invalid or duplicates the current secret');
      return new NextResponse('Previous webhook secret configuration is invalid', { status: 500 });
    }

    // 2. Signature verification
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return new NextResponse('Invalid JSON payload', { status: 400 });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return new NextResponse('Invalid JSON payload', { status: 400 });
    }
    if (!isWithinDiditWebhookJsonComplexity(parsed)) {
      return new NextResponse('Webhook JSON complexity limit exceeded', { status: 400 });
    }

    // The timestamp inside the signed body must match X-Timestamp; otherwise an attacker
    // could refresh the unsigned header and replay an old, validly signed payload.
    const bodyTimestamp = parsed && typeof parsed === 'object' ? parsed.timestamp : undefined;
    if (bodyTimestamp === undefined || String(bodyTimestamp) !== tsHeader.trim()) {
      return new NextResponse('Timestamp/header mismatch', { status: 401 });
    }

    // Didit exposes two different HMAC formats: V2 signs canonicalized JSON,
    // while the original X-Signature signs the exact raw request bytes. Validate
    // each header only against its own algorithm; never mix the formats.
    const canonicalV2 = JSON.stringify(sortKeys(shortenFloats(parsed)));
    const expectedV2 = crypto
      .createHmac('sha256', webhookSecret)
      .update(canonicalV2, 'utf8')
      .digest();
    const expectedV1 = crypto
      .createHmac('sha256', webhookSecret)
      .update(raw, 'utf8')
      .digest();
    const expectedV2Previous = previousWebhookSecret
      ? crypto.createHmac('sha256', previousWebhookSecret).update(canonicalV2, 'utf8').digest()
      : null;
    const expectedV1Previous = previousWebhookSecret
      ? crypto.createHmac('sha256', previousWebhookSecret).update(raw, 'utf8').digest()
      : null;

    const matchesHmacHex = (provided: string, expected: Buffer): boolean => {
      if (!/^[a-f0-9]{64}$/i.test(provided)) return false;
      const supplied = Buffer.from(provided, 'hex');
      return supplied.length === expected.length && crypto.timingSafeEqual(expected, supplied);
    };

    // Each previous header is checked only against the separately configured
    // replaced key. Never try a current signature header with the previous key.
    const validV2 = matchesHmacHex(sigV2, expectedV2) ||
      Boolean(expectedV2Previous && matchesHmacHex(sigV2Previous, expectedV2Previous));
    const validV1 = matchesHmacHex(sigV1, expectedV1) ||
      Boolean(expectedV1Previous && matchesHmacHex(sigV1Previous, expectedV1Previous));
    if (!validV2 && !validV1) {
      console.warn('[DIDIT WEBHOOK] Signature mismatch for payload');
      return new NextResponse('Invalid signature', { status: 401 });
    }

    const expectedApplicationId = process.env.DIDIT_APPLICATION_ID?.trim() || '';
    const expectedWorkflowId = process.env.DIDIT_WORKFLOW_ID?.trim() || '';
    const expectedEnvironment = (process.env.DIDIT_ENVIRONMENT?.trim().toLowerCase() || 'live');
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuidPattern.test(expectedApplicationId) || !uuidPattern.test(expectedWorkflowId) || !['live', 'sandbox'].includes(expectedEnvironment)) {
      console.error('[DIDIT WEBHOOK] Application/workflow/environment configuration is incomplete or invalid.');
      return new NextResponse('Didit webhook configuration is incomplete', { status: 503 });
    }
    if (parsed.application_id !== expectedApplicationId || parsed.workflow_id !== expectedWorkflowId) {
      console.warn('[DIDIT WEBHOOK] Signed event belongs to a different Didit application or workflow.');
      return new NextResponse('Didit application/workflow mismatch', { status: 401 });
    }
    if (parsed.environment !== expectedEnvironment || (expectedEnvironment === 'live' && parsed.sandbox_scenario != null)) {
      console.warn('[DIDIT WEBHOOK] Signed event environment does not match configured environment.');
      return new NextResponse('Didit environment mismatch', { status: 401 });
    }

    // Acknowledge validly signed Didit Console test deliveries only after timestamp,
    // HMAC signature, application, workflow, and environment checks pass. This path
    // intentionally works while real KYC processing is disabled and exits before
    // session ownership lookup, event claim, or KYC state mutation.
    if (req.headers.get('x-didit-test-webhook') === 'true') {
      return NextResponse.json(
        { received: true, test_webhook: true },
        { status: 200, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Real provider events stay disabled until WAYONES explicitly releases KYC.
    if (process.env.WAYONES_DISABLE_DIDIT_KYC?.trim().toLowerCase() === 'true') {
      return NextResponse.json(
        { error: 'KYC_PROVIDER_DISABLED', message: 'Didit webhook processing is disabled for WAYONES.' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Didit currently returns all feature data when response_attributes is null.
    // Keep real decisions blocked until the owner has published the minimum
    // Returned Data allow-list and verified it using a signed sandbox decision.
    // The signed test-webhook acknowledgment above remains available because it
    // exits before any event/session lookup or KYC mutation.
    if (process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED?.trim().toLowerCase() !== 'true') {
      console.error('[DIDIT WEBHOOK] Provider response minimization has not been confirmed.');
      return NextResponse.json(
        { error: 'KYC_RESPONSE_MINIMIZATION_UNCONFIRMED', message: 'Didit response minimization must be verified before processing identity decisions.' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    // Treat the registered session as the authority; payload user IDs must match it.
    const payloadUserId = parsed.vendor_data;
    const sessionValue = parsed.session_id || parsed.id || parsed.vendor_session_id;
    const sessionId = typeof sessionValue === 'string' ? sessionValue.trim() : '';
    if (!sessionId || sessionId.length > 512) {
      return new NextResponse('Missing or invalid session ID', { status: 400 });
    }

    const supabase = getSupabaseClient();
    eventSupabase = supabase;

    const [profileByDidit, profileByVendor, kycBySession] = await Promise.all([
      supabase.from('profiles').select('id, kyc_status, is_verified, id_verified').eq('didit_session_id', sessionId).limit(2),
      supabase.from('profiles').select('id, kyc_status, is_verified, id_verified').eq('kyc_vendor_session_id', sessionId).limit(2),
      supabase.from('kyc_verifications').select('user_id').eq('session_id', sessionId).limit(2),
    ]);

    if (profileByDidit.error || profileByVendor.error || kycBySession.error) {
      console.error('[DIDIT WEBHOOK] Unable to verify registered session ownership');
      return new NextResponse('Unable to verify session ownership', { status: 503 });
    }

    const registeredOwners = new Set<string>();
    const activeProfiles: Array<{ id: string; kyc_status?: string | null; is_verified?: boolean | null; id_verified?: boolean | null }> = [];
    for (const row of profileByDidit.data || []) {
      registeredOwners.add(row.id);
      activeProfiles.push(row);
    }
    for (const row of profileByVendor.data || []) {
      registeredOwners.add(row.id);
      activeProfiles.push(row);
    }
    for (const row of kycBySession.data || []) registeredOwners.add(row.user_id);

    if (registeredOwners.size !== 1) {
      console.warn('[DIDIT WEBHOOK] Session is not registered to exactly one user');
      return new NextResponse('Unknown or ambiguous session', { status: 401 });
    }

    const userId = [...registeredOwners][0];
    if (!Array.isArray(kycBySession.data) || kycBySession.data.length !== 1 || kycBySession.data[0]?.user_id !== userId) {
      console.warn('[DIDIT WEBHOOK] Session must map to exactly one verification record');
      return new NextResponse('Unknown or ambiguous verification record', { status: 409 });
    }

    // Historical verification rows remain for compliance/audit, but only the
    // profile's current session pointer may change live KYC state. A delayed
    // webhook from a session retired by Support must be acknowledged as stale.
    const activeSessionOwners = new Set<string>();
    for (const row of profileByDidit.data || []) activeSessionOwners.add(row.id);
    for (const row of profileByVendor.data || []) activeSessionOwners.add(row.id);
    if (activeSessionOwners.size === 0) {
      return new NextResponse(JSON.stringify({ received: true, stale_session: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    if (activeSessionOwners.size !== 1 || !activeSessionOwners.has(userId)) {
      console.warn('[DIDIT WEBHOOK] Current session binding is ambiguous');
      return new NextResponse('Ambiguous active session binding', { status: 409 });
    }

    if (typeof payloadUserId !== 'string' || payloadUserId !== userId) {
      console.warn('[DIDIT WEBHOOK] Payload user does not match registered session owner');
      return new NextResponse('Session/user mismatch', { status: 401 });
    }

    // 4. Idempotency Check on event_id
    const eventIdValue = parsed.event_id;
    const eventId = typeof eventIdValue === 'string' ? eventIdValue.trim() : '';
    if (eventIdValue !== undefined && (!eventId || eventId.length > 256)) {
      return new NextResponse('Invalid event ID', { status: 400 });
    }

    // Claim this verified provider event in the database before changing KYC state.
    // If the event ID is absent, a SHA-256 digest of the exact signed request body
    // becomes the idempotency key. Conflicting payloads under the same event ID fail closed.
    // Didit refreshes delivery timestamps on retry in some webhook flows. Exclude
    // the signed delivery timestamp from the idempotency digest while retaining it
    // in the HMAC input above. This keeps a resend of the same event idempotent.
    const stablePayload = { ...parsed };
    delete stablePayload.timestamp;
    // Didit documents created_at/timestamp as delivery timestamps. Resends
    // retain event_id but may refresh these fields, so exclude both from the
    // stable event digest while still verifying both within the signed payload.
    delete stablePayload.created_at;
    const stablePayloadJson = JSON.stringify(sortKeys(shortenFloats(stablePayload)));
    const payloadDigest = crypto.createHash('sha256').update(stablePayloadJson, 'utf8').digest('hex');
    const eventKey = eventId || `sha256:${payloadDigest}`;
    const { data: claimResult, error: claimError } = await supabase.rpc('claim_didit_webhook_event', {
      p_session_id: sessionId,
      p_event_key: eventKey,
      p_payload_digest: payloadDigest,
    });

    if (claimError || !claimResult || typeof claimResult !== 'object') {
      console.error('[DIDIT WEBHOOK] Durable event claim failed', { code: claimError?.code || null });
      return new NextResponse('Unable to claim webhook event', { status: 503 });
    }
    if (claimResult.status === 'duplicate') {
      return new NextResponse(JSON.stringify({ received: true, deduplicated: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (claimResult.status === 'conflict') {
      return new NextResponse('Event ID was reused with a different payload', { status: 409 });
    }
    if (claimResult.status === 'busy') {
      return new NextResponse('Webhook event is already being processed', { status: 503 });
    }
    if (claimResult.status !== 'claimed' || typeof claimResult.lease_token !== 'string') {
      console.error('[DIDIT WEBHOOK] Durable event claim returned an invalid response');
      return new NextResponse('Unable to claim webhook event', { status: 503 });
    }
    eventClaim = {
      sessionId,
      eventKey,
      payloadDigest,
      leaseToken: claimResult.lease_token,
    };

    const applyEventState = async (
      targetUserId: string,
      profilePatch: Record<string, unknown>,
      verificationStatus: string,
      decision: unknown,
      vendorData: Record<string, unknown>
    ): Promise<void> => {
      if (!eventClaim) throw new Error('KYC webhook event lease is unavailable');
      const { data, error } = await supabase.rpc('apply_didit_webhook_state', {
        p_user_id: targetUserId,
        p_session_id: eventClaim.sessionId,
        p_event_key: eventClaim.eventKey,
        p_payload_digest: eventClaim.payloadDigest,
        p_lease_token: eventClaim.leaseToken,
        p_profile_patch: profilePatch,
        p_verification_status: verificationStatus,
        p_decision: decision,
        p_vendor_data: vendorData,
      });
      if (error || !data || data.success !== true || data.processed !== true) {
        console.error('[DIDIT WEBHOOK] Atomic KYC state application failed', { code: error?.code || null });
        throw new Error('Unable to atomically persist KYC decision');
      }
      // The database function updates the profile, verification row, and event
      // ledger in one transaction. The event lease is therefore already finalized.
      eventClaim = null;
    };

    // Store only bounded event metadata and optional atomic HMAC fingerprint hash (stripped inside RPC).
    // Raw provider document payloads and images must not be copied onto profile/vendor columns.
    const buildVendorData = (documentFingerprint?: string | null) => ({
      event_key: eventKey,
      ...(eventId ? { last_event_id: eventId } : {}),
      ...(documentFingerprint ? { document_fingerprint_hash: documentFingerprint } : {}),
    });

    const isAlreadyApproved = activeProfiles.some(
      (p) =>
        p.id === userId &&
        ['approved', 'verified'].includes(String(p.kyc_status || '').trim().toLowerCase()) &&
        p.is_verified === true &&
        p.id_verified === true,
    );

    const webhookType = typeof parsed.webhook_type === 'string' ? parsed.webhook_type.trim() : '';
    const eventName = String(parsed.event || webhookType || '').slice(0, 100);

    // The configured V3 destination subscribes to both event families.
    // data.updated means the data changed while the status may not have;
    // this application does not store per-feature data from that event, so
    // acknowledge it without re-running the status transition or clearing the
    // previously stored decision.
    if (webhookType === 'data.updated') {
      if (!(await finishEventClaim(true))) {
        return new NextResponse('Unable to finalize data update event', { status: 503 });
      }
      return new NextResponse(JSON.stringify({ received: true, ignored: 'data.updated', status_changed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (webhookType !== 'status.updated') {
      if (!(await finishEventClaim(true))) {
        return new NextResponse('Unable to finalize unsupported event', { status: 503 });
      }
      return new NextResponse(JSON.stringify({ received: true, ignored: 'unsupported_webhook_type' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Didit status values are exact, case-sensitive strings. Never infer
    // approval/rejection from substrings in another field or accept aliases
    // that the provider does not document.
    const rawStatus = typeof parsed.status === 'string' ? parsed.status : '';
    const DIDIT_STATUS_MAP = new Map<string, string>([
      ['Approved', 'approved'],
      ['Declined', 'declined'],
      ['In Review', 'in_review'],
      ['Resubmitted', 'resubmitted'],
      ['Kyc Expired', 'kyc_expired'],
      ['Abandoned', 'abandoned'],
      ['Expired', 'expired'],
      ['In Progress', 'in_progress'],
      ['Not Started', 'not_started'],
      ['Awaiting User', 'awaiting_user'],
    ]);
    const overallStatus = DIDIT_STATUS_MAP.get(rawStatus) || 'unknown';
    if (overallStatus === 'unknown') {
      // Unknown provider values are acknowledged after durable event claim so
      // Didit does not retry forever. Never infer an approval/rejection state.
      console.warn('[DIDIT WEBHOOK] Unmapped provider status; event acknowledged without changing KYC state', {
        sessionId,
        status: safeProviderText(rawStatus, 80),
      });
      if (!(await finishEventClaim(true))) {
        return new NextResponse('Unable to finalize unmapped status event', { status: 503 });
      }
      return new NextResponse(JSON.stringify({ received: true, ignored: 'unmapped_status' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const decisionWarnings = Array.isArray(parsed.decision?.warnings)
      ? parsed.decision.warnings.slice(0, 50).map((warning: any) => ({
          feature: safeProviderText(warning?.feature, 64),
          risk: safeProviderText(warning?.risk, 48),
          log_type: safeProviderText(warning?.log_type, 32),
          node_id: safeProviderText(warning?.node_id, 128),
        })).filter((warning: any) => warning.feature || warning.risk || warning.log_type || warning.node_id)
      : [];
    const safeDecisionSummary: Record<string, unknown> = {
      event: eventName,
      status: overallStatus,
      event_id: eventId || null,
      ...(decisionWarnings.length > 0 ? { warnings: decisionWarnings } : {}),
    };

    const rawResubmitNodes = Array.isArray(parsed.nodes_to_resubmit)
      ? parsed.nodes_to_resubmit
      : Array.isArray(parsed.decision?.nodes_to_resubmit)
        ? parsed.decision.nodes_to_resubmit
        : [];
    const safeResubmitNodes = rawResubmitNodes.slice(0, 40).map((node: any) => ({
      node_id: safeProviderText(node?.node_id || node?.id, 128),
      feature: safeProviderText(node?.feature, 64),
    })).filter((node: any) => node.node_id || node.feature);
    if (safeResubmitNodes.length > 0) {
      safeDecisionSummary.nodes_to_resubmit = safeResubmitNodes;
    }

    if (isAlreadyApproved && overallStatus !== 'approved' && overallStatus !== 'kyc_expired') {
      if (!(await finishEventClaim(true))) {
        return new NextResponse('Unable to finalize stale out-of-order event', { status: 503 });
      }
      return new NextResponse(JSON.stringify({ received: true, ignored: 'stale_out_of_order_event', status_changed: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 5. Process Decisions
    if (overallStatus === 'approved') {
      const decision = parsed.decision || {};
      const assessment = assessDiditApproval(parsed, {
        applicationId: expectedApplicationId,
        workflowId: expectedWorkflowId,
        userId,
        sessionId,
        environment: expectedEnvironment as 'live' | 'sandbox',
      });
      if (!assessment.eligible) {
        console.warn("[DIDIT WEBHOOK] Top-level Approved result failed feature-level validation; keeping account in review.", {
          reason: assessment.reason,
          missingFeatures: assessment.missingFeatures,
        });
        await applyEventState(
          userId,
          {
            kyc_status: 'in_review',
            is_verified: false,
            id_verified: false,
            updated_at: new Date().toISOString(),
          },
          'PENDING_REVIEW',
          {
            ...safeDecisionSummary,
            automatic_approval_blocked: assessment.reason,
            missing_features: assessment.missingFeatures,
          },
          buildVendorData(),
        );
        return new NextResponse(JSON.stringify({
          received: true,
          status: 'in_review',
          review_required: true,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        });
      }

      const idVerifications = decision.id_verifications as Array<Record<string, unknown>>;
      // Extract only bounded, typed identity fields from the signed provider payload.
      const primaryCandidate = idVerifications[0] || parsed.extracted_data?.id || parsed.extracted_data || {};
      const primaryId = primaryCandidate && typeof primaryCandidate === 'object' && !Array.isArray(primaryCandidate)
        ? primaryCandidate as Record<string, unknown>
        : {};
      const firstName = safeProviderText(primaryId.first_name || primaryId.firstName, 120);
      const lastName = safeProviderText(primaryId.last_name || primaryId.lastName, 120);
      const extractedFullName = safeProviderText(primaryId.full_name || primaryId.fullName, 256) ||
        `${firstName} ${lastName}`.trim().slice(0, 256);
      const rawDob = safeProviderText(primaryId.date_of_birth || primaryId.dob || primaryId.birth_date, 32);
      const dobMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rawDob);
      const parsedDob = dobMatch ? new Date(Date.UTC(Number(dobMatch[1]), Number(dobMatch[2]) - 1, Number(dobMatch[3]))) : null;
      const validDob = Boolean(
        dobMatch && parsedDob &&
        parsedDob.getUTCFullYear() === Number(dobMatch[1]) &&
        parsedDob.getUTCMonth() === Number(dobMatch[2]) - 1 &&
        parsedDob.getUTCDate() === Number(dobMatch[3])
      );
      if (!validDob) {
        console.error('[DIDIT WEBHOOK] Approval payload did not contain a valid ISO date of birth; refusing automatic approval.');
        await finishEventClaim(false);
        return new NextResponse('A valid date of birth is required for KYC approval', { status: 503 });
      }
      const extractedDob: string = rawDob;
      const rawDocumentNumber = safeProviderText(primaryId.document_number || primaryId.id_number || primaryId.documentNumber, 128);
      const normalizedDocNumber = normalizeKycDocumentNumber(rawDocumentNumber);
      let documentFingerprint: string | null = null;
      if (normalizedDocNumber) {
        const fingerprintSecret = getKycDocumentFingerprintSecret();
        if (!fingerprintSecret) {
          console.error('[DIDIT WEBHOOK] KYC_DOCUMENT_FINGERPRINT_SECRET is missing or weaker than 32 bytes; refusing raw document storage.');
          await finishEventClaim(false);
          return new NextResponse('KYC fingerprint configuration is incomplete', { status: 503 });
        }
        documentFingerprint = computeKycDocumentFingerprint(normalizedDocNumber, fingerprintSecret);
        if (!documentFingerprint) {
          await finishEventClaim(false);
          return new NextResponse('Unable to derive KYC document fingerprint', { status: 503 });
        }
      }
      const countryCandidate = safeProviderText(primaryId.issuing_country || primaryId.nationality || primaryId.country, 8).toUpperCase();
      const extractedCountry = /^[A-Z]{2}$/.test(countryCandidate) ? countryCandidate : null;

      // Child safety age calculation uses UTC calendar dates. A missing or invalid
      // date was rejected above; never allow an unparseable date to bypass the rule.
      const age = getAgeFromDateOnly(extractedDob);
      if (age === null) {
        console.error('[DIDIT WEBHOOK] Date of birth could not be safely evaluated; refusing automatic approval.');
        await finishEventClaim(false);
        return new NextResponse('A valid date of birth is required for KYC approval', { status: 503 });
      }
      if (age < 18) {
        console.error('[DIDIT WEBHOOK] Under-18 KYC decision detected; personal identity details omitted from logs.');

        await applyEventState(
          userId,
          {
            is_banned: true,
            status: 'banned',
            is_suspended: true,
            kyc_status: 'banned',
            suspension_reason: 'No minor allowed for minor safety',
            updated_at: new Date().toISOString(),
          },
          'DECLINED',
          safeDecisionSummary,
          buildVendorData()
        );

        if (!(await finishEventClaim(true))) {
          return new NextResponse('Unable to finalize webhook event', { status: 503 });
        }
        return new NextResponse(JSON.stringify({
          status: 'banned',
          message: 'No minor allowed for minor safety',
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      // Duplicate Prevention Rule: compare private HMAC-SHA256 document fingerprints in
      // kyc_identity_fingerprints and typed legal-name/DOB filters rather than raw doc numbers
      // or raw PostgREST .or() expressions. Return only record IDs; omit PII from logs.
      if (documentFingerprint || (extractedFullName && extractedDob)) {
        const duplicateLookups: Array<PromiseLike<{ data: Array<{ id?: string; user_id?: string }> | null; error: any }>> = [];
        if (documentFingerprint) {
          duplicateLookups.push(
            supabase.from('kyc_identity_fingerprints').select('user_id')
              .neq('user_id', userId)
              .eq('id_document_number_hash', documentFingerprint)
              .limit(1)
          );
        }
        if (extractedFullName && extractedDob) {
          duplicateLookups.push(
            supabase.from('profiles').select('id')
              .neq('id', userId)
              .eq('full_name', extractedFullName)
              .eq('date_of_birth', extractedDob)
              .limit(1)
          );
        }

        if (duplicateLookups.length > 0) {
          const duplicateResults = await Promise.all(duplicateLookups);
          const duplicateLookupError = duplicateResults.find((result) => result.error)?.error;
          const existingMatchCount = duplicateResults.reduce((count, result) => count + (result.data?.length || 0), 0);

          if (duplicateLookupError) {
            console.error('[DIDIT WEBHOOK] Duplicate identity lookup failed; refusing automatic approval', { code: duplicateLookupError.code || null });
            await finishEventClaim(false);
            return new NextResponse('Unable to complete identity uniqueness check', { status: 503 });
          }

          if (existingMatchCount > 0) {
            console.error(`[DIDIT WEBHOOK] Duplicate identity detected for user ${userId}; match count: ${existingMatchCount}. Sensitive identity details omitted from logs.`);

            await applyEventState(
              userId,
              {
                is_banned: true,
                status: 'banned',
                is_suspended: true,
                kyc_status: 'banned',
                suspension_reason: 'Multi-account violation: Attempting KYC with an identity already associated with another account.',
                updated_at: new Date().toISOString(),
              },
              'DECLINED',
              safeDecisionSummary,
              buildVendorData()
            );

            if (!(await finishEventClaim(true))) {
              return new NextResponse('Unable to finalize webhook event', { status: 503 });
            }
            return new NextResponse(JSON.stringify({
              status: 'banned',
              message: 'Duplicate identity detected across multiple accounts. Account permanently banned.',
            }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
        }
      }

      // Data-minimized profile update: retain only KYC status, verified legal name (for P2P payer matching),
      // UTC DOB (for 18+ safety), and locked ISO country. Never persist raw document numbers or street addresses.
      const updatePayload: Record<string, any> = {
        kyc_status: 'approved',
        // Verified users must remain eligible to withdraw: is_kyc_locked=true
        // blocks withdrawals and KYC retries after exhausted failed attempts.
        // Approved legal identity fields stay protected by isVerified + DB triggers.
        is_kyc_locked: false,
        id_verified: true,
        is_verified: true,
        kyc_retry_count: 0,
        kyc_approved_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };

      if (extractedFullName) {
        updatePayload.full_name = extractedFullName;
      }
      if (extractedDob) {
        updatePayload.date_of_birth = extractedDob;
        updatePayload.dob = extractedDob;
      }
      if (extractedCountry) {
        updatePayload.country = String(extractedCountry).toUpperCase().slice(0, 2);
        updatePayload.is_country_locked = true;
      }

      await applyEventState(userId, updatePayload, 'APPROVED', safeDecisionSummary, buildVendorData(documentFingerprint));

      // Notify User
      try {
        await supabase.from('notifications').insert({
          user_id: userId,
          title: 'KYC Verification Approved',
          message: 'Your identity verification was approved! You now have Tier 2 unlimited trading privileges.',
          type: 'kyc',
          is_read: false,
          metadata: { link: '/settings/identity' },
          created_at: new Date().toISOString(),
        });
      } catch (notifErr) {
        console.warn('Non-fatal: KYC approval notification:', notifErr);
      }

      console.log(`[DIDIT WEBHOOK] KYC successfully approved and locked for user ${userId}`);
    } else if (
      overallStatus === 'in_review' ||
      overallStatus === 'pending' ||
      overallStatus === 'submitted' ||
      overallStatus === 'pending_review'
    ) {
      // User is under review
      await applyEventState(
        userId,
        {
          kyc_status: 'in_review',
          is_verified: false,
          id_verified: false,
          updated_at: new Date().toISOString(),
        },
        'PENDING_REVIEW',
        safeDecisionSummary,
        buildVendorData()
      );

      console.log(`[DIDIT WEBHOOK] User ${userId} KYC marked as in_review.`);
    } else if (overallStatus === 'declined' || overallStatus === 'rejected' || overallStatus === 'failed') {
      // Three-attempt policy: only a Support Admin grant can replenish attempts.
      const { data: userProfile, error: userProfileError } = await supabase
        .from('profiles')
        .select('kyc_retry_count, kyc_attempts, kyc_last_attempt_at')
        .eq('id', userId)
        .maybeSingle();

      if (userProfileError || !userProfile) {
        console.error('[DIDIT WEBHOOK] Unable to read KYC retry state', { code: userProfileError?.code || null });
        await finishEventClaim(false);
        return new NextResponse('Unable to verify KYC retry state', { status: 503 });
      }

      const currentRetries = Math.max(
        Number(userProfile?.kyc_retry_count || 0),
        Number(userProfile?.kyc_attempts || 0),
      );

      // initiate_didit_kyc increments the attempt counter when it creates
      // the provider session. A declined webhook records the outcome of that
      // same attempt and must not count the attempt a second time.
      const newRetries = currentRetries;

      if (newRetries >= 3) {
        await applyEventState(
          userId,
          {
            kyc_status: 'permanently_rejected',
            is_verified: false,
            id_verified: false,
            kyc_retry_count: newRetries,
            kyc_attempts: newRetries,
            kyc_last_attempt_at: new Date().toISOString(),
            is_kyc_locked: true,
            suspension_reason: 'KYC attempt allowance exhausted. Contact support to request another set of attempts.',
            updated_at: new Date().toISOString(),
          },
          'SUPPORT_REQUIRED',
          safeDecisionSummary,
          buildVendorData()
        );

        try {
          await supabase.from('notifications').insert({
            user_id: userId,
            title: 'KYC Verification Limit Reached',
            message: 'You have used all 3 KYC attempts. Please contact customer support to request another set of attempts.',
            type: 'kyc',
            is_read: false,
            metadata: { link: '/support?reason=kyc_limit_exceeded' },
            created_at: new Date().toISOString(),
          });
        } catch (notifErr) {
          console.warn('Non-fatal: notification failed:', notifErr);
        }

        console.warn(`[DIDIT WEBHOOK] User ${userId} reached the 3-attempt KYC limit.`);
      } else {
        await applyEventState(
          userId,
          {
            kyc_status: 'declined',
            is_verified: false,
            id_verified: false,
            kyc_retry_count: newRetries,
            kyc_attempts: newRetries,
            kyc_last_attempt_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          'DECLINED',
          safeDecisionSummary,
          buildVendorData()
        );

        try {
          await supabase.from('notifications').insert({
            user_id: userId,
            title: 'KYC Verification Declined',
            message: `Your identity verification was declined. You have ${3 - newRetries} attempt(s) remaining.`,
            type: 'kyc',
            is_read: false,
            metadata: { link: '/settings/identity' },
            created_at: new Date().toISOString(),
          });
        } catch (notifErr) {
          console.warn('Non-fatal: notification failed:', notifErr);
        }

        console.log(`[DIDIT WEBHOOK] User ${userId} KYC declined. Attempt ${newRetries}/3 recorded.`);
      }
    } else if (overallStatus === 'resubmitted') {
      await applyEventState(
        userId,
        {
          kyc_status: 'resubmit_required',
          is_verified: false,
          id_verified: false,
          updated_at: new Date().toISOString(),
        },
        'RESUBMIT_REQUIRED',
        safeDecisionSummary,
        buildVendorData()
      );

      try {
        await supabase.from('notifications').insert({
          user_id: userId,
          title: 'KYC Resubmission Requested',
          message: 'Automated compliance check requires you to resubmit one or more verification steps. Please visit identity settings.',
          type: 'kyc',
          is_read: false,
          metadata: { link: '/settings/identity' },
          created_at: new Date().toISOString(),
        });
      } catch (notifErr) {
        console.warn('Non-fatal: notification failed:', notifErr);
      }
    } else if (overallStatus === 'kyc_expired') {
      await applyEventState(
        userId,
        {
          kyc_status: 'expired',
          is_verified: false,
          id_verified: false,
          is_kyc_locked: false,
          updated_at: new Date().toISOString(),
        },
        'EXPIRED',
        safeDecisionSummary,
        buildVendorData()
      );

      try {
        await supabase.from('notifications').insert({
          user_id: userId,
          title: 'KYC Verification Expired',
          message: 'Your verification has expired per standard compliance cycle. Please re-verify your identity.',
          type: 'kyc',
          is_read: false,
          metadata: { link: '/settings/identity' },
          created_at: new Date().toISOString(),
        });
      } catch (notifErr) {
        console.warn('Non-fatal: notification failed:', notifErr);
      }
    } else if (overallStatus === 'abandoned' || overallStatus === 'expired') {
      await applyEventState(
        userId,
        {
          kyc_status: overallStatus,
          is_verified: false,
          id_verified: false,
          updated_at: new Date().toISOString(),
        },
        overallStatus.toUpperCase(),
        safeDecisionSummary,
        buildVendorData()
      );
    }

    if (!(await finishEventClaim(true))) {
      return new NextResponse('Unable to finalize webhook event', { status: 503 });
    }
    return new NextResponse(JSON.stringify({ received: true, status: overallStatus }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    if (eventClaim) {
      await finishEventClaim(false);
    }
    console.error('[DIDIT WEBHOOK] Processing failed safely:', { error: err instanceof Error ? err.name : 'UnknownError' });
    return NextResponse.json({ error: 'Unable to process Didit webhook.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
}
