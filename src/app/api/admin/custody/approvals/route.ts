import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { decodeJwtAssuranceLevel } from '@/lib/security/supabase-mfa';
import { createClient, getSupabaseAdminClient } from '@/lib/supabase/server';
import type { SigningOperationType, SupportedCustodyAsset, SupportedCustodyNetwork } from '@/lib/custody/non-exportable-signer';
import {
  loadAuthoritativeOperationDetails,
  normalizeChainAddressForKyt,
  normalizeKytNetworkCode,
} from '@/lib/custody/policy-authorization-attestor';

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

    const authorizationHeader = req.headers.get('authorization');
    const bearerToken = authorizationHeader ? /^Bearer\s+(.+)$/i.exec(authorizationHeader)?.[1]?.trim() : undefined;
    const supabaseUser = await createClient(bearerToken);    const { data: sessionUser, error: sessionUserError } = bearerToken
      ? await supabaseUser.auth.getUser(bearerToken)
      : await supabaseUser.auth.getUser();
    if (sessionUserError || sessionUser.user?.id !== auth.adminId) {
      return NextResponse.json({ error: 'Authenticated administrator session is required.' }, { status: 401 });
    }
    const aal2Level = bearerToken
      ? decodeJwtAssuranceLevel(bearerToken)
      : (await supabaseUser.auth.mfa.getAuthenticatorAssuranceLevel()).data?.currentLevel ?? null;
    if (aal2Level !== 'aal2') {
      return NextResponse.json({ error: 'A Supabase Auth AAL2 session is required for custody approvals.' }, { status: 403 });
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
      const { data: revoked, error: revokeErr } = await supabaseUser.rpc(
        'revoke_authoritative_custody_approval_authenticated',
        { p_approval_id: approvalId, p_reason: reason },
      );
      if (revokeErr || revoked !== true) {
        return NextResponse.json({ error: 'Approval revocation failed.' }, { status: 409 });
      }
      return NextResponse.json({ success: true, revoked: true, approvalId });
    }

    const operationId = typeof body.operationId === 'string' ? body.operationId.trim() : '';
    const operationTypeRaw = typeof body.operationType === 'string' ? body.operationType.trim().toUpperCase() : '';
    const allowedOpTypes = new Set([
      'WITHDRAWAL',
      'SWEEP',
      'GAS_FUNDING',
      'RESOURCE_DELEGATION',
      'RESOURCE_UNDELEGATION',
    ]);
    if (!operationId || !allowedOpTypes.has(operationTypeRaw)) {
      return NextResponse.json({ error: 'Valid operationId and operationType are required.' }, { status: 400 });
    }
    const operationType = operationTypeRaw as SigningOperationType;
    const intentDigest = typeof body.intentDigest === 'string' ? body.intentDigest.trim().toLowerCase() : '';
    const tokenContract = typeof body.tokenContract === 'string' && body.tokenContract.trim() ? body.tokenContract.trim() : null;
    const sourceAddress = typeof body.sourceAddress === 'string' ? body.sourceAddress.trim() : '';
    const maxFeeBaseUnits = typeof body.maxFeeBaseUnits === 'string' ? body.maxFeeBaseUnits.trim() : '';

    if (
      !/^[0-9a-f]{64}$/.test(intentDigest) ||
      !sourceAddress ||
      !/^\d+$/.test(maxFeeBaseUnits)
    ) {
      return NextResponse.json({ error: 'Malformed custody approval payload.' }, { status: 400 });
    }

    // Load authoritative operation details directly from DB; reject any mismatched caller fields.
    let dbSnapshot: Awaited<ReturnType<typeof loadAuthoritativeOperationDetails>>;
    try {
      dbSnapshot = await loadAuthoritativeOperationDetails(supabaseAdmin, {
        operationId,
        operationType,
      });
    } catch {
      return NextResponse.json(
        { error: 'Operation record could not be verified for custody approval.' },
        { status: 409 },
      );
    }

    const callerAsset = typeof body.assetCode === 'string' ? body.assetCode.trim().toUpperCase() : '';
    const callerNet = typeof body.networkCode === 'string' ? normalizeKytNetworkCode(body.networkCode) : '';
    const callerDest = typeof body.destinationAddress === 'string' ? body.destinationAddress.trim() : '';
    const callerAmount = typeof body.amountBaseUnits === 'string' ? body.amountBaseUnits.trim() : '';
    const callerInitiator = typeof body.initiatorUserId === 'string' ? body.initiatorUserId.trim() : '';

    if (
      (callerAsset && callerAsset !== dbSnapshot.assetCode) ||
      (callerNet && callerNet !== dbSnapshot.networkCode) ||
      (callerDest &&
        dbSnapshot.destinationAddress &&
        normalizeChainAddressForKyt(dbSnapshot.networkCode, callerDest) !==
          normalizeChainAddressForKyt(dbSnapshot.networkCode, dbSnapshot.destinationAddress)) ||
      (callerAmount && dbSnapshot.amountBaseUnits && callerAmount !== dbSnapshot.amountBaseUnits) ||
      (callerInitiator &&
        dbSnapshot.initiatorUserId &&
        callerInitiator.toLowerCase() !== dbSnapshot.initiatorUserId.toLowerCase())
    ) {
      return NextResponse.json(
        { error: 'CUSTODY_APPROVAL_DB_MISMATCH: Request parameters do not match authoritative database record.' },
        { status: 409 },
      );
    }

    const effectiveDestination = dbSnapshot.destinationAddress || callerDest;
    const effectiveAmountBaseUnits = dbSnapshot.amountBaseUnits || callerAmount;
    const effectiveSource = dbSnapshot.sourceAddress || sourceAddress;
    if (
      !effectiveDestination ||
      !/^\d+$/.test(effectiveAmountBaseUnits) ||
      (dbSnapshot.sourceAddress &&
        normalizeChainAddressForKyt(dbSnapshot.networkCode, sourceAddress) !==
          normalizeChainAddressForKyt(dbSnapshot.networkCode, dbSnapshot.sourceAddress))
    ) {
      return NextResponse.json({ error: 'Authoritative operation amounts or addresses are incomplete.' }, { status: 409 });
    }

    const { data, error } = await supabaseUser.rpc('record_authoritative_custody_approval_authenticated', {
      p_operation_id: operationId,
      p_operation_type: operationType,
      p_intent_digest: intentDigest,
      p_initiator_user_id: dbSnapshot.initiatorUserId,
      p_asset_code: dbSnapshot.assetCode as SupportedCustodyAsset,
      p_network_code: dbSnapshot.networkCode as SupportedCustodyNetwork,
      p_token_contract: tokenContract ?? dbSnapshot.tokenContract,
      p_source_address: effectiveSource,
      p_destination_address: effectiveDestination,
      p_amount_base_units: effectiveAmountBaseUnits,
      p_max_fee_base_units: maxFeeBaseUnits,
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
