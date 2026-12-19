import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { ADMIN_2FA_COOKIE_NAME, verifyAdmin2FASessionToken } from '@/lib/admin-2fa-session';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { decodeJwtAssuranceLevel } from '@/lib/security/supabase-mfa';
import { getSupabaseAdminClient } from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

/**
 * Authoritative Custody Operation Approval Route.
 * Strictly requires full active admin verified by `verifyServerAdmin`, rejects support admins,
 * rejects caller-provided 2FA/role/timestamp claims, extracts AAL2 verification timestamp
 * strictly from cryptographic server session evidence (`pax_admin_2fa_session` or Supabase `aal2` JWT),
 * and persists an immutable approval record bound to `intentDigest`.
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return (
        auth.response ||
        NextResponse.json({ error: 'A verified administrator identity is required.' }, { status: 403 })
      );
    }

    if (auth.supportAdmin === true) {
      return NextResponse.json(
        { success: false, error: 'Support administrators cannot approve custody operations.' },
        { status: 403 },
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:custody_approval',
      userId: auth.adminId,
      maxRequests: 30,
      windowSeconds: 60,
    });
    if (rateLimited) return rateLimited;

    if (!isProductionFundsMovementReleased()) {
      return NextResponse.json(
        {
          success: false,
          code: 'PRODUCTION_CUSTODY_APPROVAL_DISABLED',
          error:
            'Custody operation approvals remain locked until nonExportableSigner and onchainScreening release gates are enabled.',
        },
        { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } },
      );
    }

    const bounded = await readBoundedJsonObject(req, 32 * 1024);
    if (!bounded.ok) {
      return NextResponse.json({ error: bounded.error }, { status: bounded.status });
    }
    const body = bounded.data;
    const action = body.action === 'REVOKE' ? 'REVOKE' : 'APPROVE';
    const supabaseAdmin = getSupabaseAdminClient();

    if (action === 'REVOKE') {
      const approvalId = typeof body.approvalId === 'string' ? body.approvalId.trim() : '';
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 250) : 'REVOKED_BY_ADMIN';
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(approvalId)) {
        return NextResponse.json({ error: 'Valid approvalId UUID is required.' }, { status: 400 });
      }
      const { data: revoked, error: revokeErr } = await supabaseAdmin.rpc(
        'revoke_authoritative_custody_approval',
        { p_approval_id: approvalId, p_reason: reason },
      );
      if (revokeErr || revoked !== true) {
        return NextResponse.json({ error: 'Approval revocation failed.' }, { status: 409 });
      }
      return NextResponse.json({ success: true, revoked: true, approvalId });
    }

    // Derive server-verified AAL2 evidence timestamp & reference strictly from verified tokens/cookies
    let aal2VerifiedAtIso: string | null = null;
    let aal2EvidenceMethod: 'supabase_aal2_jwt' | 'admin_2fa_hmac_session' | null = null;
    let aal2EvidenceRef: string | null = null;

    const sessionCookie = req.cookies.get(ADMIN_2FA_COOKIE_NAME)?.value;
    if (sessionCookie) {
      const tokenCheck = verifyAdmin2FASessionToken(sessionCookie, auth.adminId);
      if (tokenCheck.valid) {
        const parts = sessionCookie.split(':');
        const tsMs = Number.parseInt(parts[3] || '', 10);
        if (Number.isFinite(tsMs) && tsMs > 0) {
          aal2VerifiedAtIso = new Date(tsMs).toISOString();
          aal2EvidenceMethod = 'admin_2fa_hmac_session';
          aal2EvidenceRef = createHash('sha256').update(sessionCookie).digest('hex');
        }
      }
    }

    const authHeader = req.headers.get('authorization');
    const bearer = authHeader && /^Bearer\s+(.+)$/i.exec(authHeader)?.[1]?.trim();
    if (!aal2EvidenceMethod && bearer && decodeJwtAssuranceLevel(bearer) === 'aal2') {
      aal2VerifiedAtIso = new Date().toISOString();
      aal2EvidenceMethod = 'supabase_aal2_jwt';
      aal2EvidenceRef = createHash('sha256').update(bearer).digest('hex');
    }

    if (!aal2VerifiedAtIso || !aal2EvidenceMethod || !aal2EvidenceRef) {
      return NextResponse.json(
        { error: 'Verified server-side AAL2 administrator session evidence is required.' },
        { status: 403 },
      );
    }

    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    const operationType = typeof body.operationType === 'string' ? body.operationType.trim() : '';
    const intentDigest = typeof body.intentDigest === 'string' ? body.intentDigest.trim().toLowerCase() : '';
    const initiatorUserId =
      typeof body.initiatorUserId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        body.initiatorUserId.trim(),
      )
        ? body.initiatorUserId.trim()
        : null;
    const assetCode = typeof body.assetCode === 'string' ? body.assetCode.trim().toUpperCase() : '';
    const networkCode = typeof body.networkCode === 'string' ? body.networkCode.trim().toUpperCase() : '';
    const tokenContract = typeof body.tokenContract === 'string' && body.tokenContract.trim() ? body.tokenContract.trim() : null;
    const sourceAddress = typeof body.sourceAddress === 'string' ? body.sourceAddress.trim() : '';
    const destinationAddress = typeof body.destinationAddress === 'string' ? body.destinationAddress.trim() : '';
    const amountBaseUnits = typeof body.amountBaseUnits === 'string' ? body.amountBaseUnits.trim() : '';
    const maxFeeBaseUnits = typeof body.maxFeeBaseUnits === 'string' ? body.maxFeeBaseUnits.trim() : '';

    if (
      !operationId ||
      !/^[0-9a-f]{64}$/.test(intentDigest) ||
      !assetCode ||
      !networkCode ||
      !sourceAddress ||
      !destinationAddress ||
      !amountBaseUnits ||
      !maxFeeBaseUnits
    ) {
      return NextResponse.json({ error: 'Malformed custody approval payload.' }, { status: 400 });
    }

    const { data, error } = await supabaseAdmin.rpc('record_authoritative_custody_approval', {
      p_operation_id: operationId,
      p_operation_type: operationType,
      p_intent_digest: intentDigest,
      p_initiator_user_id: initiatorUserId,
      p_approver_user_id: auth.adminId,
      p_asset_code: assetCode,
      p_network_code: networkCode,
      p_token_contract: tokenContract,
      p_source_address: sourceAddress,
      p_destination_address: destinationAddress,
      p_amount_base_units: amountBaseUnits,
      p_max_fee_base_units: maxFeeBaseUnits,
      p_aal2_verified_at: aal2VerifiedAtIso,
      p_aal2_evidence_method: aal2EvidenceMethod,
      p_aal2_evidence_ref: aal2EvidenceRef,
    });

    if (error || !data) {
      console.error('[Admin Custody Approval] Failed:', { errorCode: safeErrorLabel(error) });
      return NextResponse.json({ error: 'Authoritative approval could not be recorded.' }, { status: 409 });
    }

    return NextResponse.json({ success: true, approval: data });
  } catch (err: unknown) {
    console.error('[Admin Custody Approval] Unexpected error:', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Internal authorization error.' }, { status: 500 });
  }
}
