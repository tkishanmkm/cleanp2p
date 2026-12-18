import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ error: 'A verified administrator identity is required.' }, { status: 403 });
    }
    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:withdrawals_approve',
      userId: auth.adminId,
      maxRequests: 30,
      windowSeconds: 60,
    });
    if (rateLimited) return rateLimited;
    if (auth.supportAdmin === true) {
      return NextResponse.json(
        { success: false, error: 'Support administrators cannot approve withdrawals.' },
        { status: 403 }
      );
    }

    if (!isProductionFundsMovementReleased()) {
      return NextResponse.json({
        success: false,
        code: 'PRODUCTION_WITHDRAWAL_APPROVAL_DISABLED',
        error: 'Withdrawal approvals are disabled until production custody and on-chain screening are independently released. Rejection and refund review remain available.',
      }, { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } });
    }

    const callerId = auth.adminId;
    const supabaseAdmin = getSupabaseAdminClient();

    // Parse request payload
    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    const { withdrawalId } = body;

    if (
      typeof withdrawalId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(withdrawalId.trim())
    ) {
      return NextResponse.json(
        { error: 'Bad Request: Missing or invalid withdrawalId.' },
        { status: 400 }
      );
    }

    // 4. Call authoritative approve_withdrawal RPC
    const { data: approvalResult, error: rpcError } = await supabaseAdmin.rpc('approve_withdrawal', {
      p_withdrawal_id: withdrawalId,
      p_admin_id: callerId,
    });

    if (rpcError) {
      console.error('[Admin Withdrawal Approval] RPC failed.', { errorCode: safeErrorLabel(rpcError) });
      return NextResponse.json(
        { error: 'Withdrawal approval failed; verify the withdrawal status before retrying.' },
        { status: 500 }
      );
    }

    // A successful HTTP/RPC transport does not mean the database transition succeeded.
    // Only report QUEUED when the authoritative RPC explicitly confirms success.
    const parsedResult = typeof approvalResult === 'string'
      ? (() => {
          try { return JSON.parse(approvalResult); } catch { return null; }
        })()
      : approvalResult;

    if (!parsedResult || parsedResult.success !== true) {
      console.error('[Admin Withdrawal Approval] RPC returned an unconfirmed result.');
      return NextResponse.json(
        { error: 'Withdrawal approval was not confirmed; review the withdrawal status before retrying.' },
        { status: 409 }
      );
    }

    return NextResponse.json({
      success: true,
      data: parsedResult,
      status: parsedResult.status || 'QUEUED',
      withdrawalId,
      approvedBy: callerId,
      message: 'Withdrawal approved and queued for broadcast.',
    });
  } catch (err: unknown) {
    console.error('[Admin Withdrawal Approval] Unexpected request failure.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json(
      { error: 'Internal server error.' },
      { status: 500 }
    );
  }
}
