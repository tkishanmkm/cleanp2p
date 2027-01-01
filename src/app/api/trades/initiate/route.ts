import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { generateTradeId } from '@/lib/id-generator';
import { sendNewTradeNotificationEmail } from '@/lib/email/tradeEmailService';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { hasPendingWithdrawalApproval } from '@/lib/withdrawal-security';
import { checkAdOwnerAvailability } from '@/lib/ad-owner-availability';
import { checkNewTradeEligibility } from '@/lib/account-action-guard';
import { validateAdFiatLimits } from '@/lib/trade-ad-limits';
import { formatStrictDecimalAmount, parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { getSupabaseAdminClient } from '@/utils/supabase/server';
import { checkUserP2PTradeCreationGuard, mapP2PRpcErrorToHttp } from '@/lib/p2p-safety/p2p-policy';
import { checkP2PAdBuyerEligibility } from '@/lib/p2p-ad-buyer-eligibility';

export const dynamic = 'force-dynamic';

function isValidUUID(str: any): boolean {
  if (!str || typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

export async function POST(req: Request) {
  try {
    let supabase = await createClient();
    const authHeader = req.headers.get('Authorization');
    if (authHeader !== null && !/^Bearer\s+\S+$/i.test(authHeader)) {
      return NextResponse.json({ error: 'Unauthorized. A valid Bearer token is required.' }, { status: 401 });
    }
    if (authHeader !== null) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (!token || !supabaseUrl || !supabaseAnonKey) {
        return NextResponse.json({ error: 'Authentication service is not configured.' }, { status: 503 });
      }
      supabase = createSupabaseClient(
        supabaseUrl,
        supabaseAnonKey,
        { global: { headers: { Authorization: `Bearer ${token}` } } }
      );
    }
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please sign in.' },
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
      return NextResponse.json({
        error: 'Your previous withdrawal is awaiting administrator approval. You cannot initiate new P2P trades until it is approved or rejected.',
        code: 'WITHDRAWAL_APPROVAL_PENDING',
      }, { status: 403 });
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

    const rawAdId = body.adId ?? body.ad_id;
    const cleanAdId = typeof rawAdId === 'string' ? rawAdId.trim().replace(/^#/, '') : '';
    const rawFiat = body.fiatAmount ?? body.fiat_amount;
    const rawCrypto = body.cryptoAmount ?? body.crypto_amount;
    const customPaymentMethod = body.paymentMethod || body.payment_method;
    const tradeRef = body.tradeRef || body.trade_ref || generateTradeId();
    const rawIdempotencyKey =
      body.idempotencyKey ??
      body.idempotency_key ??
      req.headers.get('x-idempotency-key') ??
      req.headers.get('idempotency-key') ??
      '';
    const idempotencyKey = typeof rawIdempotencyKey === 'string' ? rawIdempotencyKey.trim() : '';

    if (!idempotencyKey) {
      return NextResponse.json({
        error: 'Idempotency key is required to initiate a trade.',
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      }, { status: 400 });
    }
    if (idempotencyKey.length > 128 || !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: 'Invalid idempotency key format.', code: 'INVALID_IDEMPOTENCY_KEY' }, { status: 400 });
    }
    if (typeof tradeRef !== 'string' || tradeRef.length > 128) {
      return NextResponse.json({ error: 'Trade reference is invalid.' }, { status: 400 });
    }
    // The idempotency key and trade reference are validated above.

    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(cleanAdId)) {
      return NextResponse.json({ error: 'Advertisement identifier is invalid.', code: 'INVALID_ADVERTISEMENT_ID' }, { status: 400 });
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
    const buyerAdEligibility = await checkP2PAdBuyerEligibility(user.id, ad);
    if (!buyerAdEligibility.allowed) {
      return NextResponse.json({ error: buyerAdEligibility.message, code: buyerAdEligibility.code }, { status: buyerAdEligibility.statusCode });
    }

    // 3. Resolve numerical amounts with exact precision
    // Pricing is authoritative on the server; never accept a client-supplied rate.
    const rawPrice = ad.fixed_rate ?? ad.price;
    const unitPrice = Number(rawPrice);
    if (!rawPrice || isNaN(unitPrice) || unitPrice <= 0) {
      return NextResponse.json(
        { error: 'Advertisement unit price is invalid or market price is unavailable.' },
        { status: 400 }
      );
    }
    const hasRawCrypto = rawCrypto !== undefined && rawCrypto !== null && rawCrypto !== '';
    const hasRawFiat = rawFiat !== undefined && rawFiat !== null && rawFiat !== '';
    const parsedCrypto = hasRawCrypto
      ? parseStrictDecimalAmount(rawCrypto, { maxDecimals: 8, maxIntegerDigits: 18 })
      : null;
    const parsedFiat = hasRawFiat
      ? parseStrictDecimalAmount(rawFiat, { maxDecimals: 2, maxIntegerDigits: 18 })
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
    let cryptoDecimal = parsedCrypto?.decimal ?? formatStrictDecimalAmount(calculatedCrypto, 8);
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

    // Enforce the stored advertisement's fiat limits consistently with other entry points.
    const limitError = validateAdFiatLimits(ad, numericFiat);
    if (limitError) return NextResponse.json({ error: limitError }, { status: 400 });

    // 4. Resolve Payment Method & Currency
    let rawPaymentMethods: any[] = [];
    if (Array.isArray(ad.payment_methods)) {
      rawPaymentMethods = ad.payment_methods;
    } else if (typeof ad.payment_methods === 'string') {
      try {
        const parsed = JSON.parse(ad.payment_methods);
        rawPaymentMethods = Array.isArray(parsed) ? parsed : [ad.payment_methods];
      } catch {
        rawPaymentMethods = [ad.payment_methods];
      }
    } else if (ad.payment_method) {
      rawPaymentMethods = [ad.payment_method];
    }

    const paymentMethods: string[] = rawPaymentMethods.filter((m: any) => typeof m === 'string' && m.trim().length > 0);
    if (paymentMethods.length === 0) {
      return NextResponse.json({ error: 'This advertisement has no valid payment method configured.' }, { status: 400 });
    }

    let resolvedPaymentMethod = '';
    const trimmedCustom = typeof customPaymentMethod === 'string' ? customPaymentMethod.trim() : '';

    if (paymentMethods.length > 1) {
      if (!trimmedCustom) {
        return NextResponse.json({ error: 'Please select a payment method for this advertisement.' }, { status: 400 });
      }
      const matched = paymentMethods.find((m) => m.trim().toLowerCase() === trimmedCustom.toLowerCase());
      if (!matched) {
        return NextResponse.json({ error: `Selected payment method "${trimmedCustom}" is not supported by this advertisement.` }, { status: 400 });
      }
      resolvedPaymentMethod = matched;
    } else if (paymentMethods.length === 1) {
      if (trimmedCustom) {
        const matched = paymentMethods.find((m) => m.trim().toLowerCase() === trimmedCustom.toLowerCase());
        if (!matched) {
          return NextResponse.json({ error: `Selected payment method "${trimmedCustom}" is not supported by this advertisement.` }, { status: 400 });
        }
        resolvedPaymentMethod = matched;
      } else {
        resolvedPaymentMethod = paymentMethods[0];
      }
    } else {
      return NextResponse.json({ error: 'This advertisement has no valid payment method configured.' }, { status: 400 });
    }

    // Fiat currency also comes from the stored advertisement, not request input.
    const resolvedFiatCurrency = ad.fiat_currency || ad.fiat || 'USD';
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

    // 5. Call Canonical Atomic Database RPC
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
      p_trade_ref: tradeRef,
      p_idempotency_key: idempotencyKey,
      p_caller_id: user.id,
    });

    if (rpcError) {
      // Keep database details in server logs only; never expose SQL/RPC messages to clients.
      console.error('[trades/initiate] Escrow RPC failed:', { code: rpcError.code || 'UNKNOWN' });
      const mapped = mapP2PRpcErrorToHttp(rpcError);
      return NextResponse.json(
        {
          success: false,
          code: mapped.code,
          error: mapped.message,
        },
        { status: mapped.status }
      );
    }

    if (!rpcResult || rpcResult.success !== true) {
      console.error('[trades/initiate] Escrow RPC did not return explicit success.');
      return NextResponse.json(
        {
          success: false,
          code: 'ESCROW_FAILED',
          error: 'Unable to confirm trade initiation. Check your trade list before retrying.',
        },
        { status: 502 }
      );
    }

    const tradeId = typeof rpcResult.trade_id === 'string' ? rpcResult.trade_id : '';
    const publicId = typeof rpcResult.public_id === 'string' && rpcResult.public_id.trim()
      ? rpcResult.public_id
      : tradeRef;
    const sellerId = typeof rpcResult.seller_id === 'string' ? rpcResult.seller_id : '';
    const buyerId = typeof rpcResult.buyer_id === 'string' ? rpcResult.buyer_id : '';
    const adType = String(ad.type || ad.ad_type || 'SELL').trim().toUpperCase();
    const expectedBuyerId = adType === 'BUY' ? String(ad.user_id || '') : user.id;
    const expectedSellerId = adType === 'BUY' ? user.id : String(ad.user_id || '');
    const responseCryptoAmount = Number(rpcResult.crypto_amount);
    const responseFiatAmount = Number(rpcResult.fiat_amount);
    const responseMatchesRequest =
      Number.isFinite(responseCryptoAmount) && responseCryptoAmount > 0 &&
      Number.isFinite(responseFiatAmount) && responseFiatAmount > 0 &&
      responseCryptoAmount === calculatedCrypto && responseFiatAmount === numericFiat;

    if (
      !isValidUUID(tradeId) ||
      !publicId ||
      !expectedBuyerId ||
      !expectedSellerId ||
      buyerId !== expectedBuyerId ||
      sellerId !== expectedSellerId ||
      buyerId === sellerId ||
      !responseMatchesRequest
    ) {
      console.error('[trades/initiate] Escrow RPC returned an invalid trade payload.');
      return NextResponse.json(
        {
          success: false,
          code: 'ESCROW_RESPONSE_INVALID',
          error: 'Unable to confirm trade initiation. Check your trade list before retrying.',
        },
        { status: 502 }
      );
    }

    // Send Email Notification to Seller (Non-blocking & Duplicate-Protected)
    if (!rpcResult.message?.includes('idempotent replay') && sellerId) {
      try {
        void sendNewTradeNotificationEmail({
          tradeId: String(tradeId),
          publicId: String(publicId),
          sellerId: String(sellerId),
          buyerId: String(buyerId),
          cryptoAmount: calculatedCrypto,
          fiatAmount: numericFiat,
          fiatCurrency: resolvedFiatCurrency,
          asset: String(rpcResult.asset || ad.crypto || 'USDT'),
          price: unitPrice,
          paymentMethod: resolvedPaymentMethod,
          status: 'pending',
          createdAt: new Date().toISOString(),
        }).catch((emailErr) => {
          console.error('[Trades/Initiate] Email notification failure notice:', emailErr);
        });
      } catch (emailTriggerErr) {
        console.error('[Trades/Initiate] Email trigger notice:', emailTriggerErr);
      }
    }

    return NextResponse.json({
      success: true,
      tradeId: tradeId,
      id: tradeId,
      publicId: publicId,
      message: 'Trade initiated successfully. Escrow locked.',
      data: rpcResult,
      trade: rpcResult,
    });
  } catch (err: any) {
    console.error('Error initiating trade:', { name: err?.name || 'Error' });
    return NextResponse.json(
      { success: false, error: 'Unable to initiate trade right now.' },
      { status: 500 }
    );
  }
}
