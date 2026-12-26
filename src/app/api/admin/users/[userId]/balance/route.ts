import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import {
  AdminBalanceAdjustmentError,
  adjustAdminWalletBalance,
} from '@/lib/admin-balance-adjustment';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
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
        { success: false, error: 'Support administrators cannot adjust user balances.' },
        { status: 403 },
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:user_balance_adjust',
      userId: auth.adminId,
      maxRequests: 25,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const { userId } = await params;
    if (!UUID_PATTERN.test(userId || '')) {
      return NextResponse.json({ success: false, error: 'A valid target user ID is required.' }, { status: 400 });
    }

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'A valid JSON object is required.' }, { status: 400 });
    }

    const parsedAmount = parseStrictDecimalAmount(body.amount, {
      maxDecimals: 8,
      maxIntegerDigits: 18,
    });
    if (!parsedAmount) {
      return NextResponse.json({
        success: false,
        error: 'Amount must be a positive decimal string with at most 8 fractional digits.',
        code: 'INVALID_ADJUSTMENT_AMOUNT',
      }, { status: 400 });
    }

    const action = body.action;
    if (action !== 'add' && action !== 'subtract') {
      return NextResponse.json({ success: false, error: 'Action must be add or subtract.' }, { status: 400 });
    }

    const result = await adjustAdminWalletBalance({
      adminId: auth.adminId,
      adminEmail: auth.adminEmail || auth.user?.email || null,
      targetUserId: userId,
      asset: typeof body.asset === 'string' ? body.asset : '',
      action,
      amount: parsedAmount.decimal,
      reason: typeof body.reason === 'string' ? body.reason : '',
      requestId: typeof body.requestId === 'string' ? body.requestId : '',
    });

    return NextResponse.json({ success: true, audit_logged: true, data: result });
  } catch (error) {
    if (error instanceof AdminBalanceAdjustmentError) {
      return NextResponse.json(
        { success: false, error: error.message, code: error.code },
        { status: error.statusCode },
      );
    }
    console.error('[API/ADMIN/USER_BALANCE] Atomic adjustment failed.');
    return NextResponse.json(
      { success: false, error: 'Unable to verify or complete the atomic wallet adjustment.' },
      { status: 500 },
    );
  }
}
