import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import { verifyServerAdmin } from '@/lib/server-admin-auth';

export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_MERCHANT_TIERS = new Set(['SILVER', 'GOLD', 'PLATINUM', 'VERIFIED', 'PRO', 'BASIC', 'STANDARD']);
const ALLOWED_MERCHANT_STATUSES = new Set(['NONE', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED']);

export async function POST(req: NextRequest) {
  try {
    const auth = await verifyServerAdmin(req);
    if (!auth.authorized || !auth.adminId) {
      return auth.response || NextResponse.json({ error: 'Unauthorized' }, { status: 403 });
    }
    if (auth.supportAdmin === true) {
      return NextResponse.json(
        { success: false, error: 'Support administrators cannot change merchant approval or tier.' },
        { status: 403 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'admin:merchant_update',
      userId: auth.adminId,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const admin = getSupabaseAdminClient();

    const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    const body = boundedJsonBody.data;
    const rawUserId = body.userId;
    const userId = typeof rawUserId === 'string' ? rawUserId.trim() : '';

    if (!userId || !UUID_PATTERN.test(userId)) {
      return NextResponse.json({ error: 'Valid userId UUID is required.' }, { status: 400 });
    }

    const rawTier = body.tier;
    const normalizedTier = rawTier === null || rawTier === undefined || rawTier === ''
      ? null
      : typeof rawTier === 'string'
        ? rawTier.trim().toUpperCase()
        : '';
    if (normalizedTier !== null && !ALLOWED_MERCHANT_TIERS.has(normalizedTier)) {
      return NextResponse.json({ error: 'Unsupported merchant tier.' }, { status: 400 });
    }

    const rawStatus = body.status;
    const normalizedStatus = rawStatus === null || rawStatus === undefined || rawStatus === ''
      ? (normalizedTier ? 'APPROVED' : 'NONE')
      : typeof rawStatus === 'string'
        ? rawStatus.trim().toUpperCase()
        : '';
    if (!ALLOWED_MERCHANT_STATUSES.has(normalizedStatus)) {
      return NextResponse.json({ error: 'Unsupported merchant status.' }, { status: 400 });
    }

    const numericDepositUsdt = body.depositUsdt === undefined || body.depositUsdt === null || body.depositUsdt === ''
      ? 0
      : Number(body.depositUsdt);
    if (!Number.isFinite(numericDepositUsdt) || numericDepositUsdt < 0 || numericDepositUsdt > 10_000_000) {
      return NextResponse.json({ error: 'Invalid merchant deposit amount.' }, { status: 400 });
    }

    const { error: updateErr } = await admin
      .from('profiles')
      .update({
        merchant_tier: normalizedTier,
        merchant_deposit_usdt: numericDepositUsdt,
        merchant_status: normalizedStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId);

    if (updateErr) {
      console.error('Error updating merchant profile:', updateErr.code || 'UNKNOWN');
      return NextResponse.json({ error: 'Failed to update merchant profile' }, { status: 500 });
    }

    await admin.from('admin_audit_logs').insert({
      admin_id: auth.adminId,
      action: 'merchant_tier_updated',
      target_user_id: userId,
      details: {
        merchant_tier: normalizedTier,
        merchant_deposit_usdt: numericDepositUsdt,
        merchant_status: normalizedStatus,
      },
    });

    // Insert notification for the user
    await admin.from('notifications').insert([
      {
        user_id: userId,
        title: 'Merchant Application Update',
        message: normalizedTier
          ? `Your Merchant Application has been approved! You are now a verified ${normalizedTier} Merchant.`
          : `Your Merchant Tier has been updated by administration.`,
        type: 'merchant',
        is_read: false,
        metadata: { link: '/merchants' },
        created_at: new Date().toISOString(),
      },
    ]);

    return NextResponse.json({
      success: true,
      message: `Merchant tier updated to ${normalizedTier || 'Standard'}.`,
    });
  } catch (err: any) {
    console.error('POST /api/admin/merchant error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
