import { createClient, createBearerClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { NextResponse, type NextRequest } from 'next/server';
import { insertPaxonesSystemMessage } from '@/lib/trade-system-messages';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    // Resolve identity only from the signed cookie or a validated bearer token.
    const authHeader = request.headers.get('authorization');
    const bearerMatch = authHeader === null ? null : /^Bearer\s+(.+)$/i.exec(authHeader);
    const bearerToken = bearerMatch?.[1]?.trim() || null;
    if (authHeader !== null && !bearerToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const supabase = bearerToken ? createBearerClient(bearerToken) : await createClient();

    let user = null;
    let authError: any = null;

    if (bearerToken) {
      const tokenAuth = await supabase.auth.getUser(bearerToken);
      user = tokenAuth.data?.user;
      authError = tokenAuth.error;
      if (authError || !user) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    } else {
      const cookieAuth = await supabase.auth.getUser();
      user = cookieAuth.data?.user;
      authError = cookieAuth.error;
    }

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(request, {
      scope: 'user:block',
      userId: user.id,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const parsedBody = await readBoundedJsonObject(request, 4096);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const { targetUserId, action, activeTradeId } = parsedBody.data;

    if (typeof targetUserId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
      return NextResponse.json({ error: 'A valid target user ID is required' }, { status: 400 });
    }
    if (targetUserId === user.id) {
      return NextResponse.json({ error: 'You cannot block or unblock yourself.' }, { status: 400 });
    }
    if (action !== 'BLOCK' && action !== 'UNBLOCK') {
      return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
    }

    const admin = getSupabaseAdminClient();

    if (action === 'BLOCK') {
      const { data: targetProfile, error: targetError } = await admin
        .from('profiles')
        .select('id, role, is_admin, is_admin_account')
        .eq('id', targetUserId)
        .maybeSingle();
      if (targetError) return NextResponse.json({ error: 'Unable to validate target user' }, { status: 503 });
      if (!targetProfile) return NextResponse.json({ error: 'Target user not found' }, { status: 404 });
      const targetRole = String(targetProfile.role || '').toLowerCase();
      if (
        targetProfile.is_admin === true ||
        targetProfile.is_admin_account === true ||
        targetRole === 'admin' ||
        targetRole === 'superadmin'
      ) {
        return NextResponse.json({ error: 'Administrator accounts cannot be blocked here' }, { status: 403 });
      }
    }

    // Get and validate the current user's account state before any block mutation.
    const { data: blockerProfile, error: blockerProfileError } = await admin
      .from('profiles')
      .select('id, username, blocked_users, is_banned, is_restricted, is_suspended, is_on_hold, is_emergency_frozen, is_minor_restricted, status, account_status')
      .eq('id', user.id)
      .maybeSingle();

    if (blockerProfileError || !blockerProfile) {
      return NextResponse.json({ error: 'Account status could not be verified.' }, { status: 503 });
    }
    const blockerStatus = String(blockerProfile.status || '').toLowerCase();
    const blockerAccountStatus = String(blockerProfile.account_status || '').toUpperCase();
    if (action === 'BLOCK' && (
      blockerProfile.is_banned === true ||
      blockerProfile.is_restricted === true ||
      blockerProfile.is_suspended === true ||
      blockerProfile.is_on_hold === true ||
      blockerProfile.is_emergency_frozen === true ||
      blockerProfile.is_minor_restricted === true ||
      ['banned', 'restricted', 'suspended', 'deleted', 'inactive', 'on_hold', 'hold'].includes(blockerStatus) ||
      ['BANNED', 'RESTRICTED', 'SUSPENDED', 'ON_HOLD', 'HOLD', 'BLOCKED', 'DELETION_PENDING', 'DELETED', 'INACTIVE'].includes(blockerAccountStatus)
    )) {
      return NextResponse.json({ error: 'Restricted accounts cannot block other users.' }, { status: 403 });
    }

    // The database function owns both the normalized relationship and the
    // compatibility array in one transaction under row/advisory locks.
    const { data: blockResult, error: blockError } = await supabase.rpc('set_user_block_atomic', {
      p_target_user_id: targetUserId,
      p_action: action,
    });
    if (blockError || !blockResult || blockResult.success !== true) {
      const code = blockError?.code || 'UNKNOWN';
      const status = code === '42501' ? 403 : code === '22023' ? 400 : code === 'P0002' ? 404 : 503;
      console.error('[USER_BLOCK] Atomic relationship change failed:', code);
      return NextResponse.json({ error: 'Unable to complete the block operation safely.', code }, { status });
    }

    if (action === 'BLOCK') {
      // Post a system notice only when the supplied active trade is the
      // participant's actual current trade with the blocked counterparty.
      if (activeTradeId) {
        try {
          // A user may only emit a block notice in a trade they participate in,
          // and only when the blocked account is the other participant.
          if (typeof activeTradeId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(activeTradeId)) {
            return NextResponse.json({ success: true, message: 'User blocked.' });
          }
          const { data: trade } = await admin
            .from('trades')
            .select('id, buyer_id, seller_id')
            .eq('id', activeTradeId)
            .maybeSingle();
          const isBlockerBuyer = trade?.buyer_id === user.id;
          const isBlockerSeller = trade?.seller_id === user.id;
          const isCounterparty = (isBlockerBuyer && trade?.seller_id === targetUserId) ||
            (isBlockerSeller && trade?.buyer_id === targetUserId);
          if (!trade || (!isBlockerBuyer && !isBlockerSeller) || !isCounterparty) {
            return NextResponse.json({ success: true, message: 'User blocked.' });
          }

          const blockerName = blockerProfile?.username || 'Trader';
          let blockedName = 'Counterpart';
          const { data: targetProfile } = await admin
            .from('public_profiles')
            .select('username')
            .eq('id', targetUserId)
            .maybeSingle();
          if (targetProfile?.username) blockedName = targetProfile.username;

          await insertPaxonesSystemMessage(admin, {
            tradeId: trade.id,
            type: 'USER_BLOCKED',
            openerUsername: blockerName,
            blockedUsername: blockedName,
            initiatorRole: isBlockerBuyer ? 'Buyer' : 'Seller',
            targetRole: isBlockerBuyer ? 'Seller' : 'Buyer',
          });
        } catch (msgErr) {
          console.warn('System message error during block:', msgErr);
        }
      }

      return NextResponse.json({ success: true, message: 'User blocked.' });
    } else if (action === 'UNBLOCK') {
      return NextResponse.json({ success: true, message: 'User unblocked.' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('[USER_BLOCK] Unexpected failure:', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: 'Unable to complete the block request safely.' }, { status: 500 });
  }
}
