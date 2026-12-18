import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { createClient } from '@/utils/supabase/server';
import { NextRequest, NextResponse } from 'next/server';
import { generateTradeId } from '@/lib/id-generator';
import { sendNewTradeNotificationEmail } from '@/lib/email/tradeEmailService';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { hasPendingWithdrawalApproval } from '@/lib/withdrawal-security';
import { isTier2User } from '@/lib/kyc';
import { checkAdOwnerAvailability } from '@/lib/ad-owner-availability';
import { checkNewTradeEligibility } from '@/lib/account-action-guard';
import { validateAdFiatLimits } from '@/lib/trade-ad-limits';
import { formatStrictDecimalAmount, parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { getSupabaseAdminClient } from '@/utils/supabase/server';
import { checkUserP2PTradeCreationGuard, mapP2PRpcErrorToHttp } from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

function isValidUUID(str: any): boolean {
  if (!str || typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Please sign in to initiate a trade.' },
        { status: 401 }
      );
    }

    const rateLimited = await enforceApiRateLimit(req, {
      scope: 'p2p:trades_create',
      userId: user.id,
      maxRequests: 20,
      windowSeconds: 300,
    });
    if (rateLimited) return rateLimited;

    const eligibility = await checkNewTradeEligibility(user.id);
    if (!eligibility.allowed) {
      return NextResponse.json({ error: eligibility.message, code: eligibility.code }, { status: eligibility.statusCode });
    }

    // Pending Withdrawal Approval Lockout Check
    const isWithdrawalPending = await hasPendingWithdrawalApproval(user.id);
    if (isWithdrawalPending) {
      return NextResponse.json(
        {
          error: 'Your previous withdrawal is awaiting administrator approval. You cannot initiate new P2P trades until it is approved or rejected.',
          code: 'WITHDRAWAL_APPROVAL_PENDING',
        },
        { status: 403 }
      );
    }

    // Platform Guard Check
    try {
      await assertPlatformControlAllowed('trade', { userId: user.id });
    } catch (guardErr: any) {
      return NextResponse.json(
        { error: guardErr.message || 'Trading is temporarily disabled.', code: guardErr.code || 'PLATFORM_TRADING_DISABLED' },
        { status: guardErr.statusCode || 403 }
      );
    }

    const contentLength = Number(req.headers.get('content-length') || 0);
    if (Number.isFinite(contentLength) && contentLength > 16 * 1024) {
      return NextResponse.json({ error: 'Trade request is too large.' }, { status: 413 });
    }

    let body: any;
    try {
      const boundedJsonBody = await readBoundedJsonObject(req, 16 * 1024);
    if (!boundedJsonBody.ok) {
      return NextResponse.json({ error: boundedJsonBody.error }, { status: boundedJsonBody.status });
    }
    body = boundedJsonBody.data;
    } catch {
      return NextResponse.json({ error: 'Request body must be valid JSON.' }, { status: 400 });
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Request body must be a JSON object.' }, { status: 400 });
    }
    const {
      ad_id,
      fiat_amount,
      crypto_amount,
      payment_method,
      trade_ref,
      idempotency_key,
    } = body;

    const rawIdempotencyKey =
      idempotency_key ??
      body.idempotencyKey ??
      req.headers.get('x-idempotency-key') ??
      req.headers.get('idempotency-key') ??
      '';
    const idempotencyKey = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';

    if (!idempotencyKey) {
      return NextResponse.json({ error: 'Idempotency key is required to create a trade.', code: 'IDEMPOTENCY_KEY_REQUIRED' }, { status: 400 });
    }
    if (idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: 'Invalid idempotency key format.', code: 'INVALID_IDEMPOTENCY_KEY' }, { status: 400 });
    }

    const cleanAdId = typeof ad_id === 'string' ? ad_id.trim().replace(/^#/, '') : '';
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(cleanAdId)) {
      return NextResponse.json({ error: 'Advertisement identifier is invalid.', code: 'INVALID_ADVERTISEMENT_ID' }, { status: 400 });
    }
    if (trade_ref !== undefined && trade_ref !== null &&
        (typeof trade_ref !== 'string' || trade_ref.trim().length === 0 ||
         trade_ref.trim().length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trade_ref.trim()))) {
      return NextResponse.json({ error: 'Trade reference is invalid.', code: 'INVALID_TRADE_REFERENCE' }, { status: 400 });
    }

    const isIdUUID = isValidUUID(cleanAdId);

    // Resolve canonical ads first. The p2p_ads row is only a mirror and its
    // UUID is independently generated; it must never be passed to escrow.
    let ad: any = null;
    for (const column of ['id', 'public_ad_id', 'public_id'] as const) {
      const { data, error } = await supabase
        .from('ads')
        .select('*')
        .eq(column, cleanAdId)
        .maybeSingle();
      if (error) {
        console.error('[Trade Creation] Canonical advertisement lookup failed:', error.code || 'UNKNOWN');
        return NextResponse.json(
          { error: 'Advertisement details are temporarily unavailable. Please retry.', code: 'ADVERTISEMENT_LOOKUP_UNAVAILABLE' },
          { status: 503 }
        );
      }
      if (data) {
        ad = data;
        break;
      }
    }

    // Older marketplace links can contain the mirror UUID. Resolve only its
    // stable public_ad_id, then fetch the authoritative ads row by that key.
    if (!ad) {
      let mirrorQuery = supabase.from('p2p_ads').select('public_ad_id');
      mirrorQuery = isIdUUID
        ? mirrorQuery.eq('id', cleanAdId)
        : mirrorQuery.eq('public_ad_id', cleanAdId);
      const { data: mirror, error: mirrorError } = await mirrorQuery.maybeSingle();

      if (mirrorError) {
        console.error('[Trade Creation] Advertisement mirror lookup failed:', mirrorError.code || 'UNKNOWN');
        return NextResponse.json(
          { error: 'Advertisement details are temporarily unavailable. Please retry.', code: 'ADVERTISEMENT_LOOKUP_UNAVAILABLE' },
          { status: 503 }
        );
      }

      if (mirror?.public_ad_id) {
        const { data: linkedAd, error: linkedAdError } = await supabase
          .from('ads')
          .select('*')
          .eq('public_ad_id', mirror.public_ad_id)
          .maybeSingle();
        if (linkedAdError) {
          console.error('[Trade Creation] Linked canonical advertisement lookup failed:', linkedAdError.code || 'UNKNOWN');
          return NextResponse.json(
            { error: 'Advertisement details are temporarily unavailable. Please retry.', code: 'ADVERTISEMENT_LOOKUP_UNAVAILABLE' },
            { status: 503 }
          );
        }
        ad = linkedAd;
      }
    }

    if (!ad) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

    // 2. Prevent trading with own ad
    if (ad.user_id === user.id) {
      return NextResponse.json(
        { error: 'You cannot trade with your own advertisement.' },
        { status: 400 }
      );
    }

    // 3. Resolve numerical values and authoritative parameters
    // Pricing is authoritative on the stored advertisement, never client input.
    const rawPrice = ad.fixed_rate ?? ad.price;
    const unitPrice = Number(rawPrice);
    if (!rawPrice || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      return NextResponse.json(
        { error: 'Advertisement unit price is invalid or market price is unavailable.' },
        { status: 400 }
      );
    }
    const hasRawCrypto = crypto_amount !== undefined && crypto_amount !== null && crypto_amount !== '';
    const hasRawFiat = fiat_amount !== undefined && fiat_amount !== null && fiat_amount !== '';
    const parsedCrypto = hasRawCrypto
      ? parseStrictDecimalAmount(crypto_amount, { maxDecimals: 8, maxIntegerDigits: 18 })
      : null;
    const parsedFiat = hasRawFiat
      ? parseStrictDecimalAmount(fiat_amount, { maxDecimals: 2, maxIntegerDigits: 18 })
      : null;

    if ((hasRawCrypto && !parsedCrypto) || (hasRawFiat && !parsedFiat)) {
      return NextResponse.json({
        error: 'Crypto amounts must be positive decimal strings with at most 8 fractional digits; fiat amounts must have at most 2.',
        code: 'INVALID_AMOUNT_PRECISION',
      }, { status: 400 });
    }

    if (!parsedCrypto && !parsedFiat) {
      return NextResponse.json({ error: 'A valid crypto or fiat amount is required.' }, { status: 400 });
    }

    let calculatedCrypto = parsedCrypto?.value ?? (parsedFiat!.value / unitPrice);
    const cryptoDecimal = parsedCrypto?.decimal ?? formatStrictDecimalAmount(calculatedCrypto, 8);
    if (!cryptoDecimal) {
      return NextResponse.json({ error: 'Crypto amount is outside the supported precision range.' }, { status: 400 });
    }
    calculatedCrypto = Number(cryptoDecimal);

    const numericFiat = Number((calculatedCrypto * unitPrice).toFixed(2));
    const fiatDecimal = formatStrictDecimalAmount(numericFiat, 2);
    if (!fiatDecimal || !Number.isFinite(calculatedCrypto) || calculatedCrypto <= 0 ||
        !Number.isFinite(numericFiat) || numericFiat <= 0) {
      return NextResponse.json({ error: 'Trade amount is outside the supported numeric range.' }, { status: 400 });
    }

    // 4. Verify the stored advertisement's min/max limits using the shared validator.
    const limitError = validateAdFiatLimits(ad, numericFiat);
    if (limitError) return NextResponse.json({ error: limitError }, { status: 400 });

    // 5. Verify Trader Requirements (Full name & KYC)
    const { data: buyerProfile, error: buyerProfileError } = await supabase
      .from('profiles')
      .select('full_name, display_name, kyc_status')
      .eq('id', user.id)
      .maybeSingle();

    if (buyerProfileError) {
      console.error('[Trade Creation] Buyer profile eligibility lookup failed:', buyerProfileError.code || 'UNKNOWN');
      return NextResponse.json(
        { error: 'Unable to verify the buyer profile requirements. Please try again.', code: 'BUYER_PROFILE_UNAVAILABLE' },
        { status: 503 }
      );
    }

    const hasFullName = Boolean(
      buyerProfile?.full_name?.trim() ||
      buyerProfile?.display_name?.trim() ||
      user.user_metadata?.full_name?.trim() ||
      user.user_metadata?.name?.trim()
    );
    const isKycVerified = isTier2User(buyerProfile);

    if (ad.require_full_name_verified && !hasFullName) {
      return NextResponse.json(
        { error: 'This trade requires you to have a verified full legal name on your profile.' },
        { status: 403 }
      );
    }

    if (ad.require_verified_users && !isKycVerified) {
      return NextResponse.json(
        { error: 'This trade requires completed identity (KYC) verification.' },
        { status: 403 }
      );
    }

    // Cumulative Tier 1 BUY volume and USD conversion are enforced transactionally by the escrow RPC.
    // Do not repeat them here using client-side FX snapshots or both sides of historical trades.

    // 7. Resolve Payment Method & Currency
    let rawPaymentMethods: unknown[] = [];
    if (Array.isArray(ad.payment_methods)) {
      rawPaymentMethods = ad.payment_methods;
    } else if (typeof ad.payment_methods === 'string') {
      try {
        const parsed = JSON.parse(ad.payment_methods);
        rawPaymentMethods = Array.isArray(parsed) ? parsed : [ad.payment_methods];
      } catch {
        rawPaymentMethods = [ad.payment_methods];
      }
    } else if (typeof ad.payment_method === 'string') {
      rawPaymentMethods = [ad.payment_method];
    }
    const paymentMethods = rawPaymentMethods.filter(
      (method): method is string => typeof method === 'string' && method.trim().length > 0
    );
    const requestedPaymentMethod = typeof payment_method === 'string' ? payment_method.trim() : '';
    if (paymentMethods.length === 0) {
      return NextResponse.json({ error: 'This advertisement has no valid payment method configured.' }, { status: 400 });
    }
    const matchedPaymentMethod = requestedPaymentMethod
      ? paymentMethods.find((method) => method.trim().toLowerCase() === requestedPaymentMethod.toLowerCase())
      : paymentMethods.length === 1 ? paymentMethods[0] : undefined;
    if (!matchedPaymentMethod) {
      return NextResponse.json({ error: 'Select a payment method supported by this advertisement.' }, { status: 400 });
    }
    const resolvedPaymentMethod = matchedPaymentMethod;
    // Fiat currency is also canonicalized from the stored advertisement.
    const resolvedFiatCurrency = ad.fiat_currency || ad.fiat || 'USD';
    const shortRef = typeof trade_ref === 'string' && trade_ref.trim() ? trade_ref.trim() : generateTradeId();
    const adIdentifier = String(ad.id || ad.public_ad_id || cleanAdId);
    const adDirection = String(ad.trade_type || ad.ad_type || ad.type || 'SELL').trim().toUpperCase();
    const callerRole: 'buyer' | 'seller' = adDirection === 'BUY' ? 'seller' : 'buyer';
    const p2pGuard = await checkUserP2PTradeCreationGuard(
      getSupabaseAdminClient(),
      user.id,
      callerRole,
      idempotencyKey,
    );
    if (!p2pGuard.allowed) {
      return NextResponse.json(
        {
          success: false,
          code: p2pGuard.code,
          error: p2pGuard.message,
          capacity: p2pGuard.capacity,
          restriction: p2pGuard.restriction,
        },
        { status: p2pGuard.statusCode },
      );
    }

    const availabilityResponse = await checkAdOwnerAvailability(supabase, adIdentifier, idempotencyKey);
    if (availabilityResponse) return availabilityResponse;

    // 8. Execute Atomic Escrow Lock & Trade Creation via Canonical Database RPC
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

    const { data: rpcResult, error: rpcError } = await supabase.rpc('initiate_trade_with_escrow', {
      p_ad_id: adIdentifier,
      p_crypto_amount: cryptoDecimal,
      p_fiat_amount: fiatDecimal,
      p_fiat_currency: resolvedFiatCurrency,
      p_price: unitPrice,
      p_payment_method: resolvedPaymentMethod,
      p_trade_ref: shortRef,
      p_idempotency_key: idempotencyKey,
      p_caller_id: user.id,
    });

    if (rpcError) {
      console.error('[Trade Creation] Escrow RPC failed:', { code: rpcError.code || 'UNKNOWN' });
      const mapped = mapP2PRpcErrorToHttp(rpcError);
      return NextResponse.json(
        { error: mapped.message, code: mapped.code },
        { status: mapped.status }
      );
    }

    if (!rpcResult || rpcResult.success !== true) {
      console.error('[Trade Creation] Escrow RPC did not return explicit success.');
      return NextResponse.json(
        { error: 'Unable to confirm trade initiation. Check your trade list before retrying.', code: 'ESCROW_FAILED' },
        { status: 502 }
      );
    }

    const tradeId = typeof rpcResult.trade_id === 'string' ? rpcResult.trade_id : '';
    const publicId = typeof rpcResult.public_id === 'string' && rpcResult.public_id.trim() ? rpcResult.public_id : shortRef;
    const sellerId = typeof rpcResult.seller_id === 'string' ? rpcResult.seller_id : '';
    const buyerId = typeof rpcResult.buyer_id === 'string' ? rpcResult.buyer_id : '';
    const adType = String(ad.type || ad.ad_type || 'SELL').trim().toUpperCase();
    const expectedBuyerId = adType === 'BUY' ? String(ad.user_id || '') : user.id;
    const expectedSellerId = adType === 'BUY' ? user.id : String(ad.user_id || '');
    const responseCryptoAmount = Number(rpcResult.crypto_amount);
    const responseFiatAmount = Number(rpcResult.fiat_amount);
    if (
      !isValidUUID(tradeId) || !publicId || !expectedBuyerId || !expectedSellerId ||
      buyerId !== expectedBuyerId || sellerId !== expectedSellerId || buyerId === sellerId ||
      !Number.isFinite(responseCryptoAmount) || responseCryptoAmount !== calculatedCrypto ||
      !Number.isFinite(responseFiatAmount) || responseFiatAmount !== numericFiat
    ) {
      console.error('[Trade Creation] Escrow RPC returned an invalid trade payload.');
      return NextResponse.json(
        { error: 'Unable to confirm trade initiation. Check your trade list before retrying.', code: 'ESCROW_RESPONSE_INVALID' },
        { status: 502 }
      );
    }
    const nowIso = new Date().toISOString();

    // 9. Send Auto-Reply Message if configured
    try {
      const autoReplyText = ad.auto_reply?.trim();
      let sellerAutoReply = autoReplyText;
      let sellerUsername = 'Trader';

      const { data: sellerProf, error: sellerProfileError } = await supabase
        .from('public_profiles')
        .select('username')
        .eq('id', sellerId)
        .maybeSingle();

      if (sellerProfileError) {
        console.warn('[Trade Creation] Public seller username lookup failed:', sellerProfileError.code || 'UNKNOWN');
      } else if (sellerProf?.username) {
        sellerUsername = sellerProf.username;
      }

      // Auto-reply is sourced from the advertisement itself. The deployed
      // profiles table has no auto_reply_message column.

      if (sellerAutoReply && sellerAutoReply.length > 0) {
        await supabase.from('trade_messages').insert({
          trade_id: tradeId,
          sender_id: sellerId,
          sender_username: sellerUsername,
          message: sellerAutoReply,
          visibility: 'all',
          created_at: nowIso,
        });
      }
    } catch (autoReplyErr) {
      console.warn('Auto-reply message creation notice:', autoReplyErr);
    }

    // 10. Send Activity Center & Trade Request Notifications
    try {
      const formattedCoin = (rpcResult.asset || ad.crypto || 'USDT').toUpperCase();
      const tradeLink = `/trade/${publicId || tradeId}`;

      // Prevent duplicate trade-created notifications on retry
      const { data: existingNotifs } = await supabase
        .from('notifications')
        .select('id, user_id')
        .eq('metadata->>link', tradeLink)
        .eq('type', 'trade_initiated')
        .limit(2);

      const notifiedUsers = new Set((existingNotifs || []).map((n: any) => n.user_id));

      if (sellerId && !notifiedUsers.has(sellerId)) {
        await supabase.from('notifications').upsert({
          user_id: sellerId,
          dedupe_key: `trade:${tradeId}:initiated:${sellerId}`,
          title: 'Trade Request Initiated',
          message: `New trade request #${publicId} opened: ${calculatedCrypto.toFixed(4)} ${formattedCoin} for ${numericFiat.toFixed(2)} ${resolvedFiatCurrency}.`,
          type: 'trade_initiated',
          is_read: false,
          read: false,
          metadata: { link: tradeLink },
          created_at: nowIso,
        }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true });
      }
      if (buyerId && buyerId !== sellerId && !notifiedUsers.has(buyerId)) {
        await supabase.from('notifications').upsert({
          user_id: buyerId,
          dedupe_key: `trade:${tradeId}:initiated:${buyerId}`,
          title: 'Trade Request Initiated',
          message: `Trade #${publicId} opened successfully. Awaiting payment/escrow confirmation.`,
          type: 'trade_initiated',
          is_read: false,
          read: false,
          metadata: { link: tradeLink },
          created_at: nowIso,
        }, { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true });
      }
    } catch (notifErr) {
      console.warn('Trade notification creation notice:', notifErr);
    }

    // 11. Send Email Notification to Seller (Non-blocking & Duplicate-Protected)
    if (!rpcResult.message?.includes('idempotent replay') && sellerId) {
      try {
        void sendNewTradeNotificationEmail({
          tradeId: String(tradeId),
          publicId: String(publicId),
          sellerId: String(sellerId),
          buyerId: String(buyerId || user.id),
          cryptoAmount: calculatedCrypto,
          fiatAmount: numericFiat,
          fiatCurrency: resolvedFiatCurrency,
          asset: String(rpcResult.asset || ad.crypto || 'USDT'),
          price: unitPrice,
          paymentMethod: resolvedPaymentMethod,
          status: 'pending',
          createdAt: nowIso,
        }).catch((emailErr) => {
          console.error('[Trade Creation] Email notification failure notice:', emailErr);
        });
      } catch (emailTriggerErr) {
        console.error('[Trade Creation] Email trigger notice:', emailTriggerErr);
      }
    }

    return NextResponse.json({
      success: true,
      trade_id: tradeId,
      id: tradeId,
      public_id: publicId,
      trade: rpcResult,
    });
  } catch (err: any) {
    console.error('Error creating trade:', { name: err?.name || 'Error' });
    return NextResponse.json(
      { error: 'Failed to initiate trade.' },
      { status: 500 }
    );
  }
}
