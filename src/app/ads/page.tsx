'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { createClient } from '@/utils/supabase/client';
import { useI18n } from '@/context/i18n-context';
import { getPublicHandle, parsePaymentMethods, getUserStatusText } from '@/utils/userPrivacy';
import { Loader2, ArrowRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export default function AdsListPage() {
  const { t, language } = useI18n();
  const [ads, setAds] = useState<any[]>([]);
  const formatPublicCurrency = (amount: number, currency?: string | null) => {
    const code = (currency || 'USD').toUpperCase();
    try {
      return new Intl.NumberFormat(language, { style: 'currency', currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
    } catch {
      return code + ' ' + Number(amount || 0).toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
  };
  const localizePresence = (raw: string) => {
    if (raw === 'Online') return t('p2pAdCard.online');
    if (raw === 'Offline') return t('p2pAdCard.offline');
    const match = raw.match(/^Last seen (\d+)(m|h|d) ago$/);
    if (!match) return raw;
    const key = match[2] === 'm' ? 'lastSeenMinutes' : match[2] === 'h' ? 'lastSeenHours' : 'lastSeenDays';
    return t('p2pAdCard.' + key).replace('{count}', match[1]);
  };
  const [loading, setLoading] = useState(true);
  // Refresh allowlisted public online flags while the listing stays open.
  const publicUserIdKey = Array.from(new Set(ads.map((ad) => ad.user_id).filter((id): id is string => typeof id === 'string' && id.length > 0))).sort().join(',');
  useEffect(() => {
    if (!publicUserIdKey) return;
    const userIds = publicUserIdKey.split(',');
    const refreshPresence = async () => {
      try {
        const { data, error } = await createClient().from('public_profiles').select('id, is_online').in('id', userIds);
        if (error || !data) return;
        const onlineById = new Map(data.map((profile) => [profile.id, profile.is_online]));
        setAds((current) => {
          let changed = false;
          const next = current.map((ad) => {
            const isOnline = onlineById.get(ad.user_id);
            if (typeof isOnline !== 'boolean' || ad.profiles?.is_online === isOnline) return ad;
            changed = true;
            return { ...ad, profiles: { ...ad.profiles, id: ad.user_id, is_online: isOnline } };
          });
          return changed ? next : current;
        });
      } catch {
        // Preserve the last known public status; the TTL expires it server-side.
      }
    };
    void refreshPresence();
    const interval = window.setInterval(() => void refreshPresence(), 30_000);
    return () => window.clearInterval(interval);
  }, [publicUserIdKey]);

  useEffect(() => {
    async function loadAds() {
      setLoading(true);
      const supabase = createClient();
      const attachPublicPresence = async (rows: any[]) => {
        const userIds = Array.from(new Set(rows.map((row) => row.user_id).filter((id): id is string => typeof id === 'string' && id.length > 0)));
        if (userIds.length === 0) return rows.map((row) => ({ ...row, profiles: null }));
        const { data: publicProfiles, error: presenceError } = await supabase.from('public_profiles').select('id, username, is_online').in('id', userIds);
        if (presenceError && process.env.NODE_ENV !== 'production') console.warn('Public trader presence is temporarily unavailable.');
        const profilesById = new Map((publicProfiles || []).map((profile) => [profile.id, profile]));
        return rows.map((row) => ({ ...row, profiles: profilesById.get(row.user_id) || null }));
      };
      const columns = 'id, user_id, type, asset_symbol, fiat_symbol, price, min_limit, max_limit, total_amount, payment_methods, is_active, created_at';
      const { data, error } = await supabase.from('ads').select(columns).eq('is_active', true).order('created_at', { ascending: false });
      if (data && !error) {
        setAds(await attachPublicPresence(data));
      } else {
        const { data: p2pData } = await supabase.from('p2p_ads').select(columns).eq('is_active', true).order('created_at', { ascending: false });
        if (p2pData) setAds(await attachPublicPresence(p2pData));
      }
      setLoading(false);
    }

    loadAds();
  }, []);

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">{t('publicAdsPage.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('publicAdsPage.description')}</p>
        </div>
        <Button asChild>
          <Link href="/ads/create">{t('publicAdsPage.createAd')}</Link>
        </Button>
      </div>

      {loading ? (
        <div className="p-12 text-center">
          <Loader2 className="h-8 w-8 animate-spin mx-auto text-primary" />
          <span className="text-xs text-muted-foreground mt-2 block">{t('publicAdsPage.loadingOffers')}</span>
        </div>
      ) : ads.length === 0 ? (
        <div className="p-12 text-center border border-dashed rounded-2xl bg-card">
          <p className="text-sm text-muted-foreground">{t('publicAdsPage.noActiveAds')}</p>
        </div>
      ) : (
        <div className="space-y-4">
          {ads.map((ad) => {
            const displayUsername = ad.profiles?.username ? getPublicHandle(ad.profiles) : '@' + t('counterpartyPanel.fallbackTrader');
            const methods = parsePaymentMethods(ad.payment_methods);
            const status = localizePresence(getUserStatusText(ad.profiles?.is_online, null));

            return (
              <div
                key={ad.id}
                className="p-5 rounded-2xl border border-border bg-card flex flex-col md:flex-row md:items-center justify-between gap-4 transition hover:border-primary/50"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-foreground text-base">
                      {displayUsername}
                    </span>
                    <span className="text-[11px] text-muted-foreground font-mono">
                      ({status})
                    </span>
                    <Badge variant={ad.type?.toLowerCase() === 'sell' ? 'default' : 'secondary'}>
                      {ad.type?.toLowerCase() === 'sell' ? t('publicAdsPage.sell') : t('publicAdsPage.buy')} {ad.asset_symbol}
                    </Badge>
                  </div>

                  <div className="text-xs text-muted-foreground space-x-2">
                    <span>
                      {t('publicAdsPage.limits')} {formatPublicCurrency(Number(ad.min_limit), ad.fiat_symbol)} -{' '}
                      {formatPublicCurrency(Number(ad.max_limit), ad.fiat_symbol)}
                    </span>
                    <span>•</span>
                    <span>
                      {t('publicAdsPage.available')} {Number(ad.total_amount || 0).toLocaleString(language, { minimumFractionDigits: 4, maximumFractionDigits: 4 })} {ad.asset_symbol}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1 pt-1">
                    {methods.map((method, idx) => (
                      <Badge key={idx} variant="outline" className="text-[10px]">
                        {method}
                      </Badge>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between md:flex-col md:items-end gap-2">
                  <div className="text-right">
                    <span className="text-xs text-muted-foreground uppercase block font-medium">{t('publicAdsPage.price')}</span>
                    <span className="text-xl font-bold text-foreground">
                      {formatPublicCurrency(Number(ad.price), ad.fiat_symbol)}
                    </span>
                  </div>

                  <Button asChild size="sm">
                    <Link href={`/ad/${ad.id}`}>
                      {ad.type?.toLowerCase() === 'sell' ? t('publicAdsPage.buy') : t('publicAdsPage.sell')} <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
