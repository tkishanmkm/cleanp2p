import React from 'react';
import { notFound } from 'next/navigation';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import UserProfileClient from './UserProfileClient';
import { getIdentityVerificationState } from '@/utils/userPrivacy';

interface PageProps {
  params: Promise<{ username: string }>;
}

export const dynamic = 'force-dynamic';

export default async function UserProfilePage({ params }: PageProps) {
  const rawParams = await Promise.resolve(params);
  const username = (rawParams?.username || '').replace(/^@/, '').trim();

  if (!username) return notFound();

  const supabase = getSupabaseAdminClient();
  const isUuid = /^[0-9a-fA-F-]{32,36}$/.test(username);

  // 1. Fetch only the reviewed public trader projection. Never read private
  // profile columns through the service-role client for a public profile route.
  const PUBLIC_PROFILE_COLUMNS = 'id, username, display_name, avatar_url, photo_url, country, is_verified, is_online, created_at, total_completed_trades, completed_trades, trade_volume, total_volume_usd, total_traded_usd, positive_feedback, negative_feedback, feedback_score, merchant_tier, avg_payment_time_mins, avg_payment_minutes, avg_pay_time, avg_release_time_mins, avg_release_minutes, avg_release_time, is_trading_eligible';
  let profileQuery = supabase.from('public_profiles').select(PUBLIC_PROFILE_COLUMNS);
  if (isUuid) {
    profileQuery = profileQuery.or(`id.eq.${username},username.ilike.${username}`);
  } else {
    profileQuery = profileQuery.ilike('username', username);
  }

  const { data: profile, error: profileError } = await profileQuery.maybeSingle();

  if (profileError || !profile) {
    return notFound();
  }

  // Trading eligibility is precomputed inside the restricted SQL view from
  // the authoritative account flags. A missing value fails closed.
  const hidePublicAds = profile.is_trading_eligible !== true;

  // 2. Fetch Active Ads listed by this user (both buy & sell)
  let userAds: any[] = [];
  try {
    const { data: adsData, error: adsError } = await supabase
      .from('ads')
      .select('id, public_ad_id, public_id, type, ad_type, trade_type, asset_symbol, asset, coin, crypto_currency, token_symbol, fiat_symbol, fiat_currency, currency, price, unit_price, fixed_price, fixed_rate, price_type, pricing_type, margin, margin_percentage, price_margin, total_amount, available_amount, min_amount, max_amount, min_limit, max_limit, payment_methods, is_active, active, status, created_at, terms, remarks, offer_label, label, payment_window, payment_window_minutes')
      .eq('user_id', profile.id)
      .neq('status', 'DELETED')
      .or('active.eq.true,is_active.eq.true,status.eq.active,status.eq.published')
      .order('created_at', { ascending: false })
      .limit(20);

    if (!adsError && Array.isArray(adsData)) {
      userAds = adsData;
    } else {
      // Fallback to p2p_ads if table is structured under view
      const { data: p2pAdsData } = await supabase
        .from('p2p_ads')
        .select('id, public_ad_id, ad_type, type, crypto_currency, coin, asset_symbol, fiat_currency, fiat_symbol, price, pricing_type, margin, min_limit, max_limit, min_trade_limit_usd, payment_method, payment_methods, terms, active, is_active, status, created_at')
        .eq('user_id', profile.id)
        .neq('status', 'DELETED')
        .or('active.eq.true,is_active.eq.true,status.eq.active,status.eq.published')
        .order('created_at', { ascending: false })
        .limit(20);
      if (Array.isArray(p2pAdsData)) {
        userAds = p2pAdsData;
      }
    }
  } catch (err) {
    console.warn('Error querying user ads:', err);
  }

  // A public profile must never query or serialize live wallet balances.
  // The published ad limits remain informational; the escrow RPC performs the
  // authoritative concurrent inventory check when a trade is initiated.

  // Keep the profile page visible as a tombstone, but never display ads for accounts
  // that the public projection marks as ineligible to trade.
  if (hidePublicAds) userAds = [];

  // Filter ads from visitor perspective and attach available crypto:
  // 1. If advertiser created a 'SELL' ad, the visitor BUYs crypto from advertiser -> "Buy Ads" tab
  const buyAds = userAds
    .filter((ad) => {
      const type = String(ad.type || ad.ad_type || ad.trade_type || '').toUpperCase();
      const adStatus = String(ad.status || '').toUpperCase();
      const hasActiveFlags = ad.is_active != null || ad.active != null;
      const isActive =
        !['INACTIVE', 'PAUSED', 'DELETED', 'SUSPENDED'].includes(adStatus) &&
        (hasActiveFlags
          ? ad.is_active === true || ad.active === true
          : ['ACTIVE', 'PUBLISHED'].includes(adStatus));
      return (type === 'SELL' || type === 'ONLINE_SELL' || type === '') && isActive;
    })
    .map((ad) => ({
      ...ad,
      // Use only the public inventory declared by this advertisement. Never
      // query or serialize the seller's live account wallet balance here.
      available_crypto: Number(ad.available_amount ?? ad.total_amount ?? -1),
    }));

  // 2. If advertiser created a 'BUY' ad, the visitor SELLs crypto to advertiser -> "Sell Ads" tab
  const sellAds = userAds
    .filter((ad) => {
      const type = String(ad.type || ad.ad_type || ad.trade_type || '').toUpperCase();
      const adStatus = String(ad.status || '').toUpperCase();
      const hasActiveFlags = ad.is_active != null || ad.active != null;
      const isActive =
        !['INACTIVE', 'PAUSED', 'DELETED', 'SUSPENDED'].includes(adStatus) &&
        (hasActiveFlags
          ? ad.is_active === true || ad.active === true
          : ['ACTIVE', 'PUBLISHED'].includes(adStatus));
      return (type === 'BUY' || type === 'ONLINE_BUY') && isActive;
    })
    .map((ad) => ({
      ...ad,
    }));

  // Public stats are served from the restricted public_profiles projection.
  // Do not load entire private trade rows, counterparties, exact timestamps or
  // amounts under the service role merely to recalculate public aggregates.
  const safeStatNumber = (value: unknown): number | null => {
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed < 1e15 ? parsed : null;
  };
  const completedTradeCount = Math.floor(
    safeStatNumber(profile.completed_trades ?? profile.total_completed_trades) ?? 0
  );
  const totalVolumeUSD = safeStatNumber(
    profile.trade_volume ?? profile.total_volume_usd ?? profile.total_traded_usd
  ) ?? 0;
  const averageMinutesToSeconds = (value: unknown, maxMinutes: number): number | null => {
    const minutes = safeStatNumber(value);
    if (minutes === null || minutes <= 0 || minutes > maxMinutes) return null;
    const seconds = Math.round(minutes * 60);
    return seconds >= 5 ? seconds : null;
  };
  const avgPayTimeSeconds = averageMinutesToSeconds(
    profile.avg_payment_time_mins ?? profile.avg_payment_minutes ?? profile.avg_pay_time,
    24 * 60,
  );
  const avgReleaseTimeSeconds = averageMinutesToSeconds(
    profile.avg_release_time_mins ?? profile.avg_release_minutes ?? profile.avg_release_time,
    48 * 60,
  );

  // 4. Fetch Feedbacks (Trade feedback received and given from public.feedback)
  let receivedFeedbacks: any[] = [];
  let givenFeedbacks: any[] = [];

  try {
    // A. Received feedbacks
    const { data: recFbData } = await supabase
      .from('feedback')
      .select('id, trade_id, rating, is_positive, comment, created_at, from_user, to_user, from_username')
      .eq('to_user', profile.id)
      .order('created_at', { ascending: false });

    if (Array.isArray(recFbData) && recFbData.length > 0) {
      const reviewerIds = Array.from(new Set(recFbData.map((f) => f.from_user).filter(Boolean)));
      let reviewerProfilesMap = new Map<string, any>();
      if (reviewerIds.length > 0) {
        const { data: revProfiles } = await supabase
          .from('public_profiles')
          .select('id, username, avatar_url, photo_url')
          .in('id', reviewerIds);
        if (revProfiles) {
          for (const p of revProfiles) {
            reviewerProfilesMap.set(p.id, p);
          }
        }
      }

      receivedFeedbacks = recFbData.map((f) => {
        const revProf = reviewerProfilesMap.get(f.from_user);
        const uname = revProf?.username || f.from_username || 'Trader';
        return {
          id: f.id,
          rating: f.rating,
          is_positive: f.is_positive === true || f.is_positive === 'true' || f.rating === 'positive',
          comment: f.comment,
          created_at: f.created_at,
          from_user_id: f.from_user,
          from_profile: {
            id: f.from_user,
            username: uname,
            avatar_url: revProf?.avatar_url || revProf?.photo_url || null,
          },
        };
      });
    }

    // B. Given feedbacks
    const { data: givFbData } = await supabase
      .from('feedback')
      .select('id, trade_id, rating, is_positive, comment, created_at, from_user, to_user, from_username')
      .eq('from_user', profile.id)
      .order('created_at', { ascending: false });

    if (Array.isArray(givFbData) && givFbData.length > 0) {
      const revieweeIds = Array.from(new Set(givFbData.map((f) => f.to_user).filter(Boolean)));
      let revieweeProfilesMap = new Map<string, any>();
      if (revieweeIds.length > 0) {
        const { data: targetProfiles } = await supabase
          .from('public_profiles')
          .select('id, username, avatar_url, photo_url')
          .in('id', revieweeIds);
        if (targetProfiles) {
          for (const p of targetProfiles) {
            revieweeProfilesMap.set(p.id, p);
          }
        }
      }

      givenFeedbacks = givFbData.map((f) => {
        const tgtProf = revieweeProfilesMap.get(f.to_user);
        const uname = tgtProf?.username || 'Trader';
        return {
          id: f.id,
          rating: f.rating,
          is_positive: f.is_positive === true || f.is_positive === 'true' || f.rating === 'positive',
          comment: f.comment,
          created_at: f.created_at,
          to_user_id: f.to_user,
          to_profile: {
            id: f.to_user,
            username: uname,
            avatar_url: tgtProf?.avatar_url || tgtProf?.photo_url || null,
          },
        };
      });
    }
  } catch (fbErr) {
    console.warn('Feedback query warning:', fbErr);
  }

  // 5. Compute Positive/Negative Feedback Summary
  const positiveFeedbacksCount = receivedFeedbacks.filter((f) => f.is_positive === true || f.is_positive === 'true' || (f.rating || '').toUpperCase() === 'POSITIVE').length;
  const negativeFeedbacksCount = receivedFeedbacks.filter((f) => f.is_positive === false || f.is_positive === 'false' || (f.rating || '').toUpperCase() === 'NEGATIVE').length;
  const totalFeedbackCount = receivedFeedbacks.length;
  const positiveRatio = totalFeedbackCount > 0 ? ((positiveFeedbacksCount / totalFeedbackCount) * 100).toFixed(0) : '100';

  // Publicly expose only the verified/unverified badge. Pending KYC status,
  // provider details and internal verification tier remain private.
  const verification = getIdentityVerificationState({ is_verified: profile.is_verified === true });
  const countryCode = (profile.country || 'US').toUpperCase();

  return (
    <UserProfileClient
      profile={{
        id: profile.id,
        username: profile.username || username,
        display_name: profile.display_name || null,
        avatar_url: profile.avatar_url || profile.photo_url || null,
        photo_url: profile.photo_url || profile.avatar_url || null,
        country: countryCode,
        created_at: profile.created_at || null,
        is_online: profile.is_online ?? false,
        merchant_tier: profile.merchant_tier || null,
        is_trading_eligible: !hidePublicAds,
        is_id_verified: verification.isVerified,
      }}
      buyAds={buyAds}
      sellAds={sellAds}
      receivedFeedbacks={receivedFeedbacks}
      givenFeedbacks={givenFeedbacks}
      stats={{
        completedTrades: completedTradeCount,
        tradeVolumeUSD: totalVolumeUSD,
        avgPayTimeSeconds: avgPayTimeSeconds,
        avgReleaseTimeSeconds: avgReleaseTimeSeconds,
        positiveFeedbacksCount,
        negativeFeedbacksCount,
        positiveRatio,
        totalFeedbackCount,
        blockedBy: 0,
        hasBlocked: 0,
      }}
    />
  );
}
