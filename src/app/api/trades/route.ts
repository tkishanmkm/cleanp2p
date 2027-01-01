import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/utils/supabase/server';
import { generateTradeId } from '@/lib/id-generator';
import { sendNewTradeNotificationEmail } from '@/lib/email/tradeEmailService';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { hasPendingWithdrawalApproval } from '@/lib/withdrawal-security';
import { checkAdOwnerAvailability } from '@/lib/ad-owner-availability';
import { formatStrictDecimalAmount, parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { checkNewTradeEligibility } from '@/lib/account-action-guard';
import { validateAdFiatLimits } from '@/lib/trade-ad-limits';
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

export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const searchParams = req.nextUrl.searchParams;
    const statusFilter = searchParams.get('status');

    let query = supabase
      .from('trades')
      .select('*')
      .or(`buyer_id.eq.${user.id},seller_id.eq.${user.id}`)
      .order('created_at', { ascending: false })
      .limit(20);

    if (statusFilter) {
      const statuses = statusFilter.split(',').map((s) => s.trim().toLowerCase());
      const expandedStatuses = new Set<string>();
      for (const s of statuses) {
        expandedStatuses.add(s);
        expandedStatuses.add(s.toUpperCase());
      }
      query = query.in('status', Array.from(expandedStatuses));
    }

    const { data: trades, error } = await query;

    if (error) {
      console.error('Error fetching trades in GET /api/trades:', { code: error.code || 'UNKNOWN' });
      return NextResponse.json({ error: 'Unable to load your trades right now.' }, { status: 500 });
    }

    // Return only fields needed by participant trade-list views; do not expose
    // internal accounting, dispute, moderation, or operational columns by default.
    const publicTradeFields = [
      'id', 'trade_id', 'public_id', 'ad_id', 'buyer_id', 'seller_id',
      'status', 'escrow_status', 'is_disputed', 'created_at', 'expires_at',
      'completed_at', 'released_at', 'cancelled_at', 'expired_at', 'paid_at',
      'marked_paid_at', 'payment_window_minutes', 'payment_window',
      'crypto', 'crypto_currency', 'asset_symbol', 'amount', 'crypto_amount',
      'fiat_currency', 'fiat', 'fiat_amount', 'price', 'payment_method',
      'buyer_username', 'seller_username',
    ];
    const publicTradeFieldSet = new Set(publicTradeFields);
    const safeTrades = (trades || []).map((trade: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(trade).filter(([field]) => publicTradeFieldSet.has(field)))
    );
    return NextResponse.json({ trades: safeTrades });
  } catch (err: any) {
    console.error('Error in GET /api/trades:', { name: err?.name || 'UnknownError' });
    return NextResponse.json({ error: 'Unable to load your trades right now.' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized. Please sign in.' }, { status: 401 });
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
    if (typeof rawAdId !== 'string' || rawAdId.trim().length < 1 || rawAdId.trim().length > 128) {
      return NextResponse.json({ error: 'Advertisement identifier is invalid.' }, { status: 400 });
    }
    const adId = rawAdId.trim().replace(/^#/, '');
    const rawCrypto = body.cryptoAmount ?? body.crypto_amount;
    const rawFiat = body.fiatAmount ?? body.fiat_amount;
    const customFiat = body.fiatCurrency || body.fiat_currency;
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
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
      return NextResponse.json({ error: 'Invalid idempotency key format.', code: 'INVALID_IDEMPOTENCY_KEY' }, { status: 400 });
    }
    if (typeof tradeRef !== 'string' || tradeRef.length > 128) {
      return NextResponse.json({ error: 'Trade reference is invalid.' }, { status: 400 });
    }

    if (!adId) {
      return NextResponse.json({ error: 'Missing required trade parameter: adId' }, { status: 400 });
    }

    const isIdUUID = isValidUUID(adId);

    // 1. Fetch Ad safely to read authoritative pricing & metadata
    let ad: any = null;
    const p2pQuery = isIdUUID
      ? supabase.from('p2p_ads').select('*').eq('id', adId)
      : supabase.from('p2p_ads').select('*').eq('public_ad_id', adId);
    const { data: p2pAd, error: p2pLookupError } = await p2pQuery.maybeSingle();
    if (p2pLookupError) {
      console.error('[POST /api/trades] Canonical ad lookup failed:', { code: p2pLookupError.code || 'UNKNOWN' });
      return NextResponse.json(
        { error: 'Advertisement availability could not be verified. Please retry.', code: 'AD_LOOKUP_FAILED' },
        { status: 503 }
      );
    }

    if (p2pAd) {
      ad = p2pAd;
    } else {
      const primaryQueries = isIdUUID
        ? [supabase.from('ads').select('*').eq('id', adId)]
        : [
            supabase.from('ads').select('*').eq('public_ad_id', adId),
            supabase.from('ads').select('*').eq('public_id', adId),
            supabase.from('ads').select('*').eq('id', adId),
          ];
      for (const primaryQuery of primaryQueries) {
        const { data: primaryAd, error: primaryLookupError } = await primaryQuery.maybeSingle();
        if (primaryLookupError) {
          console.error('[POST /api/trades] Legacy ad lookup failed:', { code: primaryLookupError.code || 'UNKNOWN' });
          return NextResponse.json(
            { error: 'Advertisement availability could not be verified. Please retry.', code: 'AD_LOOKUP_FAILED' },
            { status: 503 }
          );
        }
        if (primaryAd) {
          ad = primaryAd;
          break;
        }
      }
    }

    if (!ad) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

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

    // 2. Resolve unit price & amounts
    // Always use the stored advertisement price; client-supplied rates are not authoritative.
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
    const limitError = validateAdFiatLimits(ad, numericFiat);
    if (limitError) return NextResponse.json({ error: limitError }, { status: 400 });

    // 3. Resolve Payment Method & Currency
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
    const requestedPaymentMethod = typeof customPaymentMethod === 'string' ? customPaymentMethod.trim() : '';
    const resolvedPaymentMethod = requestedPaymentMethod
      ? paymentMethods.find((method) => method.trim().toLowerCase() === requestedPaymentMethod.toLowerCase())
      : paymentMethods.length === 1 ? paymentMethods[0] : undefined;
    if (!resolvedPaymentMethod) {
      return NextResponse.json({ error: 'Select a payment method supported by this advertisement.' }, { status: 400 });
    }
    // Fiat currency is authoritative on the stored advertisement, never client input.
    const resolvedFiatCurrency = ad.fiat_currency || ad.fiat || 'USD';
    const adIdentifier = String(ad.public_ad_id || ad.public_id || ad.id || adId);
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

    // 4. Call Canonical Atomic Database RPC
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
      console.error('[POST /api/trades] RPC initiate_trade_with_escrow error:', { code: rpcError.code || 'UNKNOWN' });
      const mapped = mapP2PRpcErrorToHttp(rpcError);
      return NextResponse.json(
        { error: mapped.message, code: mapped.code },
        { status: mapped.status }
      );
    }

    if (!rpcResult || rpcResult.success !== true) {
      console.error('[POST /api/trades] Escrow RPC did not return explicit success.');
      return NextResponse.json(
        { error: 'Unable to confirm trade initiation. Check your trade list before retrying.', code: 'ESCROW_FAILED' },
        { status: 502 }
      );
    }

    const tradeId = typeof rpcResult.trade_id === 'string' ? rpcResult.trade_id : '';
    const publicId = typeof rpcResult.public_id === 'string' ? rpcResult.public_id.trim() : '';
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
      console.error('[POST /api/trades] Escrow RPC returned an invalid trade payload.');
      return NextResponse.json(
        { error: 'Unable to confirm trade initiation. Check your trade list before retrying.', code: 'ESCROW_RESPONSE_INVALID' },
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
          asset: String(rpcResult.asset || ad.asset_symbol || ad.crypto_currency || ad.crypto || ad.coin || 'USDT'),
          price: unitPrice,
          paymentMethod: resolvedPaymentMethod,
          status: 'pending',
          createdAt: new Date().toISOString(),
        }).catch((emailErr) => {
          console.error('[API/Trades] Email notification failure notice:', emailErr);
        });
      } catch (emailTriggerErr) {
        console.error('[API/Trades] Email trigger notice:', emailTriggerErr);
      }
    }

    return NextResponse.json({
      success: true,
      trade: rpcResult,
      trade_id: tradeId,
      id: tradeId,
      public_id: publicId,
    });
  } catch (err: any) {
    console.error('Trade creation API error:', { name: err?.name || 'UnknownError' });
    return NextResponse.json({ error: 'Unable to process the trade request right now.' }, { status: 500 });
  }
}
