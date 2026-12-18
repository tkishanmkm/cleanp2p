import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { generateTradeId } from '@/lib/id-generator';
import { assertPlatformControlAllowed } from '@/lib/platform-guard';
import { hasPendingWithdrawalApproval } from '@/lib/withdrawal-security';
import { isTier2User } from '@/lib/kyc';
import { checkNewTradeEligibility } from '@/lib/account-action-guard';
import { validateAdFiatLimits } from '@/lib/trade-ad-limits';
import { validateEscrowTradeReceipt } from '@/lib/escrow-trade-response';
import { checkAdOwnerAvailability } from '@/lib/ad-owner-availability';
import { formatStrictDecimalAmount, parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { getSupabaseAdminClient } from '@/utils/supabase/server';
import { checkUserP2PTradeCreationGuard, mapP2PRpcErrorToHttp } from '@/lib/p2p-safety/p2p-policy';

function isValidUUID(str: any): boolean {
  if (!str || typeof str !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str.trim());
}

export async function POST(req: NextRequest) {
  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return req.cookies.getAll();
          },
        },
      }
    );

    const { data: { user }, error: authError } = await supabase.auth.getUser();
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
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
      adId,
      cryptoAmount,
      fiatAmount,
      paymentMethod,
      tradeRef,
      idempotencyKey,
    } = body;

    const rawIdempotencyKey =
      idempotencyKey ??
      req.headers.get('x-idempotency-key') ??
      req.headers.get('idempotency-key') ??
      '';
    const resolvedIdempotencyKey = typeof rawIdempotencyKey === 'string'
      ? rawIdempotencyKey.trim()
      : '';

    if (!resolvedIdempotencyKey) {
      return NextResponse.json({
        error: 'Idempotency key is required to create a trade order.',
        code: 'IDEMPOTENCY_KEY_REQUIRED',
      }, { status: 400 });
    }
    if (!/^[A-Za-z0-9._:-]{8,128}$/.test(resolvedIdempotencyKey)) {
      return NextResponse.json({ error: 'Invalid idempotency key format.', code: 'INVALID_IDEMPOTENCY_KEY' }, { status: 400 });
    }
    if (tradeRef !== undefined && tradeRef !== null &&
        (typeof tradeRef !== 'string' || tradeRef.trim().length === 0 || tradeRef.trim().length > 128)) {
      return NextResponse.json({ error: 'Trade reference is invalid.', code: 'INVALID_TRADE_REFERENCE' }, { status: 400 });
    }

    const cleanAdId = typeof adId === 'string' ? adId.trim().replace(/^#/, '') : '';
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(cleanAdId)) {
      return NextResponse.json({ error: 'Advertisement identifier is invalid.', code: 'INVALID_ADVERTISEMENT_ID' }, { status: 400 });
    }
    const hasCryptoInput = cryptoAmount !== undefined && cryptoAmount !== null && cryptoAmount !== '';
    const hasFiatInput = fiatAmount !== undefined && fiatAmount !== null && fiatAmount !== '';
    const parsedCryptoInput = hasCryptoInput
      ? parseStrictDecimalAmount(cryptoAmount, { maxDecimals: 8, maxIntegerDigits: 18 })
      : null;
    const parsedFiatInput = hasFiatInput
      ? parseStrictDecimalAmount(fiatAmount, { maxDecimals: 2, maxIntegerDigits: 18 })
      : null;
    if ((hasCryptoInput && !parsedCryptoInput) || (hasFiatInput && !parsedFiatInput)) {
      return NextResponse.json({
        error: 'Crypto amounts must be positive decimal strings with at most 8 fractional digits; fiat amounts must have at most 2.',
        code: 'INVALID_AMOUNT_PRECISION',
      }, { status: 400 });
    }
    if (!parsedCryptoInput && !parsedFiatInput) {
      return NextResponse.json({ error: 'A positive crypto or fiat amount is required.' }, { status: 400 });
    }

    const isIdUUID = isValidUUID(cleanAdId);

    // 1. Resolve canonical ads first. The p2p_ads row is only a mirror and its
    // UUID is independently generated; it must never be passed to escrow.
    let ad: any = null;
    for (const column of (isIdUUID ? ['id', 'public_ad_id', 'public_id'] : ['public_ad_id', 'public_id']) as readonly ('id' | 'public_ad_id' | 'public_id')[]) {
      const { data, error } = await supabase
        .from('ads')
        .select('*')
        .eq(column, cleanAdId)
        .maybeSingle();
      if (error) {
        console.error('[POST /api/p2p/orders/create] Canonical ad lookup failed:', error.code || 'UNKNOWN');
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

    if (!ad) {
      let mirrorQuery = supabase.from('p2p_ads').select('public_ad_id');
      mirrorQuery = isIdUUID
        ? mirrorQuery.eq('id', cleanAdId)
        : mirrorQuery.eq('public_ad_id', cleanAdId);
      const { data: mirror, error: mirrorError } = await mirrorQuery.maybeSingle();

      if (mirrorError) {
        console.error('[POST /api/p2p/orders/create] Mirror ad lookup failed:', mirrorError.code || 'UNKNOWN');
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
          console.error('[POST /api/p2p/orders/create] Linked canonical ad lookup failed:', linkedAdError.code || 'UNKNOWN');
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

    if (ad.user_id === user.id) {
      return NextResponse.json(
        { error: 'You cannot trade with your own advertisement.' },
        { status: 400 }
      );
    }

    if (ad) {
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('full_name, display_name, kyc_status')
        .eq('id', user.id)
        .maybeSingle();

      if (profileError) {
        console.error('[POST /api/p2p/orders/create] Buyer profile eligibility lookup failed:', profileError.code || 'UNKNOWN');
        return NextResponse.json(
          { error: 'Unable to verify the buyer profile requirements. Please try again.', code: 'BUYER_PROFILE_UNAVAILABLE' },
          { status: 503 }
        );
      }

      const hasFullName = Boolean(
        profile?.full_name?.trim() ||
        profile?.display_name?.trim() ||
        user.user_metadata?.full_name?.trim() ||
        user.user_metadata?.name?.trim()
      );
      const isKycVerified = isTier2User(profile);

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
    }

    // 2. Resolve calculation using the stored advertisement price only.
    // Client-supplied price is deliberately ignored to prevent price tampering.
    const rawStoredPrice = ad.fixed_rate ?? ad.price;
    const unitPrice = Number(rawStoredPrice);
    if (!rawStoredPrice || !Number.isFinite(unitPrice) || unitPrice <= 0) {
      return NextResponse.json({ error: 'Advertisement unit price is invalid or unavailable.' }, { status: 400 });
    }
    let calculatedCrypto = parsedCryptoInput?.value ?? (parsedFiatInput!.value / unitPrice);
    const cryptoDecimal = parsedCryptoInput?.decimal ?? formatStrictDecimalAmount(calculatedCrypto, 8);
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

    let paymentMethods: unknown[] = [];
    if (Array.isArray(ad.payment_methods)) {
      paymentMethods = ad.payment_methods;
    } else if (typeof ad.payment_methods === 'string') {
      try {
        const parsed = JSON.parse(ad.payment_methods);
        paymentMethods = Array.isArray(parsed) ? parsed : [ad.payment_methods];
      } catch {
        paymentMethods = [ad.payment_methods];
      }
    } else if (typeof ad.payment_method === 'string') {
      paymentMethods = [ad.payment_method];
    }
    const validPaymentMethods = paymentMethods.filter(
      (method): method is string => typeof method === 'string' && method.trim().length > 0
    );
    const requestedPaymentMethod = typeof paymentMethod === 'string' ? paymentMethod.trim() : '';
    const resolvedPaymentMethod = requestedPaymentMethod
      ? validPaymentMethods.find((method) => method.trim().toLowerCase() === requestedPaymentMethod.toLowerCase())
      : validPaymentMethods.length === 1 ? validPaymentMethods[0] : undefined;
    if (!resolvedPaymentMethod) {
      return NextResponse.json({ error: 'Select a payment method supported by this advertisement.' }, { status: 400 });
    }
    // Currency is authoritative on the stored advertisement; ignore client override.
    const resolvedFiatCurrency = ad.fiat_currency || ad.fiat || 'USD';
    const shortRef = typeof tradeRef === 'string' && tradeRef.trim()
      ? tradeRef.trim()
      : generateTradeId();
    const adIdentifier = String(ad.id || ad.public_ad_id || cleanAdId);

    const adDirection = String(ad.trade_type || ad.ad_type || ad.type || ad.side || 'SELL').trim().toUpperCase();
    const callerRole: 'buyer' | 'seller' = adDirection === 'BUY' ? 'seller' : 'buyer';
    const p2pGuard = await checkUserP2PTradeCreationGuard(
      getSupabaseAdminClient(),
      user.id,
      callerRole,
      resolvedIdempotencyKey,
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

    const availabilityResponse = await checkAdOwnerAvailability(supabase, adIdentifier, resolvedIdempotencyKey);
    if (availabilityResponse) return availabilityResponse;

    // 3. Call Atomic Database RPC initiate_trade_with_escrow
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

    const { data, error } = await supabase.rpc('initiate_trade_with_escrow', {
      p_ad_id: adIdentifier,
      p_crypto_amount: cryptoDecimal,
      p_fiat_amount: fiatDecimal,
      p_fiat_currency: resolvedFiatCurrency,
      p_price: unitPrice,
      p_payment_method: resolvedPaymentMethod,
      p_trade_ref: shortRef,
      p_idempotency_key: resolvedIdempotencyKey,
      p_caller_id: user.id,
    });

    if (error) {
      console.error('[POST /api/p2p/orders/create] RPC error:', { code: error.code || 'UNKNOWN' });
      const mapped = mapP2PRpcErrorToHttp(error);
      return NextResponse.json({
        success: false,
        error: mapped.message,
        code: mapped.code,
      }, { status: mapped.status });
    }

    const receipt = validateEscrowTradeReceipt(data, {
      callerId: user.id,
      adOwnerId: String(ad.user_id || ''),
      adType: String(ad.trade_type || ad.ad_type || ad.type || ad.side || ''),
      cryptoAmount: calculatedCrypto,
      fiatAmount: numericFiat,
    });
    if (!receipt.valid) {
      console.error('[POST /api/p2p/orders/create] Escrow RPC receipt validation failed:', receipt.reason);
      return NextResponse.json({
        success: false,
        error: 'Unable to verify trade initiation. Check your trades before retrying.',
        code: 'ESCROW_RESPONSE_INVALID',
      }, { status: 502 });
    }

    return NextResponse.json({
      success: true,
      tradeId: receipt.tradeId,
      id: receipt.tradeId,
      publicId: receipt.publicId,
      data,
    }, { status: 201 });
  } catch (err: any) {
    console.error('Error creating order trade:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
