import { NextResponse } from 'next/server';
import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { insertPaxonesSystemMessage } from '@/lib/trade-system-messages';
import { verifyUserTotpForSensitiveAction } from '@/lib/2fa';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { enforceSupabaseMfaAal2 } from '@/lib/security/supabase-mfa';
import { safeErrorLabel } from '@/lib/security/safe-log';
import { sendTradeSellerReminderEmail } from '@/lib/email/tradeSellerReminderEmail';
import { recordP2PCancellationAttribution } from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

const MAX_TRADE_ACTION_BODY_BYTES = 8 * 1024;

async function readBoundedRequestBody(req: Request): Promise<string | null> {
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
      if (totalBytes > MAX_TRADE_ACTION_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(body);
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ tradeId: string }> }
) {
  try {
    const resolvedParams = await params;
    const tradeId = resolvedParams.tradeId;

    if (!tradeId) {
      return NextResponse.json({ error: 'Trade ID is required' }, { status: 400 });
    }

    const supabase = await createClient();

    const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
    const bearerMatch = authHeader ? /^Bearer\s+(.+)$/i.exec(authHeader) : null;
    const bearerToken = bearerMatch?.[1]?.trim() || null;

    if (authHeader && !bearerToken) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // A cookie-backed session object is not an authoritative identity source.
    // Always ask Supabase Auth to validate the JWT before a service-role trade
    // action can use this caller ID.
    const authResult = bearerToken
      ? await supabase.auth.getUser(bearerToken)
      : await supabase.auth.getUser();
    const user = authResult.data?.user;

    if (authResult.error || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:trade_actions',
      userId: user.id,
      maxRequests: 40,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const rawBody = await readBoundedRequestBody(req);
    if (rawBody === null) {
      return NextResponse.json({ error: 'Request body exceeds the 8 KB limit.' }, { status: 413 });
    }

    let body: any = null;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return NextResponse.json({ error: 'A valid JSON object is required.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'A valid JSON object is required.' }, { status: 400 });
    }

    const adminClient = getSupabaseAdminClient();
    const { action, reason, receiptUrl } = body;
    const totpCode = body.totpCode || body.totp_code || body.code;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tradeId);

    // Fetch trade record (support by UUID or trade_id)
    let tradeQuery = adminClient.from('trades').select('*');
    if (isUuid) {
      tradeQuery = tradeQuery.or(`id.eq.${tradeId},trade_id.eq.${tradeId}`);
    } else {
      tradeQuery = tradeQuery.eq('trade_id', tradeId);
    }
    const { data: trade } = await tradeQuery.maybeSingle();

    const actualTradeId = trade?.id || tradeId;
    const isActualUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(actualTradeId);

    // Fetch buyer and seller profiles for mentions
    let buyerName = 'Buyer';
    let sellerName = 'Seller';
    if (trade?.buyer_id) {
      const { data: bp } = await adminClient.from('public_profiles').select('username').eq('id', trade.buyer_id).maybeSingle();
      if (bp?.username) buyerName = bp.username;
    }
    if (trade?.seller_id) {
      const { data: sp } = await adminClient.from('public_profiles').select('username').eq('id', trade.seller_id).maybeSingle();
      if (sp?.username) sellerName = sp.username;
    }

    if (action === 'REMIND_SELLER') {
      if (!trade) {
        return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
      }
      if (trade.buyer_id !== user.id) {
        return NextResponse.json({ error: 'Only the buyer can remind the seller.' }, { status: 403 });
      }
      if (!trade.seller_id || trade.seller_id === user.id) {
        return NextResponse.json({ error: 'A valid seller is required for this reminder.' }, { status: 409 });
      }

      // The database validates the actual paid timestamp, ten-minute delay,
      // trade terminal/dispute state, buyer identity and one-per-trade bell
      // notification under a row lock. The browser clock is never trusted.
      const { data: reminderData, error: reminderError } = await adminClient.rpc(
        'request_trade_seller_reminder',
        { p_trade_id: actualTradeId, p_caller_id: user.id },
      );

      if (reminderError || !reminderData || reminderData.success !== true) {
        const code = reminderError?.code || null;
        const message = typeof reminderError?.message === 'string' ? reminderError.message : '';
        const status = code === '42501' ? 403 : code === 'P0002' ? 404 : 409;
        const publicMessage = message.includes('ten minutes')
          ? 'You can remind the seller ten minutes after marking the trade as paid.'
          : message.includes('Only the trade buyer')
            ? 'Only the buyer can remind the seller.'
            : 'This trade is not eligible for a seller reminder.';
        console.warn('[trades/actions] Seller reminder rejected.', { code });
        return NextResponse.json({ error: publicMessage }, { status });
      }

      let emailSent = reminderData.email_status === 'SENT';
      if (reminderData.should_send_email === true) {
        const emailResult = await sendTradeSellerReminderEmail({
          tradeId: actualTradeId,
          publicId: trade.public_id || trade.trade_id || actualTradeId,
          sellerId: trade.seller_id,
          buyerUsername: buyerName,
          asset: trade.asset_code || trade.asset || trade.crypto || trade.coin || 'USDT',
          cryptoAmount: trade.crypto_amount ?? trade.amount ?? trade.amount_crypto ?? '',
          fiatAmount: trade.fiat_amount ?? trade.total_fiat ?? '',
          fiatCurrency: trade.fiat_currency || 'USD',
        });

        const nextEmailStatus = emailResult.success ? 'SENT' : 'FAILED';
        const { error: emailStateError } = await adminClient
          .from('trade_seller_reminders')
          .update({
            email_status: nextEmailStatus,
            email_sent_at: emailResult.success ? new Date().toISOString() : null,
            email_error_code: emailResult.success ? null : (emailResult.errorCode || 'EMAIL_DISPATCH_FAILED'),
            updated_at: new Date().toISOString(),
          })
          .eq('trade_id', actualTradeId)
          .eq('email_status', 'SENDING');

        if (emailStateError) {
          console.error('[trades/actions] Reminder email state could not be persisted.', {
            errorCode: safeErrorLabel(emailStateError),
          });
        }
        emailSent = emailResult.success;
      }

      return NextResponse.json({
        success: true,
        notificationCreated: reminderData.created === true,
        alreadyReminded: reminderData.created !== true,
        emailSent,
        emailStatus: emailSent ? 'SENT' : (reminderData.should_send_email === true ? 'FAILED' : (reminderData.email_status || 'PENDING')),
        message: reminderData.created === true
          ? (emailSent ? 'Seller reminded successfully.' : 'The seller was notified in Wayones. Email delivery is pending configuration or retry.')
          : 'The seller has already been reminded for this trade.',
      });
    }

    if (action === 'MARK_PAID') {
      const now = new Date().toISOString();

      if (!trade) {
        return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
      }

      // Ensure caller is strictly the buyer derived from the database record
      if (trade.buyer_id !== user.id) {
        return NextResponse.json({ error: 'Only the buyer can mark this trade as paid.' }, { status: 403 });
      }

      // Check current trade state before marking paid
      const rawStatus = String(trade.status || '').toLowerCase();
      const rawEscrowStatus = String(trade.escrow_status || '').toLowerCase();

      if (['completed', 'released'].includes(rawStatus) || ['completed', 'released'].includes(rawEscrowStatus)) {
        return NextResponse.json({ error: 'Cannot mark paid: trade is already completed or released.' }, { status: 400 });
      }

      if (['cancelled', 'canceled', 'expired'].includes(rawStatus) || ['cancelled', 'expired'].includes(rawEscrowStatus)) {
        return NextResponse.json({ error: `Cannot mark paid: trade is already ${rawStatus || rawEscrowStatus}.` }, { status: 400 });
      }

      if (['disputed', 'dispute'].includes(rawStatus) || rawEscrowStatus === 'disputed') {
        return NextResponse.json({ error: 'Cannot mark paid: trade is currently in dispute.' }, { status: 400 });
      }

      // 1. Read the trade's already stored payment_method
      const tradeStoredMethod = typeof trade?.payment_method === 'string' ? trade.payment_method.trim() : '';

      // 2. Fetch ad payment methods defensively across p2p_ads and ads tables
      let allowedMethods: string[] = [];
      const adId = trade?.ad_id || trade?.advertisement_id || trade?.ad_public_id || trade?.adId;
      const publicAdId = trade?.public_ad_id || trade?.ad_public_id;

      if (adId || publicAdId) {
        try {
          const rawAdRef = String(adId || publicAdId).trim();
          const isAdUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawAdRef);
          let adRecord: any = null;

          // A. Lookup in p2p_ads safely without invalid UUID syntax errors
          let p2pAdQuery = adminClient.from('p2p_ads').select('payment_methods');
          if (isAdUuid) {
            p2pAdQuery = p2pAdQuery.or(`id.eq.${rawAdRef},public_ad_id.eq.${rawAdRef}`);
          } else {
            p2pAdQuery = p2pAdQuery.eq('public_ad_id', rawAdRef);
          }
          const { data: p2pData } = await p2pAdQuery.maybeSingle();
          if (p2pData) adRecord = p2pData;

          // B. If not found in p2p_ads, check legacy public.ads
          if (!adRecord) {
            let legacyAdQuery = adminClient.from('ads').select('payment_methods');
            if (isAdUuid) {
              legacyAdQuery = legacyAdQuery.or(`id.eq.${rawAdRef},public_ad_id.eq.${rawAdRef}`);
            } else {
              legacyAdQuery = legacyAdQuery.eq('public_ad_id', rawAdRef);
            }
            const { data: legacyData } = await legacyAdQuery.maybeSingle();
            if (legacyData) adRecord = legacyData;
          }

          if (adRecord?.payment_methods) {
            if (Array.isArray(adRecord.payment_methods)) {
              allowedMethods = adRecord.payment_methods;
            } else if (typeof adRecord.payment_methods === 'string') {
              try {
                const parsed = JSON.parse(adRecord.payment_methods);
                allowedMethods = Array.isArray(parsed) ? parsed : [adRecord.payment_methods];
              } catch {
                allowedMethods = [adRecord.payment_methods];
              }
            }
          }
        } catch (adLookupErr) {
          console.warn('[actions/MARK_PAID] Notice resolving advertisement payment methods:', adLookupErr);
        }
      }

      allowedMethods = allowedMethods.filter((m: any) => typeof m === 'string' && m.trim().length > 0);

      // If ad lookup yielded no payment methods but the trade has an agreed payment_method, use that
      if (allowedMethods.length === 0 && tradeStoredMethod) {
        allowedMethods = [tradeStoredMethod];
      }

      const requestedPaymentMethod = typeof (body.paymentMethod || body.payment_method) === 'string'
        ? (body.paymentMethod || body.payment_method).trim()
        : '';

      let confirmedPaymentMethod = '';
      if (allowedMethods.length > 1) {
        if (!requestedPaymentMethod) {
          if (tradeStoredMethod && allowedMethods.some((m) => m.trim().toLowerCase() === tradeStoredMethod.toLowerCase())) {
            confirmedPaymentMethod = tradeStoredMethod;
          } else {
            return NextResponse.json({ error: 'Please select the payment method used to make payment.' }, { status: 400 });
          }
        } else {
          const matched = allowedMethods.find((m) => m.trim().toLowerCase() === requestedPaymentMethod.toLowerCase());
          if (!matched) {
            return NextResponse.json({ error: `Selected payment method "${requestedPaymentMethod}" is not supported by this trade.` }, { status: 400 });
          }
          confirmedPaymentMethod = matched;
        }
      } else if (allowedMethods.length === 1) {
        if (requestedPaymentMethod) {
          const matched = allowedMethods.find((m) => m.trim().toLowerCase() === requestedPaymentMethod.toLowerCase());
          if (!matched) {
            return NextResponse.json({ error: `Selected payment method "${requestedPaymentMethod}" is not supported by this trade.` }, { status: 400 });
          }
          confirmedPaymentMethod = matched;
        } else {
          confirmedPaymentMethod = allowedMethods[0];
        }
      } else {
        confirmedPaymentMethod = requestedPaymentMethod || tradeStoredMethod || 'Bank Transfer';
      }

      // Execute Atomic Database RPC mark_p2p_trade_paid
      const { data: rpcData, error: rpcError } = await adminClient.rpc('mark_p2p_trade_paid', {
        p_trade_id: actualTradeId,
        p_caller_id: user.id,
        p_payment_method: confirmedPaymentMethod,
      });

      if (rpcError || !rpcData || rpcData.success !== true) {
        console.error('mark_p2p_trade_paid RPC failed safely.', {
          errorCode: rpcError
            ? safeErrorLabel(rpcError)
            : safeErrorLabel({ code: typeof rpcData?.code === 'string' ? rpcData.code : 'UNKNOWN' }),
        });
        return NextResponse.json({ error: 'Failed to mark trade as paid.' }, { status: 400 });
      }

      // Also sync p2p_trades if applicable
      try {
        await adminClient
          .from('p2p_trades')
          .update({ status: 'PAID', paid_at: now, payment_method: confirmedPaymentMethod })
          .eq('id', actualTradeId);
      } catch (_) {}

      // Post official Wayones system announcement
      try {
        await insertPaxonesSystemMessage(adminClient, {
          tradeId: actualTradeId,
          type: 'MARKED_PAID',
          buyerUsername: buyerName,
          sellerUsername: sellerName
        });
      } catch (sysErr) {
        console.warn('System message insert failed safely.', { errorCode: safeErrorLabel(sysErr) });
      }

      // Notification for seller
      if (trade?.seller_id) {
        try {
          await adminClient.from('notifications').upsert({
            user_id: trade.seller_id,
            dedupe_key: `trade:${actualTradeId}:paid:${trade.seller_id}`,
            title: 'Payment Marked as Paid',
            message: `Buyer @${buyerName} has marked trade as paid. Please verify receiving account before releasing.`,
            type: 'trade_action',
            is_read: false,
            metadata: { link: `/trade/${actualTradeId}` },
            created_at: now
          }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select().maybeSingle();
        } catch (notifErr) {
          console.warn('Notification insert failed safely.', { errorCode: safeErrorLabel(notifErr) });
        }
      }

      return NextResponse.json({ success: true, message: 'Payment marked successfully.' });
    }

    if (action === 'RELEASE_ESCROW') {
      // Keep both user-editable and trusted administrator claims out of the
      // participant release path. Administrative settlement uses verified admin APIs.
      const userMetadataClaimsAdmin = user.user_metadata?.role === 'admin';
      const appMetadataClaimsAdmin = user.app_metadata?.role === 'admin';
      if (userMetadataClaimsAdmin || appMetadataClaimsAdmin) {
        return NextResponse.json({ error: 'Use the authorized admin workflow for administrative trade actions.' }, { status: 403 });
      }
      if (!trade) {
        return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
      }
      // Ensure caller is the seller; fail closed when seller identity is missing.
      if (!trade.seller_id || trade.seller_id !== user.id) {
        return NextResponse.json({ error: 'Only the seller can release escrow.' }, { status: 403 });
      }

      // A disputed trade can only be settled through the dedicated verified-admin
      // dispute workflow. Never route a participant dispute release to the service RPC.
      const rawStatus = String(trade?.status || '').toLowerCase();
      const rawEscrowStatus = String(trade?.escrow_status || '').toUpperCase();
      const isPaid = Boolean(trade?.paid_at || trade?.marked_paid_at || rawEscrowStatus === 'PAID' || ['paid', 'buyer_marked_paid', 'payment_sent'].includes(rawStatus));
      const { data: tradeDisputes, error: disputeLookupError } = await adminClient
        .from('disputes')
        .select('id, status')
        .eq('trade_id', actualTradeId)
        .limit(20);

      if (disputeLookupError) {
        console.error('[trades/actions] Unable to verify dispute state before release.', { code: disputeLookupError.code || null });
        return NextResponse.json({ error: 'Unable to verify dispute state. Please retry.' }, { status: 503 });
      }

      const isDisputed = Boolean(
        trade?.is_disputed === true ||
        rawStatus === 'disputed' ||
        rawEscrowStatus === 'DISPUTED' ||
        (tradeDisputes || []).some((dispute) => String(dispute.status || '').toLowerCase() === 'open')
      );

      if (isDisputed) {
        return NextResponse.json({
          error: 'Disputed trades must be resolved through the authorized administrator workflow.',
          code: 'TRADE_DISPUTE_REQUIRES_ADMIN_RESOLUTION',
        }, { status: 403 });
      }

      if (!isPaid) {
        return NextResponse.json({
          error: 'Escrow can only be released after the buyer marks the trade as paid.'
        }, { status: 400 });
      }

      // 2FA & Supabase AAL2 check for sensitive trade release operation
      const supabaseMfaGate = await enforceSupabaseMfaAal2(supabase as any, {
        allowWhenNoVerifiedFactors: process.env.REQUIRE_SUPABASE_MFA_AAL2 !== 'true',
        actionLabel: 'release trade escrow',
        bearerToken,
      });
      if (!supabaseMfaGate.ok) {
        return supabaseMfaGate.response;
      }

      // 2FA check for sensitive trade release operation
      const { data: sellerProfile, error: profileError } = await adminClient
        .from('profiles')
        .select('is_2fa_enabled, is_mfa_enabled, two_factor_enabled, totp_secret, two_factor_secret')
        .eq('id', user.id)
        .maybeSingle();
      if (profileError || !sellerProfile) {
        console.error('[trades/actions] Unable to verify seller security settings', { code: profileError?.code || null });
        return NextResponse.json({ error: 'Unable to verify account security settings. Please try again.' }, { status: 503 });
      }

      const is2faActive = Boolean(sellerProfile.is_2fa_enabled || sellerProfile.is_mfa_enabled || sellerProfile.two_factor_enabled);
      const secret = sellerProfile?.totp_secret || sellerProfile?.two_factor_secret;

      if (is2faActive) {
        if (!totpCode) {
          return NextResponse.json(
            { error: 'TWO_FACTOR_REQUIRED: 2FA TOTP code is required to release escrow.' },
            { status: 403 }
          );
        }
        const verification = await verifyUserTotpForSensitiveAction(
          adminClient, user.id, secret, totpCode, 'trade_release'
        );
        if (!verification.ok) {
          return NextResponse.json(
            { error: verification.error },
            {
              status: verification.status,
              headers: verification.retryAfterSeconds
                ? { 'Retry-After': String(verification.retryAfterSeconds) }
                : undefined,
            }
          );
        }
      }

      // Canonical RPC call
      if (!isProductionFundsMovementReleased()) {
        return NextResponse.json(
          {
            success: false,
            code: 'PRODUCTION_P2P_SETTLEMENT_DISABLED',
            error: 'P2P escrow reservation and settlement are disabled until production custody and on-chain screening are independently released.',
          },
          { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }

      const { data: rpcData, error: rpcError } = await adminClient.rpc('release_trade_escrow', {
        p_trade_id: actualTradeId,
        p_caller_id: user.id,
      });

      if (rpcError || !rpcData || rpcData.success !== true) {
        console.warn('[trades/actions] release_trade_escrow RPC rejected', { code: rpcError?.code || null });
        return NextResponse.json({ error: 'Escrow release was rejected. Verify the trade status and try again.' }, { status: 400 });
      }

      const coinAmount = Number(trade?.amount ?? trade?.crypto_amount ?? 0);
      const coinSymbol = (trade?.crypto ?? trade?.asset_symbol ?? 'USDT').toUpperCase();
      const now = new Date().toISOString();

      try {
        await insertPaxonesSystemMessage(adminClient, {
          tradeId: actualTradeId,
          type: 'TRADE_COMPLETED',
          sellerUsername: sellerName,
          buyerUsername: buyerName,
          coinAmount,
          coinSymbol
        });
      } catch (msgErr) {
        console.warn('System message insert failed safely.', { errorCode: safeErrorLabel(msgErr) });
      }

      if (trade?.buyer_id) {
        try {
          await adminClient.from('notifications').upsert({
            user_id: trade.buyer_id,
            dedupe_key: `trade:${actualTradeId}:released:${trade.buyer_id}`,
            title: 'Escrow Released',
            message: `@${sellerName} released ${coinAmount} ${coinSymbol} to your wallet.`,
            type: 'trade_action',
            is_read: false,
            metadata: { link: `/trade/${actualTradeId}` },
            created_at: now
          }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select().maybeSingle();
        } catch (notifErr) {
          console.warn('Notification insert failed safely.', { errorCode: safeErrorLabel(notifErr) });
        }
      }

      return NextResponse.json({ success: true, message: 'Escrow released successfully.' });
    }

    if (action === 'CANCEL_TRADE') {
      // Admin escrow refunds belong to the verified dispute-resolution workflow,
      // not the participant cancellation endpoint.
      if (user.app_metadata?.role === 'admin') {
        return NextResponse.json({ error: 'Use the authorized admin workflow for administrative trade actions.' }, { status: 403 });
      }
      if (!trade) {
        return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
      }
      if (trade.buyer_id !== user.id && trade.seller_id !== user.id) {
        return NextResponse.json({ error: 'Only trade participants can cancel this trade.' }, { status: 403 });
      }
      const now = new Date().toISOString();

      // Canonical RPC call
      if (!isProductionFundsMovementReleased()) {
        return NextResponse.json(
          {
            success: false,
            code: 'PRODUCTION_P2P_SETTLEMENT_DISABLED',
            error: 'P2P escrow reservation and settlement are disabled until production custody and on-chain screening are independently released.',
          },
          { status: 423, headers: { 'Cache-Control': 'no-store, max-age=0' } },
        );
      }

      const { data: rpcData, error: rpcError } = await adminClient.rpc('cancel_p2p_trade', {
        p_trade_id: actualTradeId,
        p_caller_id: user.id,
      });

      if (rpcError || !rpcData || rpcData.success !== true) {
        console.warn('[trades/actions] cancel_p2p_trade RPC rejected', { code: rpcError?.code || null });
        return NextResponse.json({ error: 'Trade cancellation was rejected. Verify the trade status and try again.' }, { status: 400 });
      }

      try {
        await insertPaxonesSystemMessage(adminClient, {
          tradeId: actualTradeId,
          type: 'TRADE_CANCELLED'
        });
      } catch (msgErr) {
        console.warn('System message insert failed safely.', { errorCode: safeErrorLabel(msgErr) });
      }

      await recordP2PCancellationAttribution(adminClient, {
        tradeId: actualTradeId,
        buyerId: trade.buyer_id,
        sellerId: trade.seller_id,
        callerId: user.id,
        reason: typeof body?.reason === 'string' ? body.reason : null,
      });

      const counterpartyId = user.id === trade?.buyer_id ? trade?.seller_id : trade?.buyer_id;
      if (counterpartyId) {
        try {
          await adminClient.from('notifications').upsert({
            user_id: counterpartyId,
            dedupe_key: `trade:${actualTradeId}:cancelled:${counterpartyId}`,
            title: 'Trade Cancelled',
            message: `Trade has been cancelled. Any locked escrow has been refunded to the seller.`,
            type: 'trade_action',
            is_read: false,
            metadata: { link: `/trade/${actualTradeId}` },
            created_at: now
          }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select().maybeSingle();
        } catch (notifErr) {
          console.warn('Notification insert failed safely.', { errorCode: safeErrorLabel(notifErr) });
        }
      }

      return NextResponse.json({ success: true, message: 'Trade cancelled successfully.' });
    }

    if (action === 'EXPIRE_TRADE') {
      const now = new Date().toISOString();

      if (!trade) {
        return NextResponse.json({ error: 'Trade not found.' }, { status: 404 });
      }

      // Check caller authorization: buyer, seller, or admin
      const isParticipant = user.id === trade.buyer_id || user.id === trade.seller_id;
      // Never authorize administrator actions from user-editable metadata.
      let isAdmin = false;
      if (!isParticipant) {
        const adminAuth = await verifyServerAdmin(req as any);
        isAdmin = adminAuth.authorized && adminAuth.supportAdmin !== true && adminAuth.supportReadOnly !== true;
      }

      if (!isParticipant && !isAdmin) {
        return NextResponse.json({ error: 'Unauthorized: Only trade participants or administrators can trigger trade expiration.' }, { status: 403 });
      }

      // Check terminal status
      const rawStatus = String(trade.status || '').toLowerCase();
      const rawEscrowStatus = String(trade.escrow_status || '').toUpperCase();

      if (
        ['completed', 'released', 'cancelled', 'expired'].includes(rawStatus) ||
        ['COMPLETED', 'RELEASED', 'CANCELLED', 'EXPIRED'].includes(rawEscrowStatus) ||
        trade.cancelled_at ||
        trade.released_at ||
        trade.completed_at ||
        trade.expired_at
      ) {
        return NextResponse.json({ error: `Cannot expire trade: Trade is already in terminal '${rawStatus || rawEscrowStatus}' state.` }, { status: 400 });
      }

      // Check paid or disputed guard
      const isPaid = Boolean(
        trade.paid_at ||
        trade.marked_paid_at ||
        rawEscrowStatus === 'PAID' ||
        ['paid', 'buyer_marked_paid', 'payment_sent'].includes(rawStatus)
      );
      const isDisputed = Boolean(rawStatus === 'disputed' || rawEscrowStatus === 'DISPUTED' || trade.is_disputed);

      if (isPaid) {
        return NextResponse.json({ error: 'Cannot expire trade: Payment has already been marked by the buyer.' }, { status: 400 });
      }

      if (isDisputed) {
        return NextResponse.json({ error: 'Cannot expire trade: A dispute is active on this trade.' }, { status: 400 });
      }

      // Check expiration timestamp
      if (!trade.expires_at || new Date(trade.expires_at).getTime() > Date.now()) {
        return NextResponse.json({ error: 'Trade payment window has not expired yet.' }, { status: 400 });
      }

      // Fail closed: the current expiry RPC credits several wallet mirrors,
      // has no internal expiry-timestamp check, and its migration grants EXECUTE
      // to authenticated users. Do not invoke it until one canonical atomic,
      // authorization-checked refund-and-expire RPC is verified in staging.
      return NextResponse.json(
        {
          success: false,
          error: 'Trade expiry is temporarily unavailable until atomic escrow refund accounting and RPC permissions are verified.',
          code: 'TRADE_EXPIRY_ACCOUNTING_UNVERIFIED',
        },
        { status: 503 },
      );

      // Legacy RPC call retained below for audit reference; unreachable while guarded.
      const { data: rpcData, error: rpcError } = await adminClient.rpc('expire_p2p_trade', {
        p_trade_id: actualTradeId,
      });

      if (rpcError || !rpcData || rpcData.success !== true) {
        console.error('expire_p2p_trade RPC failed safely.', {
          errorCode: rpcError
            ? safeErrorLabel(rpcError)
            : safeErrorLabel({ code: typeof rpcData?.code === 'string' ? rpcData.code : 'UNKNOWN' }),
        });
        return NextResponse.json({ error: 'Failed to expire trade.' }, { status: 409 });
      }

      try {
        await insertPaxonesSystemMessage(adminClient, {
          tradeId: actualTradeId,
          type: 'TRADE_EXPIRED',
        });
      } catch (msgErr) {
        console.warn('System message insert failed safely.', { errorCode: safeErrorLabel(msgErr) });
      }

      const participantIds = [trade.buyer_id, trade.seller_id].filter(Boolean);
      for (const pid of participantIds) {
        try {
          await adminClient.from('notifications').upsert({
            user_id: pid,
            dedupe_key: `trade:${actualTradeId}:expired:${pid}`,
            title: 'Trade Expired',
            message: 'Trade payment window expired. Any locked escrow deposit has been refunded to the seller.',
            type: 'trade_action',
            is_read: false,
            metadata: { link: `/trade/${actualTradeId}` },
            created_at: now,
          }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true }).select().maybeSingle();
        } catch (_) {}
      }

      return NextResponse.json({ success: true, message: 'Trade expired successfully.' });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (err: unknown) {
    console.error('Trade action handler failed safely.', { errorCode: safeErrorLabel(err) });
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
