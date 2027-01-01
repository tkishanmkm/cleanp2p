import { createClient, getSupabaseAdminClient } from '@/utils/supabase/server';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath } from 'next/cache';
import { findAdById } from '@/lib/ad-lookup';
import { setAdStatusAtomically } from '@/lib/ad-status';
import { updateAdContentAtomically } from '@/lib/ad-content';
import { resolveTradeType } from '@/utils/p2p-helpers';
import { verifyServerAdmin } from '@/lib/server-admin-auth';
import { checkNewTradeEligibility } from '@/lib/account-action-guard';
import { FIAT_CURRENCIES } from '@/lib/currencies';
import { normalizeAdPaymentMethods } from '@/lib/payment-method-catalog';
import { readBoundedJsonObject } from '@/lib/security/bounded-json';
import { enforceApiRateLimit } from '@/lib/security/api-rate-limit';
import { checkUserP2PAdPublishGuard } from '@/lib/p2p-safety/p2p-policy';

export const dynamic = 'force-dynamic';

const VALID_SUPPORTED_ASSETS = ['USDT', 'BTC', 'ETH', 'LTC'];

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ adId: string }> }
) {
  try {
    const rawParams = await Promise.resolve(context.params);
    const adId = (rawParams.adId || '').trim();

    const resolved = await findAdById(adId);
    let ad = resolved?.ad || null;

    if (!ad) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

    const adStatus = String(ad.status || '').trim().toUpperCase();
    const isPubliclyActive =
      ad.active === true &&
      ad.is_active === true &&
      ad.is_deleted !== true &&
      adStatus === 'ACTIVE';

    if (!isPubliclyActive) {
      const supabase = await createClient();
      const authHeader = request.headers.get('authorization');
      const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;
      let viewer: any = null;
      if (bearerToken) {
        const tokenAuth = await supabase.auth.getUser(bearerToken);
        viewer = tokenAuth.data?.user || null;
      }
      if (!viewer && authHeader === null) {
        const cookieAuth = await supabase.auth.getUser();
        viewer = cookieAuth.data?.user || null;
      }
      const isOwner = Boolean(viewer?.id && viewer.id === (ad.user_id || ad.userId));
      const adminAuth = await verifyServerAdmin(request);
      if (!isOwner && !adminAuth.authorized) {
        return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
      }
    }

    // Fetch user profile for presence and trader info using admin client
    const admin = getSupabaseAdminClient();
    let presence = 'Online';
    let profileData: any = null;
    const adOwnerUserId = ad.user_id || ad.userId || ad.seller_id || ad.creator_id || ad.user?.id;
    if (adOwnerUserId) {
      try {
        const { data: profile } = await admin
          .from('public_profiles')
          .select('id, username, display_name, avatar_url, photo_url, country, feedback_score, positive_feedback, negative_feedback, completed_trades, total_completed_trades, avg_release_time_mins, avg_release_minutes, avg_release_time, avg_payment_time_mins, avg_payment_minutes, avg_pay_time, created_at, is_verified, merchant_tier, is_online')
          .eq('id', adOwnerUserId)
          .maybeSingle();
        if (profile) {
          profileData = profile;
          presence = profile.is_online === true ? 'Online' : 'Offline';
        }
      } catch (profileErr) {
        console.warn('Failed to fetch profile in ad GET:', profileErr);
      }
    }

    const priceCandidates = [ad.price, ad.unit_price, ad.fixed_rate, ad.fixed_price, ad.rate]
      .map((value: unknown) => Number(value))
      .filter((value: number) => Number.isFinite(value) && value > 0);
    const priceVal = priceCandidates[0] ?? 0;
    if (!Number.isFinite(priceVal) || priceVal <= 0) {
      return NextResponse.json(
        { error: 'Advertisement unit price is invalid or unavailable.' },
        { status: 503 }
      );
    }
    const paymentMethods = Array.isArray(ad.payment_methods)
      ? ad.payment_methods
      : typeof ad.payment_methods === 'string'
      ? JSON.parse(ad.payment_methods)
      : ['Bank Transfer'];

    const tags = Array.isArray(ad.tags)
      ? ad.tags
      : Array.isArray(ad.offer_tags)
      ? ad.offer_tags
      : Array.isArray(ad.ad_tags)
      ? ad.ad_tags
      : [];

    const targetedCountries = Array.isArray(ad.targeted_countries) ? ad.targeted_countries : [];
    const blockedCountries = Array.isArray(ad.blocked_countries) ? ad.blocked_countries : [];
    const paymentWindow = Number(ad.payment_window ?? ad.payment_window_minutes ?? 30);
    const minTrades = Number(ad.min_completed_trades ?? 0);
    const requireFullName = Boolean(ad.require_full_name_verified);
    const requireVerified = Boolean(ad.require_verified_users);

    const assetSym = (
      ad.asset_symbol ||
      ad.crypto_symbol ||
      ad.crypto_currency ||
      ad.crypto ||
      ad.asset ||
      ad.coin ||
      'USDT'
    ).toUpperCase();

    const fiatSym = (
      ad.fiat_symbol ||
      ad.fiat_currency ||
      ad.fiatCurrency ||
      ad.fiat ||
      ad.currency ||
      'USD'
    ).toUpperCase();

    const formatted = {
      ...ad,
      id: ad.id,
      userId: adOwnerUserId,
      type: (ad.type || ad.ad_type || 'SELL').toUpperCase(),
      asset: assetSym,
      asset_symbol: assetSym,
      crypto: assetSym,
      crypto_symbol: assetSym,
      crypto_currency: assetSym,
      coin: assetSym,
      fiat_currency: fiatSym,
      fiat_symbol: fiatSym,
      fiatCurrency: fiatSym,
      fiat: fiatSym,
      currency: fiatSym,
      price: priceVal,
      pricing_type: (ad.rate_type === 'fixed' || ad.pricing_type === 'FIXED' || ad.is_fixed) ? 'FIXED' : 'FLOAT',
      rate_type: (ad.rate_type === 'fixed' || ad.pricing_type === 'FIXED' || ad.is_fixed) ? 'fixed' : 'market',
      is_fixed: Boolean(ad.rate_type === 'fixed' || ad.pricing_type === 'FIXED' || ad.is_fixed),
      margin_percent: Number(ad.rate_percent ?? ad.margin_percent ?? ad.margin ?? 0),
      rate_percent: Number(ad.rate_percent ?? ad.margin_percent ?? ad.margin ?? 0),
      margin: Number(ad.rate_percent ?? ad.margin_percent ?? ad.margin ?? 0),
      status: adStatus || (isPubliclyActive ? 'ACTIVE' : 'INACTIVE'),
      min_limit: Number(ad.min_limit ?? ad.min_amount ?? 10),
      max_limit: Number(ad.max_limit ?? ad.max_amount ?? 1000),
      min_amount: Number(ad.min_amount ?? ad.min_limit ?? 10),
      max_amount: Number(ad.max_amount ?? ad.max_limit ?? 1000),
      // available_amount is crypto inventory, never the fiat max trade limit.
      available_amount: Number(ad.available_amount ?? ad.available_crypto ?? 0),
      payment_methods: paymentMethods,
      offer_tags: tags,
      tags: tags,
      terms_conditions: ad.terms_conditions || ad.terms || '',
      terms: ad.terms || ad.terms_conditions || '',
      offer_label: ad.offer_label || '',
      payment_window: paymentWindow,
      payment_window_minutes: paymentWindow,
      targeted_countries: targetedCountries,
      blocked_countries: blockedCountries,
      min_completed_trades: minTrades,
      require_full_name_verified: requireFullName,
      require_verified_users: requireVerified,
      trader_presence: presence,
      user: profileData ? {
        id: profileData.id,
        username: profileData.username || ad.user_display_name || 'Trader',
        avatar_url: profileData.avatar_url || profileData.photo_url,
        photo_url: profileData.avatar_url || profileData.photo_url,
        created_at: profileData.created_at,
        completed_trades: profileData.completed_trades || 0,
        positive_feedback: profileData.positive_feedback || 0,
        negative_feedback: profileData.negative_feedback || 0,
        avg_release_time: profileData.avg_release_time || 'N/A',
        avg_release_minutes: profileData.avg_release_minutes,
        avg_pay_time: profileData.avg_pay_time || 'N/A',
        avg_payment_minutes: profileData.avg_payment_minutes,
        is_online: profileData.is_online === true,
        // Exact presence timestamps are private and excluded from public trader APIs.
        last_seen: null,
        last_seen_at: null,
      } : {
        id: adOwnerUserId,
        username: ad.user_display_name || 'Trader',
        completed_trades: 0,
        positive_feedback: 0,
        negative_feedback: 0,
      },
      // Legacy compatibility
      adType: (ad.ad_type || ad.type || 'sell').toLowerCase(),
      rateType: (ad.rate_type === 'fixed' || ad.pricing_type === 'FIXED' || ad.is_fixed) ? 'fixed' : 'market',
      fixedRate: ad.fixed_rate ?? ad.price,
      ratePercent: Number(ad.rate_percent || ad.margin || 0),
      minAmount: Number(ad.min_amount || ad.min_limit || 10),
      maxAmount: Number(ad.max_amount || ad.max_limit || 1000),
      paymentMethods: paymentMethods,
      offerLabel: ad.offer_label || '',
    };

    return NextResponse.json({
      ...formatted,
      ad: formatted,
    });
  } catch (err: unknown) {
    console.error('Error in /api/ads/[adId] GET:', err);
    return NextResponse.json(
      { error: 'Failed to fetch ad' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ adId: string }> }
) {
  try {
    const rawParams = await Promise.resolve(context.params);
    const adId = (rawParams.adId || '').trim();
    if (!adId) {
      return NextResponse.json({ error: 'Advertisement ID is required.' }, { status: 400 });
    }

    const supabase = await createClient();
    const admin = getSupabaseAdminClient();

    // 1. Authenticate Requesting User
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;

    let user: any = null;
    let authError: any = null;

    if (bearerToken) {
      const tokenAuth = await supabase.auth.getUser(bearerToken);
      user = tokenAuth.data?.user;
      authError = tokenAuth.error;
    }

    if (!user && authHeader === null) {
      const cookieAuth = await supabase.auth.getUser();
      user = cookieAuth.data?.user;
      authError = cookieAuth.error;
    }

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in to manage your advertisement.' },
        { status: 401 }
      );
    }

    // 2. Resolve Target Advertisement
    const resolved = await findAdById(adId);
    const existingAd = resolved?.ad || null;
    const targetTable = resolved?.tableName || null;

    if (!existingAd || !targetTable) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

    // 3. Authorization Check: Ensure authenticated user is the ad owner or an authorized administrator
    const adOwnerId = existingAd.user_id || existingAd.userId;
    const isOwner = adOwnerId && String(adOwnerId) === String(user.id);
    const adminAuth = await verifyServerAdmin(request);
    const isAdmin = adminAuth.authorized && adminAuth.supportAdmin !== true && adminAuth.supportReadOnly !== true;

    if (!isOwner && !isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have permission to delete this advertisement.' },
        { status: 403 }
      );
    }

    // Soft-delete both listing representations through one database transaction.
    // Physical deletion would break historical trade/ad references and can split mirrors.
    const deletion = await setAdStatusAtomically(
      admin,
      existingAd,
      adId,
      { id: user.id, email: user.email, isAdmin },
      'DELETED'
    );

    if (!deletion.ok) {
      return NextResponse.json(
        { success: false, code: deletion.code, error: deletion.error },
        { status: deletion.statusCode }
      );
    }

    try {
      revalidatePath('/my-ads');
      revalidatePath('/buy');
      revalidatePath('/sell');
      revalidatePath(`/ad/${adId}`);
      revalidatePath(`/ads/${adId}`);
    } catch {}

    return NextResponse.json({ success: true, message: 'Ad deleted successfully.' });
  } catch (err: unknown) {
    console.error('Error in DELETE /api/ads/[adId]:', err);
    return NextResponse.json({ error: 'Failed to delete ad' }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ adId: string }> }
) {
  try {
    const rawParams = await Promise.resolve(context.params);
    const adId = (rawParams.adId || '').trim();
    if (!adId) {
      return NextResponse.json({ error: 'Advertisement ID is required.' }, { status: 400 });
    }

    const supabase = await createClient();
    const admin = getSupabaseAdminClient();

    // 1. Authenticate Requesting User
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;

    let user: any = null;
    let authError: any = null;

    if (bearerToken) {
      const tokenAuth = await supabase.auth.getUser(bearerToken);
      user = tokenAuth.data?.user;
      authError = tokenAuth.error;
    }

    if (!user && authHeader === null) {
      const cookieAuth = await supabase.auth.getUser();
      user = cookieAuth.data?.user;
      authError = cookieAuth.error;
    }

    if (authError || !user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in to update advertisement status.' },
        { status: 401 }
      );
    }

    const patchRateLimited = await enforceApiRateLimit(request, {
      scope: 'p2p:ad_mutate',
      userId: user.id,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (patchRateLimited) return patchRateLimited;

    // 2. Resolve Target Advertisement
    const resolved = await findAdById(adId);
    const existingAd = resolved?.ad || null;
    const targetTable = resolved?.tableName || null;

    if (!existingAd || !targetTable) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

    // Support admins and read-only admins cannot modify another user's listing.
    const adOwnerId = existingAd.user_id || existingAd.userId;
    const isOwner = adOwnerId && String(adOwnerId) === String(user.id);
    const adminAuth = await verifyServerAdmin(request);
    const isAdmin = adminAuth.authorized && adminAuth.supportAdmin !== true && adminAuth.supportReadOnly !== true;

    if (!isOwner && !isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have permission to modify this advertisement.' },
        { status: 403 }
      );
    }

    // 4. Parse & Strictly Validate Allowlisted Fields under a strict byte budget.
    const parsedBody = await readBoundedJsonObject(request, 4096);
    if (!parsedBody.ok) {
      return NextResponse.json({ error: parsedBody.error }, { status: parsedBody.status });
    }
    const body = parsedBody.data;

    // Never trust client-supplied identity fields in PATCH body
    delete body.user_id;
    delete body.userId;
    delete body.owner_id;
    delete body.seller_id;
    delete body.creator_id;
    delete body.is_admin;
    delete body.admin;
    delete body.role;

    let isActive: boolean;
    let newStatus: string;

    if (body.active !== undefined) {
      if (typeof body.active !== 'boolean') {
        return NextResponse.json(
          { error: 'The active field must be a boolean.' },
          { status: 400 }
        );
      }
      isActive = body.active;
      newStatus = isActive ? 'ACTIVE' : 'INACTIVE';
    } else if (body.status !== undefined) {
      const requestedStatus = String(body.status).toUpperCase().trim();
      
      // Ordinary users can only set status to ACTIVE or INACTIVE
      if (!isAdmin && requestedStatus !== 'ACTIVE' && requestedStatus !== 'INACTIVE') {
        return NextResponse.json(
          { error: 'Forbidden: Ordinary users may only set advertisement status to ACTIVE or INACTIVE.' },
          { status: 403 }
        );
      }
      newStatus = requestedStatus;
      isActive = newStatus === 'ACTIVE';
    } else {
      return NextResponse.json(
        { error: 'Missing active or status field in PATCH request.' },
        { status: 400 }
      );
    }

    const existingDirection = String(existingAd.trade_type || existingAd.ad_type || existingAd.type || '').toUpperCase();
    if (isActive && existingDirection === 'SELL') {
      return NextResponse.json(
        {
          success: false,
          error: 'SELL advertisements cannot be activated until their crypto inventory is reserved atomically.',
          code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED',
        },
        { status: 503 }
      );
    }

    if (isOwner && isActive && !isAdmin) {
      const eligibility = await checkNewTradeEligibility(user.id);
      if (!eligibility.allowed) {
        return NextResponse.json({ error: "Restricted accounts cannot activate advertisements.", code: eligibility.code }, { status: eligibility.statusCode });
      }
      const existingPauseReason = String(existingAd.pause_reason || '').trim().toLowerCase();
      if (['admin_paused', 'risk_restricted'].includes(existingPauseReason)) {
        return NextResponse.json(
          { error: 'This advertisement was restricted by an administrator and cannot be manually reactivated.', code: 'AD_ADMIN_PAUSED' },
          { status: 403 },
        );
      }
      const reactivateGuard = await checkUserP2PAdPublishGuard(admin, user.id, {
        direction: existingDirection || 'BUY',
        asset: String(existingAd.asset_symbol || existingAd.crypto_currency || existingAd.coin || 'USDT'),
        fiat: String(existingAd.fiat_symbol || existingAd.fiat_currency || 'USD'),
        price: Number(existingAd.price ?? existingAd.fixed_rate ?? 0),
        minLimit: Number(existingAd.min_limit ?? existingAd.min_amount ?? 0),
        maxLimit: Number(existingAd.max_limit ?? existingAd.max_amount ?? 0),
        excludeAdId: String(existingAd.public_ad_id || existingAd.id || adId),
      });
      if (!reactivateGuard.allowed) {
        return NextResponse.json(
          { success: false, code: reactivateGuard.code, error: reactivateGuard.message, capacity: reactivateGuard.capacity, restriction: reactivateGuard.restriction },
          { status: reactivateGuard.statusCode || 409 },
        );
      }
    }

    if (!['ACTIVE', 'INACTIVE', 'PAUSED', 'HIDDEN', 'DRAFT'].includes(newStatus)) {
      return NextResponse.json({ error: 'Invalid advertisement status.' }, { status: 400 });
    }

    const statusUpdate = await setAdStatusAtomically(
      admin,
      existingAd,
      adId,
      { id: user.id, email: user.email, isAdmin },
      newStatus as 'ACTIVE' | 'INACTIVE' | 'PAUSED' | 'HIDDEN' | 'DRAFT'
    );

    if (!statusUpdate.ok) {
      return NextResponse.json(
        { success: false, code: statusUpdate.code, error: statusUpdate.error },
        { status: statusUpdate.statusCode }
      );
    }

    try {
      revalidatePath('/my-ads');
      revalidatePath('/buy');
      revalidatePath('/sell');
      revalidatePath(`/ad/${adId}`);
      revalidatePath(`/ads/${adId}`);
    } catch {}

    return NextResponse.json({ success: true, status: newStatus, active: isActive });
  } catch (err: unknown) {
    console.error('Error in PATCH /api/ads/[adId]:', err);
    return NextResponse.json({ error: 'Failed to update ad' }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ adId: string }> }
) {
  try {
    const rawParams = await Promise.resolve(context.params);
    const adId = (rawParams.adId || '').trim();
    if (!adId) {
      return NextResponse.json({ error: 'Advertisement ID is required.' }, { status: 400 });
    }

    const supabase = await createClient();
    const admin = getSupabaseAdminClient();

    // 1. Authenticate Requesting User
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7).trim() : null;

    let user: any = null;
    let authError: any = null;

    if (bearerToken) {
      const tokenAuth = await supabase.auth.getUser(bearerToken);
      user = tokenAuth.data?.user;
      authError = tokenAuth.error;
    }

    if (!user && authHeader === null) {
      const cookieAuth = await supabase.auth.getUser();
      user = cookieAuth.data?.user;
      authError = cookieAuth.error;
    }

    if (!user) {
      return NextResponse.json(
        { error: 'Unauthorized. Please log in to edit your advertisement.' },
        { status: 401 }
      );
    }

    const putRateLimited = await enforceApiRateLimit(request, {
      scope: 'p2p:ad_mutate',
      userId: user.id,
      maxRequests: 30,
      windowSeconds: 300,
    });
    if (putRateLimited) return putRateLimited;

    // 2. Resolve the Ad Record across tables (ads, p2p_ads, offers)
    const resolved = await findAdById(adId);
    const existingAd = resolved?.ad || null;
    const targetTable = resolved?.tableName || null;

    if (!existingAd || !targetTable) {
      return NextResponse.json({ error: 'Advertisement not found.' }, { status: 404 });
    }

    // Only an authenticated owner or verified full administrator may edit.
    const adminAuth = await verifyServerAdmin(request);
    const isAdmin = adminAuth.authorized &&
      adminAuth.supportAdmin !== true &&
      adminAuth.supportReadOnly !== true;

    const adOwnerId = existingAd.user_id || existingAd.userId || existingAd.seller_id || existingAd.creator_id;
    if (!adOwnerId) {
      return NextResponse.json(
        { error: 'Advertisement owner could not be verified.', code: 'AD_OWNER_UNRESOLVED' },
        { status: 409 }
      );
    }
    const isOwner = String(adOwnerId) === String(user.id);

    if (!isOwner && !isAdmin) {
      return NextResponse.json(
        { error: 'Forbidden. You do not have permission to edit this advertisement.' },
        { status: 403 }
      );
    }

    // 4. Parse & Sanitize Edit Payload under a strict byte budget.
    const boundedBody = await readBoundedJsonObject(request, 16 * 1024);
    if (!boundedBody.ok) {
      return NextResponse.json({ error: boundedBody.error }, { status: boundedBody.status });
    }
    const parsedBody = boundedBody.data;
    const body: Record<string, any> = { ...parsedBody };

    // Strip client-controlled identity and administrative fields to prevent spoofing
    delete body.user_id;
    delete body.userId;
    delete body.owner_id;
    delete body.seller_id;
    delete body.creator_id;
    delete body.is_admin;
    delete body.admin;
    delete body.role;
    delete body.verification_status;
    delete body.is_verified;

    const price = body.price !== undefined && body.price !== null && body.price !== '' ? Number(body.price) : undefined;
    const unitPrice = body.unit_price !== undefined && body.unit_price !== null && body.unit_price !== '' ? Number(body.unit_price) : price;
    const minAmount = body.min_amount !== undefined && body.min_amount !== null && body.min_amount !== '' 
      ? Number(body.min_amount) 
      : (body.min_limit !== undefined && body.min_limit !== null && body.min_limit !== '' ? Number(body.min_limit) : undefined);
    const maxAmount = body.max_amount !== undefined && body.max_amount !== null && body.max_amount !== '' 
      ? Number(body.max_amount) 
      : (body.max_limit !== undefined && body.max_limit !== null && body.max_limit !== '' ? Number(body.max_limit) : undefined);
    const margin = body.margin !== undefined && body.margin !== null && body.margin !== '' 
      ? Number(body.margin) 
      : (body.rate_percent !== undefined && body.rate_percent !== null && body.rate_percent !== '' ? Number(body.rate_percent) : undefined);

    if (price !== undefined && (!Number.isFinite(price) || price <= 0)) {
      return NextResponse.json({ error: 'Price must be a finite number greater than 0.' }, { status: 400 });
    }
    if (unitPrice !== undefined && (!Number.isFinite(unitPrice) || unitPrice <= 0)) {
      return NextResponse.json({ error: 'Unit price must be a finite number greater than 0.' }, { status: 400 });
    }
    if (minAmount !== undefined && (!Number.isFinite(minAmount) || minAmount <= 0)) {
      return NextResponse.json({ error: 'Minimum limit must be a finite number greater than 0.' }, { status: 400 });
    }
    if (maxAmount !== undefined && (!Number.isFinite(maxAmount) || maxAmount <= 0)) {
      return NextResponse.json({ error: 'Maximum limit must be a finite number greater than 0.' }, { status: 400 });
    }
    if (minAmount !== undefined && maxAmount !== undefined && maxAmount < minAmount) {
      return NextResponse.json({ error: 'Maximum limit must be greater than or equal to minimum limit.' }, { status: 400 });
    }

    const rawPaymentMethods = body.payment_methods !== undefined ? body.payment_methods : body.paymentMethods;
    let paymentMethods: string[] | undefined;
    if (rawPaymentMethods !== undefined) {
      paymentMethods = normalizeAdPaymentMethods(rawPaymentMethods) || undefined;
      if (!paymentMethods) {
        return NextResponse.json({ error: 'Select 1 to 5 payment methods from the supported list.' }, { status: 400 });
      }
    }

    let paymentWindow: number | undefined;
    if (body.payment_window !== undefined && body.payment_window !== null && body.payment_window !== '') {
      paymentWindow = Number(body.payment_window);
      if (!Number.isInteger(paymentWindow) || paymentWindow < 30 || paymentWindow > 1440) {
        return NextResponse.json({ error: 'Payment window must be a whole number between 30 and 1440 minutes.' }, { status: 400 });
      }
    }

    const rawTerms = body.terms !== undefined ? body.terms : body.terms_conditions;
    if (rawTerms !== undefined && typeof rawTerms !== 'string') {
      return NextResponse.json({ error: 'Advertisement terms must be text.' }, { status: 400 });
    }
    const termsText = rawTerms as string | undefined;
    if (termsText !== undefined && termsText.length > 2000) {
      return NextResponse.json({ error: 'Advertisement terms must be 2000 characters or fewer.' }, { status: 400 });
    }

    const rawOfferLabel = body.offer_label !== undefined ? body.offer_label : body.offerLabel;
    if (rawOfferLabel !== undefined && typeof rawOfferLabel !== 'string') {
      return NextResponse.json({ error: 'Offer label must be text.' }, { status: 400 });
    }
    const offerLabel = rawOfferLabel as string | undefined;
    if (offerLabel !== undefined && offerLabel.length > 120) {
      return NextResponse.json({ error: 'Offer label must be 120 characters or fewer.' }, { status: 400 });
    }

    const rawTags = Array.isArray(body.tags)
      ? body.tags
      : (Array.isArray(body.offer_tags) ? body.offer_tags : (Array.isArray(body.ad_tags) ? body.ad_tags : undefined));
    if (rawTags !== undefined && (rawTags.length > 20 || rawTags.some((tag: unknown) => typeof tag !== 'string' || tag.trim().length > 50))) {
      return NextResponse.json({ error: 'Provide no more than 20 tags, each 50 characters or fewer.' }, { status: 400 });
    }

    const existingWasFixed = String(existingAd.rate_type || '').toLowerCase() === 'fixed' ||
      String(existingAd.pricing_type || '').toUpperCase() === 'FIXED' || existingAd.is_fixed === true;
    let isFixed = existingWasFixed;
    if (body.rate_type !== undefined) {
      const value = String(body.rate_type).toLowerCase().trim();
      if (!['fixed', 'market', 'float'].includes(value)) {
        return NextResponse.json({ error: 'Pricing rate type must be fixed or market.' }, { status: 400 });
      }
      isFixed = value === 'fixed';
    }
    if (body.pricing_type !== undefined) {
      const value = String(body.pricing_type).toUpperCase().trim();
      if (!['FIXED', 'FLOAT'].includes(value)) {
        return NextResponse.json({ error: 'Pricing type must be FIXED or FLOAT.' }, { status: 400 });
      }
      if (body.rate_type !== undefined && (value === 'FIXED') !== isFixed) {
        return NextResponse.json({ error: 'Pricing type fields conflict.' }, { status: 400 });
      }
      isFixed = value === 'FIXED';
    }
    if (body.is_fixed !== undefined) {
      if (typeof body.is_fixed !== 'boolean') {
        return NextResponse.json({ error: 'The is_fixed field must be a boolean.' }, { status: 400 });
      }
      if ((body.rate_type !== undefined || body.pricing_type !== undefined) && body.is_fixed !== isFixed) {
        return NextResponse.json({ error: 'Pricing type fields conflict.' }, { status: 400 });
      }
      isFixed = body.is_fixed;
    }
    const pricingType = isFixed ? 'FIXED' : 'FLOAT';

    const directionFromPayload = resolveTradeType(body);
    const currentDirection = String(existingAd.trade_type || existingAd.ad_type || existingAd.type || '').toUpperCase();
    if (currentDirection === 'SELL' || directionFromPayload === 'SELL') {
      return NextResponse.json(
        {
          success: false,
          error: 'SELL advertisements cannot be edited or converted until atomic crypto inventory reservation is enabled.',
          code: 'SELL_AD_INVENTORY_RESERVATION_UNVERIFIED',
        },
        { status: 503 }
      );
    }

    const updatedAsset = body.asset || body.asset_symbol || body.crypto || body.crypto_symbol || body.coin;
    const updatedFiat = body.fiat || body.fiat_symbol || body.fiat_currency || body.fiatCurrency || body.currency;

    // Validate crypto asset if updated
    if (updatedAsset) {
      const normAsset = String(updatedAsset).toUpperCase().trim();
      if (!VALID_SUPPORTED_ASSETS.includes(normAsset)) {
        return NextResponse.json(
          { error: `Unsupported cryptocurrency '${normAsset}'. Supported assets are: ${VALID_SUPPORTED_ASSETS.join(', ')}.` },
          { status: 400 }
        );
      }
    }

    // Validate fiat currency if updated
    if (updatedFiat) {
      const normFiat = String(updatedFiat).toUpperCase().trim();
      const isValidFiat = FIAT_CURRENCIES.some(f => f.code.toUpperCase() === normFiat);
      if (!isValidFiat) {
        return NextResponse.json(
          { error: `Unsupported fiat currency '${normFiat}'.` },
          { status: 400 }
        );
      }
    }

    // Authoritative Server-Side ±50% Reference Market Price Validation for Edited Ads
    const effectiveAsset = String(updatedAsset || existingAd.asset_symbol || existingAd.asset || existingAd.crypto || 'USDT').toUpperCase().trim();
    const effectiveFiat = String(updatedFiat || existingAd.fiat_symbol || existingAd.fiat_currency || existingAd.fiat || 'USD').toUpperCase().trim();

    if (isFixed) {
      const effectiveEditPrice = price !== undefined
        ? price
        : unitPrice !== undefined
          ? unitPrice
          : Number(existingAd.price ?? existingAd.unit_price ?? existingAd.fixed_rate ?? 0);
      if (!Number.isFinite(effectiveEditPrice) || effectiveEditPrice <= 0) {
        return NextResponse.json({ error: 'Valid fixed price is required for fixed-rate ads.' }, { status: 400 });
      }

      const existingAsset = String(existingAd.asset_symbol || existingAd.asset || existingAd.crypto || existingAd.coin || 'USDT').toUpperCase().trim();
      const existingFiat = String(existingAd.fiat_symbol || existingAd.fiat_currency || existingAd.fiat || existingAd.currency || 'USD').toUpperCase().trim();
      const existingWasFixed = String(existingAd.rate_type || '').toLowerCase() === 'fixed' ||
        String(existingAd.pricing_type || '').toUpperCase() === 'FIXED' || existingAd.is_fixed === true;
      const existingPrice = Number(existingAd.price ?? existingAd.unit_price ?? existingAd.fixed_rate ?? 0);
      const fixedPricingChanged = !existingWasFixed
        || Math.abs(effectiveEditPrice - existingPrice) > 1e-8
        || effectiveAsset !== existingAsset
        || effectiveFiat !== existingFiat;

      // Editing terms, payment methods, or limits must not be blocked by a stale/missing
      // market quote when the existing fixed price and trading pair are unchanged.
      if (fixedPricingChanged) {
        const { data: marketRow, error: marketError } = await admin
          .from('crypto_market_prices')
          .select('price_in_fiat, updated_at')
          .eq('asset_symbol', effectiveAsset)
          .eq('fiat_symbol', effectiveFiat)
          .maybeSingle();

        if (marketError || !marketRow || !marketRow.price_in_fiat || Number(marketRow.price_in_fiat) <= 0) {
          return NextResponse.json(
            { error: `Market reference price is currently unavailable for ${effectiveAsset}/${effectiveFiat}. Please try again later.` },
            { status: 400 }
          );
        }

        const refPrice = Number(marketRow.price_in_fiat);
        const minAllowedPrice = refPrice * 0.50;
        const maxAllowedPrice = refPrice * 2.50;

        if (effectiveEditPrice < minAllowedPrice || effectiveEditPrice > maxAllowedPrice) {
          return NextResponse.json(
            {
              error: `Fixed price must be within -50% to +150% of the reference market price (${minAllowedPrice.toFixed(2)} - ${maxAllowedPrice.toFixed(2)} ${effectiveFiat}).`,
            },
            { status: 400 }
          );
        }
      }
    } else if (margin !== undefined) {
      if (!Number.isFinite(margin) || margin < -50 || margin > 150) {
        return NextResponse.json(
          { error: 'Margin percentage for dynamic pricing must be a finite number between -50% and +150%.' },
          { status: 400 }
        );
      }
    }

    const contentPatch: Record<string, unknown> = {};

    if (price !== undefined || body.unit_price !== undefined) {
      const effectivePrice = price !== undefined ? price : unitPrice;
      if (effectivePrice === undefined || !Number.isFinite(effectivePrice) || effectivePrice <= 0) {
        return NextResponse.json({ error: 'A finite positive advertisement price is required.' }, { status: 400 });
      }
      contentPatch.price = effectivePrice;
    }
    if (minAmount !== undefined) contentPatch.min_limit = minAmount;
    if (maxAmount !== undefined) contentPatch.max_limit = maxAmount;
    if (updatedAsset !== undefined && updatedAsset !== null && String(updatedAsset).trim()) {
      contentPatch.asset_symbol = String(updatedAsset).toUpperCase().trim();
    }
    if (updatedFiat !== undefined && updatedFiat !== null && String(updatedFiat).trim()) {
      contentPatch.fiat_symbol = String(updatedFiat).toUpperCase().trim();
    }
    if (body.rate_type !== undefined || body.pricing_type !== undefined || body.is_fixed !== undefined) {
      contentPatch.pricing_type = pricingType;
    }
    if (margin !== undefined) contentPatch.margin = margin;
    if (paymentMethods !== undefined) contentPatch.payment_methods = paymentMethods;
    if (termsText !== undefined) contentPatch.terms = termsText;
    if (directionFromPayload) contentPatch.direction = directionFromPayload;
    if (paymentWindow !== undefined) contentPatch.payment_window = paymentWindow;
    if (rawTags !== undefined) contentPatch.tags = rawTags.map((tag: string) => tag.trim());
    if (body.targeted_countries !== undefined) {
      if (!Array.isArray(body.targeted_countries) || body.targeted_countries.length > 100 ||
          body.targeted_countries.some((country: unknown) => typeof country !== 'string' || !/^[A-Za-z]{2,3}$/.test(country.trim()))) {
        return NextResponse.json({ error: 'Targeted countries must be an array of up to 100 valid country codes.' }, { status: 400 });
      }
      contentPatch.targeted_countries = body.targeted_countries.map((country: string) => country.trim().toUpperCase());
    }
    if (body.blocked_countries !== undefined) {
      if (!Array.isArray(body.blocked_countries) || body.blocked_countries.length > 100 ||
          body.blocked_countries.some((country: unknown) => typeof country !== 'string' || !/^[A-Za-z]{2,3}$/.test(country.trim()))) {
        return NextResponse.json({ error: 'Blocked countries must be an array of up to 100 valid country codes.' }, { status: 400 });
      }
      contentPatch.blocked_countries = body.blocked_countries.map((country: string) => country.trim().toUpperCase());
    }
    if (offerLabel !== undefined) contentPatch.offer_label = offerLabel;
    if (body.require_full_name_verified !== undefined) {
      if (typeof body.require_full_name_verified !== 'boolean') {
        return NextResponse.json({ error: 'require_full_name_verified must be a boolean.' }, { status: 400 });
      }
      contentPatch.require_full_name_verified = body.require_full_name_verified;
    }
    if (body.require_verified_users !== undefined) {
      if (typeof body.require_verified_users !== 'boolean') {
        return NextResponse.json({ error: 'require_verified_users must be a boolean.' }, { status: 400 });
      }
      contentPatch.require_verified_users = body.require_verified_users;
    }
    if (body.min_completed_trades !== undefined) {
      const minimumTrades = Number(body.min_completed_trades);
      if (!Number.isInteger(minimumTrades) || minimumTrades < 0 || minimumTrades > 1000000) {
        return NextResponse.json({ error: 'Minimum completed trades must be a whole number from 0 to 1000000.' }, { status: 400 });
      }
      contentPatch.min_completed_trades = minimumTrades;
    }
    if (body.auto_reply !== undefined) {
      if (typeof body.auto_reply !== 'string' || body.auto_reply.length > 2000) {
        return NextResponse.json({ error: 'Auto reply must be text of at most 2000 characters.' }, { status: 400 });
      }
      contentPatch.auto_reply = body.auto_reply;
    }

    if (Object.keys(contentPatch).length === 0) {
      return NextResponse.json({ error: 'No editable advertisement fields were supplied.' }, { status: 400 });
    }

    const contentUpdate = await updateAdContentAtomically(
      admin,
      existingAd,
      adId,
      { id: user.id, email: user.email, isAdmin },
      contentPatch
    );
    if (!contentUpdate.ok) {
      return NextResponse.json(
        { success: false, code: contentUpdate.code, error: contentUpdate.error },
        { status: contentUpdate.statusCode }
      );
    }

    const updatedRow = { ...existingAd, ...contentPatch };

    // 7. Invalidate Caches
    try {
      revalidatePath('/my-ads');
      revalidatePath('/buy');
      revalidatePath('/sell');
      revalidatePath(`/ad/${adId}`);
      revalidatePath(`/ads/${adId}`);
      revalidatePath(`/ads/edit/${adId}`);
      if (existingAd.id !== adId) {
        revalidatePath(`/ad/${existingAd.id}`);
        revalidatePath(`/ads/${existingAd.id}`);
      }
    } catch {}

    return NextResponse.json({ 
      success: true, 
      message: 'Ad updated successfully',
      data: updatedRow,
      updatedFields: {
        terms: termsText,
        payment_window: paymentWindow,
        offer_label: offerLabel,
        tags: rawTags,
        price: price ?? unitPrice,
        min_limit: minAmount,
        max_limit: maxAmount,
      }
    });
  } catch (err: unknown) {
    console.error('Error in PUT /api/ads/[adId]:', err);
    return NextResponse.json({ error: 'Failed to update ad' }, { status: 500 });
  }
}
