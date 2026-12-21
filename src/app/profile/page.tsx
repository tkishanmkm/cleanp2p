'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { 
  ShieldCheck, 
  User, 
  Clock, 
  Award, 
  Loader2, 
  Ban, 
  Unlock, 
  ThumbsUp, 
  ThumbsDown, 
  Star, 
  MailCheck, 
  Lock, 
  ExternalLink,
  ArrowLeft,
  MessageSquare,
  DollarSign,
  AlertCircle
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/components/providers/auth-provider';
import { useI18n, useAppLanguage } from '@/context/i18n-context';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { formatCurrencyValue, getIdentityVerificationState } from '@/utils/userPrivacy';
import { LocalizedText } from '@/components/i18n/localized-text';

interface AccountData {
  id: string;
  full_name: string;
  username: string;
  email: string;
  preferred_fiat: string;
  total_volume: number;
  completed_trades: number;
  avg_payment_time: number | null;
  avg_release_time: number | null;
  positive_rating_pct?: number | null;
  dob?: string;
  created_at?: string;
  is_2fa_enabled?: boolean;
  kyc_status?: string;
  verification_tier?: number | string;
  is_verified?: boolean;
  id_verified?: boolean;
  is_id_verified?: boolean;
}

export default function ProfilePage() {
  const appLocaleForFormatting = useAppLanguage();
  const { user, isLoading: authLoading } = useAuth();
  const { t, language } = useI18n();
  const [account, setAccount] = useState<AccountData | null>(null);
  const [loading, setLoading] = useState(true);
  const [blockedUsers, setBlockedUsers] = useState<any[]>([]);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const [feedbacks, setFeedbacks] = useState<any[]>([]);
  const [feedbackTab, setFeedbackTab] = useState<'received' | 'given'>('received');
  const [activeTab, setActiveTab] = useState<'overview' | 'blocked' | 'feedback'>('overview');

  const userId = user?.id || (user as any)?.uid;

  const loadProfileData = useCallback(async () => {
    if (!userId) {
      if (!authLoading) setLoading(false);
      return;
    }

    try {
      setLoading(true);
      const supabase = createClient();

      // 1. Fetch user profile
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('id, username, full_name, email, preferred_currency, preferred_fiat, dob, date_of_birth, created_at, is_2fa_enabled, is_mfa_enabled, kyc_status, verification_tier, is_verified, id_verified, avg_payment_time_mins, avg_payment_minutes, avg_pay_time, avg_release_time_mins, avg_release_minutes, avg_release_time')
        .eq('id', userId)
        .maybeSingle();

      if (profileError || !profile) {
        throw new Error('Profile information could not be loaded.');
      }

      // 2. Fetch live market prices from DB for conversion
      const { data: dbMarketPrices } = await supabase
        .from('crypto_market_prices')
        .select('asset_symbol, fiat_symbol, price_in_fiat');

      const marketRates: Record<string, number> = {};
      if (dbMarketPrices && dbMarketPrices.length > 0) {
        for (const mp of dbMarketPrices) {
          const assetSym = String(mp.asset_symbol || '').toUpperCase();
          const fiatSym = String(mp.fiat_symbol || '').toUpperCase();
          const price = Number(mp.price_in_fiat);
          if (!isNaN(price) && price > 0) {
            marketRates[`${assetSym}_${fiatSym}`] = price;
            if (assetSym === 'USDT') {
              marketRates[fiatSym] = price;
            }
          }
        }
      }

      // 3. Fetch live completed/released trades with full timestamp records
      let completedTradesCount = 0;
      let totalVolumeUSD = 0;

      const { data: userTrades } = await supabase
        .from('trades')
        .select('id, buyer_id, seller_id, fiat_amount, crypto_amount, amount, fiat_currency, crypto, asset_code, status, created_at, paid_at, released_at, completed_at')
        .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
        .in('status', ['completed', 'released', 'COMPLETED', 'RELEASED']);

      const paymentTimes: number[] = [];
      const releaseTimes: number[] = [];
      const processedTradeIds = new Set<string>();

      if (userTrades && userTrades.length > 0) {
        for (const t of userTrades) {
          if (!t.id || processedTradeIds.has(t.id)) continue;
          processedTradeIds.add(t.id);

          completedTradesCount += 1;

          const asset = String(t.asset_code || t.crypto || 'USDT').toUpperCase();
          const fiat = String(t.fiat_currency || 'USD').toUpperCase();
          const cryptoAmt = Number(t.crypto_amount ?? t.amount ?? 0);
          const fiatAmt = Number(t.fiat_amount ?? 0);

          let tradeUsd = 0;
          if (fiat === 'USD' && fiatAmt > 0) {
            tradeUsd = fiatAmt;
          } else if (asset === 'USDT' && cryptoAmt > 0) {
            tradeUsd = cryptoAmt;
          } else {
            const fiatToUsdRate = marketRates[fiat];
            if (fiatToUsdRate && fiatToUsdRate > 0 && fiatAmt > 0) {
              tradeUsd = fiatAmt / fiatToUsdRate;
            } else {
              const cryptoUsdRate = marketRates[`${asset}_USD`];
              if (cryptoUsdRate && cryptoUsdRate > 0 && cryptoAmt > 0) {
                tradeUsd = cryptoAmt * cryptoUsdRate;
              } else {
                console.warn(`[Profile Volume] Missing market rate for trade ${t.id} (${asset}/${fiat}), counted as 0`);
              }
            }
          }

          if (!isNaN(tradeUsd) && tradeUsd > 0) {
            totalVolumeUSD += tradeUsd;
          }

          // Average Paid Time: when user is buyer
          if (t.buyer_id === userId) {
            const paidTimeStr = t.paid_at;
            if (paidTimeStr && t.created_at) {
              const start = new Date(t.created_at).getTime();
              const end = new Date(paidTimeStr).getTime();
              const diffMin = (end - start) / (1000 * 60);
              if (diffMin >= 0 && diffMin <= 300) {
                paymentTimes.push(diffMin);
              }
            }
          }

          // Average Release Time: when user is seller
          if (t.seller_id === userId) {
            const releaseTimeStr = t.released_at || t.completed_at;
            const paidTimeStr = t.paid_at || t.created_at;
            if (releaseTimeStr && paidTimeStr) {
              const start = new Date(paidTimeStr).getTime();
              const end = new Date(releaseTimeStr).getTime();
              const diffMin = (end - start) / (1000 * 60);
              if (diffMin >= 0 && diffMin <= 300) {
                releaseTimes.push(diffMin);
              }
            }
          }
        }
      }

      // 4. Convert USD Volume into user's preferred currency
      const preferredFiat = String(profile?.preferred_currency || profile?.preferred_fiat || 'USD').toUpperCase();
      let displayVolume = totalVolumeUSD;

      if (preferredFiat !== 'USD') {
        const preferredRate = marketRates[preferredFiat] || marketRates[`USDT_${preferredFiat}`];
        if (preferredRate && preferredRate > 0) {
          displayVolume = totalVolumeUSD * preferredRate;
        } else {
          console.warn(`[Profile Volume] Rate for ${preferredFiat} unavailable, displaying raw USD`);
        }
      }

      // Compute real database averages (no fake placeholders)
      const realAvgPaymentTime = paymentTimes.length > 0
        ? Math.max(1, Math.round(paymentTimes.reduce((a, b) => a + b, 0) / paymentTimes.length))
        : ((profile?.avg_payment_time_mins ?? profile?.avg_payment_minutes ?? profile?.avg_pay_time) != null
          ? Math.round(Number(profile.avg_payment_time_mins ?? profile.avg_payment_minutes ?? profile.avg_pay_time))
          : null);

      const realAvgReleaseTime = releaseTimes.length > 0
        ? Math.max(1, Math.round(releaseTimes.reduce((a, b) => a + b, 0) / releaseTimes.length))
        : (profile?.avg_release_time != null ? Math.round(Number(profile.avg_release_time)) : null);

      // 3. Fetch Blocked Users
      const { data: blocks } = await supabase
        .from('user_blocks')
        .select('id, blocked_id, created_at')
        .eq('blocker_id', userId);

      if (blocks) {
        const blockedIds = Array.from(new Set(blocks.map((block: any) => block.blocked_id).filter(Boolean)));
        const { data: blockedProfiles } = blockedIds.length > 0
          ? await supabase
              .from('public_profiles')
              .select('id, username, avatar_url, photo_url')
              .in('id', blockedIds)
          : { data: [] };
        const blockedProfileMap = new Map((blockedProfiles || []).map((profile: any) => [profile.id, profile]));

        setBlockedUsers(blocks.map((b: any) => {
          const blockedProfile: any = blockedProfileMap.get(b.blocked_id);
          return {
            id: b.id,
            userId: b.blocked_id,
            username: blockedProfile?.username || 'Unknown User',
            avatarUrl: blockedProfile?.avatar_url || blockedProfile?.photo_url || null,
            blockedAt: b.created_at,
          };
        }));
      }

      // 4. Load feedback from both supported production stores. Newer review
      // submissions use feedbacks; the active trade-details flow uses legacy
      // feedback. Normalize both so given/received tabs show the same model.
      const [canonicalFeedbackResult, legacyFeedbackResult] = await Promise.all([
        supabase
          .from('feedbacks')
          .select('id, trade_id, reviewer_id, reviewee_id, is_positive, comment, created_at')
          .or(`reviewee_id.eq.${userId},reviewer_id.eq.${userId}`)
          .order('created_at', { ascending: false }),
        supabase
          .from('feedback')
          .select('id, trade_id, from_user, from_username, to_user, rating, is_positive, comment, created_at')
          .or(`to_user.eq.${userId},from_user.eq.${userId}`)
          .order('created_at', { ascending: false }),
      ]);

      const canonicalFeedback = Array.isArray(canonicalFeedbackResult.data)
        ? canonicalFeedbackResult.data
        : [];
      const legacyFeedback = Array.isArray(legacyFeedbackResult.data)
        ? legacyFeedbackResult.data.map((row: any) => ({
            ...row,
            reviewer_id: row.from_user,
            reviewee_id: row.to_user,
            is_positive: row.is_positive ?? String(row.rating || '').toLowerCase() === 'positive',
          }))
        : [];

      // Resolve reviewer/reviewee display data through the approved public view.
      // The private profiles table is owner-only and is not a public join target.
      const feedbackUserIds = Array.from(new Set(
        [...canonicalFeedback, ...legacyFeedback]
          .flatMap((row: any) => [row.reviewer_id, row.reviewee_id])
          .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
      ));
      const { data: feedbackProfiles } = feedbackUserIds.length > 0
        ? await supabase
            .from('public_profiles')
            .select('id, username, avatar_url, photo_url')
            .in('id', feedbackUserIds)
        : { data: [] };
      const feedbackProfileMap = new Map((feedbackProfiles || []).map((profile: any) => [profile.id, profile]));
      const attachFeedbackProfiles = (rows: any[]) => rows.map((row: any) => ({
        ...row,
        reviewer: feedbackProfileMap.get(row.reviewer_id) || (
          row.from_username ? { username: row.from_username, avatar_url: null } : null
        ),
        reviewee: feedbackProfileMap.get(row.reviewee_id) || null,
      }));

      const resolvedCanonicalFeedback = attachFeedbackProfiles(canonicalFeedback);
      const resolvedLegacyFeedback = attachFeedbackProfiles(legacyFeedback);

      const feedbackByTradeAndReviewer = new Map<string, any>();
      for (const row of resolvedCanonicalFeedback) {
        const key = `${row.trade_id}:${row.reviewer_id}`;
        feedbackByTradeAndReviewer.set(key, row);
      }
      // Prefer the legacy record when both stores contain the same review;
      // it carries the username/rating fields used by existing trade screens.
      for (const row of resolvedLegacyFeedback) {
        const key = `${row.trade_id}:${row.reviewer_id}`;
        feedbackByTradeAndReviewer.set(key, { ...feedbackByTradeAndReviewer.get(key), ...row });
      }
      const fb = Array.from(feedbackByTradeAndReviewer.values()).sort(
        (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
      );

      if (canonicalFeedbackResult.error || legacyFeedbackResult.error) {
        console.error('[PROFILE] Feedback source warning.', {
          canonicalCode: canonicalFeedbackResult.error?.code || null,
          legacyCode: legacyFeedbackResult.error?.code || null,
        });
      }

      let calculatedPositiveRatingPct: number | null = null;
      if (fb.length > 0) {
        setFeedbacks(fb);
        const received = fb.filter((f: any) => f.reviewee_id === userId);
        if (received.length > 0) {
          const positiveCount = received.filter((f: any) =>
            f.is_positive === true || f.is_positive === 'true' || String(f.rating || '').toLowerCase() === 'positive'
          ).length;
          calculatedPositiveRatingPct = Math.round((positiveCount / received.length) * 100);
        }
      } else {
        setFeedbacks([]);
      }
      setAccount({
        id: userId,
        full_name: profile?.full_name || (user as any)?.user_metadata?.full_name || profile?.username || 'Trader',
        username: profile?.username || (user as any)?.user_metadata?.username || 'user',
        email: user?.email || profile?.email || '',
        preferred_fiat: preferredFiat,
        total_volume: displayVolume,
        completed_trades: completedTradesCount,
        avg_payment_time: realAvgPaymentTime,
        avg_release_time: realAvgReleaseTime,
        positive_rating_pct: calculatedPositiveRatingPct,
        dob: profile?.dob || profile?.date_of_birth || 'Not provided',
        created_at: profile?.created_at || user?.rawUser?.created_at,
        is_2fa_enabled: Boolean(profile?.is_2fa_enabled || profile?.is_mfa_enabled),
        kyc_status: profile?.kyc_status || 'NOT_SUBMITTED',
        verification_tier: profile?.verification_tier || 1,
        is_verified: profile?.is_verified,
        id_verified: profile?.id_verified,
        is_id_verified: Boolean(profile.id_verified || profile.is_verified),
      });
    } catch (err) {
      console.error('Failed to load full private profile:', err);
    } finally {
      setLoading(false);
    }
  }, [userId, authLoading, user]);

  useEffect(() => {
    loadProfileData();
  }, [loadProfileData]);

  const handleUnblock = async (blockedUserId: string) => {
    setUnblockingId(blockedUserId);
    try {
      const res = await fetch('/api/user/block', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetUserId: blockedUserId, action: 'UNBLOCK' }),
      });

      if (res.ok) {
        setBlockedUsers((prev) => prev.filter((u) => u.userId !== blockedUserId));
      }
    } catch (e) {
      console.error('Unblock failed:', e);
    } finally {
      setUnblockingId(null);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-[500px] flex flex-col items-center justify-center gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <span className="text-xs text-muted-foreground font-medium">{t('profilePage.loading')}</span>
      </div>
    );
  }

  if (!user || !account) {
    return (
      <div className="max-w-md mx-auto my-16 p-8 bg-card border border-border rounded-3xl text-center space-y-4 shadow-xl">
        <div className="w-14 h-14 bg-primary/10 text-primary rounded-full flex items-center justify-center mx-auto border border-primary/20">
          <AlertCircle className="w-7 h-7" />
        </div>
        <h2 className="text-xl font-bold text-foreground">{t('profilePage.signInRequired')}</h2>
        <p className="text-xs text-muted-foreground">
          {t('profilePage.signInDescription')}
        </p>
        <Link
          href="/login"
          className="inline-flex items-center justify-center gap-2 w-full bg-primary hover:bg-primary/90 text-primary-foreground font-semibold py-2.5 px-4 rounded-xl text-xs transition shadow-sm"
        >
          {t('profilePage.goToLogin')}
        </Link>
      </div>
    );
  }

  const receivedFeedbacks = feedbacks.filter((f) => f.reviewee_id === userId);
  const givenFeedbacks = feedbacks.filter((f) => f.reviewer_id === userId);
  const displayedFeedbacks = feedbackTab === 'received' ? receivedFeedbacks : givenFeedbacks;

  return (
    <div className="max-w-5xl mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
      <Link href="/dashboard" className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium text-foreground hover:bg-muted transition-colors">
        <ArrowLeft className="h-4 w-4" /> {t('profilePage.backHome')}
      </Link>
      {/* Account Owner Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center p-6 bg-card border border-border rounded-3xl gap-4 shadow-xl">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl font-bold text-foreground">{t('profilePage.accountOwner')}</h1>
            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
              {t('profilePage.privateProfile')}
            </span>
            <Link
              href={`/users/${account.username}`}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1"
            >
              <span>{t('profilePage.viewPublic')}</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
          <p className="text-xs text-muted-foreground mt-1">
            {t('profilePage.loggedInAs').replace('{username}', account.username).replace('{email}', account.email)}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {account.is_2fa_enabled && (
            <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-3 py-1.5 rounded-xl border border-emerald-500/20 font-semibold">
              <ShieldCheck className="h-3.5 w-3.5" />
              {t('profilePage.protected2FA')}
            </span>
          )}
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex items-center gap-1.5 p-1 bg-muted border border-border rounded-2xl">
        <button
          type="button"
          onClick={() => setActiveTab('overview')}
          className={`flex-1 py-2 px-4 rounded-xl text-xs font-semibold transition cursor-pointer text-center ${
            activeTab === 'overview'
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          {t('profilePage.detailsPerformance')}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('blocked')}
          className={`flex-1 py-2 px-4 rounded-xl text-xs font-semibold transition cursor-pointer text-center flex items-center justify-center gap-1.5 ${
            activeTab === 'blocked'
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <span>{t('profilePage.blockedUsers')}</span>
          {blockedUsers.length > 0 && (
            <span className="px-2 py-0.2 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[10px]">
              {blockedUsers.length}
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('feedback')}
          className={`flex-1 py-2 px-4 rounded-xl text-xs font-semibold transition cursor-pointer text-center flex items-center justify-center gap-1.5 ${
            activeTab === 'feedback'
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:text-foreground'
          }`}
        >
          <span>{t('profilePage.feedbacks')}</span>
          <span className="px-2 py-0.2 rounded-full bg-muted text-muted-foreground text-[10px]">
            {feedbacks.length}
          </span>
        </button>
      </div>

      {/* Tab 1: Overview */}
      {activeTab === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Private Information */}
          <Card className="rounded-3xl border-border bg-card">
            <CardHeader className="pb-3 border-b border-border">
              <CardTitle className="text-sm font-bold flex items-center justify-between">
                <span className="flex items-center gap-2 text-foreground">
                  <User className="h-4 w-4 text-primary" /> {t('profilePage.privateInfo')}
                </span>
                <Link href="/settings" className="text-xs text-primary hover:underline">
                  {<LocalizedText value={"\r\n                  Edit in Settings →\r\n                "} />}</Link>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-4 text-xs">
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.legalName')}</span>
                <span className="font-semibold text-foreground">{account.full_name}</span>
              </div>
              <div className="flex min-w-0 items-center justify-between gap-3 py-1.5 border-b border-border">
                <span className="shrink-0 text-muted-foreground">{t('profilePage.usernameHandle')}</span>
                <span className="min-w-0 max-w-[62%] truncate whitespace-nowrap text-right font-mono font-semibold text-primary" title={`@${account.username}`}>@{account.username}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.emailAddress')}</span>
                <span className="font-semibold text-foreground">{account.email}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.dateOfBirth')}</span>
                <span className="font-medium text-foreground">{account.dob}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.preferredFiat')}</span>
                <span className="font-bold text-foreground">{account.preferred_fiat}</span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-muted-foreground">{t('profilePage.twoFactorAuth')}</span>
                <span className={`font-semibold ${account.is_2fa_enabled ? 'text-emerald-500' : 'text-muted-foreground'}`}>
                  {account.is_2fa_enabled ? t('profilePage.enabledAuthenticator') : t('profilePage.notEnabled')}
                </span>
              </div>
            </CardContent>
          </Card>

          {/* Trading Performance */}
          <Card className="rounded-3xl border-border bg-card">
            <CardHeader className="pb-3 border-b border-border">
              <CardTitle className="text-sm font-bold flex items-center gap-2 text-foreground">
                <Award className="h-4 w-4 text-primary" /> {t('profilePage.tradingPerformance')}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 pt-4 text-xs">
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.totalVolume')}</span>
                <span className="font-bold text-foreground">
                  {formatCurrencyValue(account.total_volume, account.preferred_fiat)}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.completedTrades')}</span>
                <span className="font-bold text-foreground">{account.completed_trades}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.avgPaymentTime')}</span>
                <span className="font-medium text-foreground">
                  {account.avg_payment_time !== null ? `${account.avg_payment_time} min` : '—'}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.avgReleaseTime')}</span>
                <span className="font-medium text-foreground">
                  {account.avg_release_time !== null ? `${account.avg_release_time} min` : '—'}
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-border">
                <span className="text-muted-foreground">{t('profilePage.positiveFeedback')}</span>
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {account.positive_rating_pct !== null && account.positive_rating_pct !== undefined ? `${account.positive_rating_pct}%` : '—'}
                </span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-muted-foreground">{t('profilePage.verificationTier')}</span>
                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                  {getIdentityVerificationState(account).tierLabel}
                </span>
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Tab 2: Blocked Users */}
      {activeTab === 'blocked' && (
        <Card className="rounded-3xl border-border bg-card">
          <CardHeader className="border-b border-border">
            <CardTitle className="text-sm font-bold flex items-center justify-between text-foreground">
              <span className="flex items-center gap-2">
                <Ban className="h-4 w-4 text-rose-500" /> {t('profilePage.blockedUsersList')}
              </span>
              <span className="text-xs text-muted-foreground font-normal">
                {t('profilePage.blockedCount').replace('{count}', String(blockedUsers.length))}
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-4">
            {blockedUsers.length === 0 ? (
              <div className="py-12 text-center text-muted-foreground text-xs">
                {t('profilePage.noBlockedUsers')}
              </div>
            ) : (
              <div className="divide-y divide-border">
                {blockedUsers.map((u) => (
                  <div key={u.id} className="min-w-0 py-3 flex items-center justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className="w-8 h-8 rounded-full bg-muted flex items-center justify-center font-bold text-xs shrink-0">
                        {u.username.substring(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="max-w-full truncate whitespace-nowrap text-xs font-bold text-foreground" title={`@${u.username}`}>@{u.username}</p>
                        <p className="text-[10px] text-muted-foreground">{t('profilePage.blockedOn').replace('{date}', new Date(u.blockedAt).toLocaleDateString(language))}</p>
                      </div>
                    </div>

                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleUnblock(u.userId)}
                      disabled={unblockingId === u.userId}
                      className="text-xs h-8 px-3 text-foreground hover:bg-muted"
                    >
                      {unblockingId === u.userId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <><Unlock className="h-3.5 w-3.5 mr-1" /> {t('profilePage.unblock')}</>}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Tab 3: Feedback */}
      {activeTab === 'feedback' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 bg-muted p-1 rounded-xl text-xs">
              <button
                type="button"
                onClick={() => setFeedbackTab('received')}
                className={`px-3 py-1 rounded-lg font-semibold transition cursor-pointer ${
                  feedbackTab === 'received' 
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('profilePage.feedbackReceived').replace('{count}', String(receivedFeedbacks.length))}
              </button>
              <button
                type="button"
                onClick={() => setFeedbackTab('given')}
                className={`px-3 py-1 rounded-lg font-semibold transition cursor-pointer ${
                  feedbackTab === 'given' 
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t('profilePage.feedbackGiven').replace('{count}', String(givenFeedbacks.length))}
              </button>
            </div>
          </div>

          {displayedFeedbacks.length === 0 ? (
            <div className="p-12 text-center rounded-3xl bg-card border border-border text-muted-foreground text-xs">
              {t('profilePage.noFeedbackRecords')}
            </div>
          ) : (
            <div className="space-y-3">
              {displayedFeedbacks.map((fb) => {
                const counterparty = feedbackTab === 'received' ? fb.reviewer : fb.reviewee;
                const isPositive = fb.is_positive === true || fb.is_positive === 'true' || fb.feedback_type === 'POSITIVE' || fb.rating === 'positive' || (typeof fb.rating === 'number' && fb.rating >= 4);

                return (
                  <div
                    key={fb.id}
                    className="p-4 rounded-2xl bg-card border border-border flex items-start gap-3.5"
                  >
                    <div className={`p-2 rounded-xl shrink-0 ${isPositive ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'}`}>
                      {isPositive ? <ThumbsUp className="h-4 w-4" /> : <ThumbsDown className="h-4 w-4" />}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <Link 
                          href={`/users/${counterparty?.username || 'trader'}`}
                          className="min-w-0 max-w-[65%] truncate whitespace-nowrap text-xs font-bold text-foreground hover:underline"
                          title={`@${counterparty?.username || 'Trader'}`}
                        >
                          @{counterparty?.username || 'Trader'}
                        </Link>
                        <span className="text-[10px] text-muted-foreground font-mono">
                          {fb.created_at ? new Date(fb.created_at).toLocaleDateString(appLocaleForFormatting) : ''}
                        </span>
                      </div>

                      <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                        {fb.comment || (isPositive ? t('profilePage.smoothTransactionComment') : t('profilePage.disputedTradeComment'))}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
