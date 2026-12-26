import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import {
  AdminDisputeSettlementError,
  resolveDisputeAtomically,
  type DisputeResolution,
} from '@/lib/admin-dispute-settlement';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json(
        { success: false, error: 'Administrator authentication is required.' },
        { status: 401 },
      );
    }

    if (auth.supportAdmin === true) {
      return NextResponse.json(
        { success: false, error: 'Support administrators cannot resolve disputes or settle escrow.' },
        { status: 403 },
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:disputes_resolve',
      userId: auth.adminId,
      maxRequests: 25,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const adminDb = getSupabaseAdminClient();
    const { data: isSuperadmin, error: superadminError } = await adminDb.rpc(
      'is_active_superadmin_identity',
      { p_user_id: auth.adminId },
    );
    if (superadminError || isSuperadmin !== true) {
      return NextResponse.json(
        { success: false, error: superadminError ? 'Superadmin privileges could not be verified.' : 'Only an active Superadmin can make final dispute decisions.' },
        { status: superadminError ? 503 : 403 },
      );
    }

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'A valid JSON object is required.' }, { status: 400 });
    }

    const requestedResolution = typeof body.resolution === 'string'
      ? body.resolution.trim().toUpperCase()
      : undefined;
    if (requestedResolution && requestedResolution !== 'RELEASE' && requestedResolution !== 'CANCEL') {
      return NextResponse.json({ success: false, error: 'Resolution must be RELEASE or CANCEL.' }, { status: 400 });
    }

    const reason = typeof body.reason === 'string'
      ? body.reason
      : typeof body.notes === 'string'
        ? body.notes
        : '';

    const result = await resolveDisputeAtomically({
      disputeId: typeof body.disputeId === 'string' ? body.disputeId : undefined,
      tradeId: typeof body.tradeId === 'string' ? body.tradeId : '',
      winnerId: typeof body.winnerId === 'string' ? body.winnerId : undefined,
      resolution: requestedResolution as DisputeResolution | undefined,
      reason,
      actorId: auth.adminId,
      actorEmail: auth.adminEmail || auth.user?.email || null,
    });

    return NextResponse.json({
      success: true,
      settlementSucceeded: result.settlementSucceeded,
      audit_logged: result.audit_logged,
      data: result,
    });
  } catch (error) {
    if (error instanceof AdminDisputeSettlementError) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }
    console.error('[API/ADMIN/DISPUTES/RESOLVE] Unexpected settlement error.');
    return NextResponse.json(
      { success: false, error: 'Unable to verify or complete the atomic dispute settlement.' },
      { status: 500 },
    );
  }
}
