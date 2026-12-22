import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';

export const dynamic = 'force-dynamic';

const TERMINAL_TRADE_STATUSES = new Set([
  'completed',
  'released',
  'cancelled',
  'canceled',
  'expired',
]);

const ACCOUNT_DELETION_GRACE_PERIOD_DAYS = 20;

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized: You must be logged in to delete an account.' },
        { status: 401 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'user:delete_account',
      userId: user.id,
      maxRequests: 5,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const userId = user.id;

    const { data: currentProfile, error: currentProfileError } = await supabaseAdmin
      .from('profiles')
      .select('account_status')
      .eq('id', userId)
      .maybeSingle();
    if (currentProfileError || !currentProfile) {
      return NextResponse.json(
        { error: 'Unable to verify the current account state. Please retry later.', code: 'ACCOUNT_STATE_CHECK_FAILED' },
        { status: 503 }
      );
    }
    const currentAccountStatus = String(currentProfile.account_status || '').toUpperCase();
    if (currentAccountStatus === 'DELETION_PENDING' || currentAccountStatus === 'DELETED') {
      return NextResponse.json(
        { error: 'An account closure request is already active for this account.', code: 'ACCOUNT_CLOSURE_ALREADY_REQUESTED' },
        { status: 409 }
      );
    }

    // Fail closed if the trade history cannot be verified. Do not delete an account
    // while any trade is open, disputed, or in an unrecognized status.
    const { data: userTrades, error: tradesError } = await supabaseAdmin
      .from('trades')
      .select('id, status, is_disputed')
      .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
      .limit(1000);

    if (tradesError) {
      console.error('Account deletion trade-safety check failed:', tradesError);
      return NextResponse.json(
        { error: 'Unable to verify your trade history. Please try again later.', code: 'TRADE_HISTORY_CHECK_FAILED' },
        { status: 503 }
      );
    }

    if ((userTrades || []).length >= 1000) {
      return NextResponse.json(
        { error: 'Your trade history needs a manual safety review before account deletion.', code: 'TRADE_HISTORY_REVIEW_REQUIRED' },
        { status: 409 }
      );
    }

    const activeTrades = (userTrades || []).filter((trade: any) => {
      if (trade.is_disputed === true) return true;
      const status = String(trade.status || '').trim().toLowerCase();
      return !TERMINAL_TRADE_STATUSES.has(status);
    });

    if (activeTrades.length > 0) {
      return NextResponse.json(
        {
          error: 'Cannot request account deletion while you have open trades or unresolved escrow disputes. Please finalize or resolve them first.',
          code: 'ACTIVE_TRADES_BLOCK_ACCOUNT_DELETION',
        },
        { status: 409 }
      );
    }

    // Preserve the private media references in the server-only cleanup queue before
    // removing them from the profile projection. The cleanup worker is lease-backed.
    const { data: profileMedia, error: profileMediaError } = await supabaseAdmin
      .from('profiles')
      .select('avatar_url, photo_url')
      .eq('id', userId)
      .maybeSingle();
    if (profileMediaError || !profileMedia) {
      console.error('Account closure media preflight failed:', profileMediaError?.code || 'profile_missing');
      return NextResponse.json(
        { error: 'Your account could not be safely prepared for closure. No personal details were changed.', code: 'DELETION_MEDIA_PREFLIGHT_FAILED' },
        { status: 503 }
      );
    }

    const avatarUrl = typeof profileMedia.avatar_url === 'string' ? profileMedia.avatar_url : null;
    const photoUrl = typeof profileMedia.photo_url === 'string' ? profileMedia.photo_url : null;
    const requiresB2Cleanup = [avatarUrl, photoUrl].some((value) =>
      Boolean(value && (value.startsWith('/api/media/avatar/') || /backblazeb2\.com/i.test(value)))
    );
    const { error: cleanupQueueError } = await supabaseAdmin
      .from('account_deletion_cleanup_queue')
      .upsert({
        user_id: userId,
        b2_cleanup_required: requiresB2Cleanup,
        avatar_url: avatarUrl,
        photo_url: photoUrl,
      }, { onConflict: 'user_id', ignoreDuplicates: true });

    if (cleanupQueueError) {
      console.error('Account closure cleanup could not be queued:', cleanupQueueError.code || 'queue_unavailable');
      return NextResponse.json(
        { error: 'Your account could not be safely prepared for closure because media cleanup is unavailable. No profile details were changed.', code: 'DELETION_MEDIA_QUEUE_FAILED' },
        { status: 503 }
      );
    }

    const requestedAt = new Date();
    const scheduledFor = new Date(
      requestedAt.getTime() + ACCOUNT_DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000
    );
    const requestedAtIso = requestedAt.toISOString();
    const scheduledForIso = scheduledFor.toISOString();

    // Lock the account and hide personal profile fields immediately. Keep the stable
    // user UUID and all trade/financial audit records for later anonymisation.
    const { error: profileError } = await supabaseAdmin
      .from('profiles')
      .update({
        status: 'suspended',
        account_status: 'DELETION_PENDING',
        is_suspended: true,
        is_online: false,
        last_seen_at: null,
        // Hide personal information immediately while retaining the audit and
        // financial history. Media URLs are already preserved in the private queue.
        full_name: null,
        name: null,
        display_name: 'Closed Account',
        avatar_url: null,
        photo_url: null,
        dob: null,
        date_of_birth: null,
        email: null,
        country: null,
        country_code: null,
        address: null,
        address_street: null,
        address_city: null,
        address_postal_code: null,
        id_document_number: null,
        name_visibility: null,
        name_privacy: null,
        deletion_requested_at: requestedAtIso,
        deletion_scheduled_for: scheduledForIso,
        deletion_completed_at: null,
        updated_at: requestedAtIso,
      })
      .eq('id', userId);

    if (profileError) {
      console.error('Account deletion request could not be saved:', profileError?.code || 'unknown_profile_update_error');
      return NextResponse.json(
        { error: 'Your profile could not be updated, so account closure was not completed. Contact support for a safe retry.', code: 'DELETION_REQUEST_FAILED' },
        { status: 500 }
      );
    }

    // Deactivate ads immediately, but preserve ad rows for audit/history and trade references.
    const [p2pAdsResult, canonicalAdsResult] = await Promise.all([
      supabaseAdmin
        .from('p2p_ads')
        .update({ active: false, is_active: false, status: 'PAUSED' })
        .eq('user_id', userId),
      supabaseAdmin
        .from('ads')
        .update({ active: false, is_active: false, status: 'PAUSED' })
        .eq('user_id', userId),
    ]);

    const adsDeactivationFailed = Boolean(p2pAdsResult.error || canonicalAdsResult.error);
    if (adsDeactivationFailed) {
      console.error('Account deletion ad deactivation issue:', {
        p2pAdsError: p2pAdsResult.error?.code || null,
        canonicalAdsError: canonicalAdsResult.error?.code || null,
      });
      // Continue to lock the Auth account below; report partial failure instead of claiming full success.
    }

    // Keep the Auth user record so its email remains reserved and cannot be re-registered.
    // A long Auth ban blocks new sessions; middleware also checks the profile tombstone
    // so already-issued access tokens cannot use the app while they expire.
    const { error: authBanError } = await supabaseAdmin.auth.admin.updateUserById(userId, {
      ban_duration: '876000h',
    });

    await supabase.auth.signOut().catch(() => undefined);

    if (authBanError) {
      console.error('Auth ban could not be confirmed for deletion request:', authBanError?.code || 'unknown_auth_ban_error');
      return NextResponse.json(
        {
          success: false,
          code: 'DELETION_SCHEDULED_BUT_LOGIN_LOCK_NEEDS_REVIEW',
          deletionScheduledFor: scheduledForIso,
          error: 'Your deletion request is recorded and app access is restricted, but the sign-in lock needs support review. Contact support@wayones.com.',
        },
        { status: 503 }
      );
    }

    if (adsDeactivationFailed) {
      return NextResponse.json(
        {
          success: false,
          code: 'DELETION_SCHEDULED_AD_DEACTIVATION_FAILED',
          deletionScheduledFor: scheduledForIso,
          error: 'Your account is locked and deletion is scheduled, but some advertisements could not be paused. Contact support@wayones.com.',
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      code: 'ACCOUNT_DELETION_SCHEDULED',
      deletionScheduledFor: scheduledForIso,
      gracePeriodDays: ACCOUNT_DELETION_GRACE_PERIOD_DAYS,
      message: 'Your account is locked and public personal details have been hidden immediately. After the 20-day grace period and required media cleanup, the public username is replaced with a neutral account reference. Trade history, feedback, blocks, disputes and required financial records remain. Your sign-in email is retained privately and is not shown publicly.',
    });
  } catch (err: any) {
    console.error('Account deletion request error:', err?.code || err?.name || 'unknown_error');
    return NextResponse.json(
      { error: 'Failed to process account deletion request. Please contact support@wayones.com.' },
      { status: 500 }
    );
  }
}
