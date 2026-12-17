'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { TradeDetails, formatTradeId } from '@/components/trade/trade-details';
import { TradeChat } from '@/components/trade/trade-chat';
import { CounterpartyInfoPanel } from '@/components/trade/counterparty-info-panel';
import OnboardingGuard from '@/components/OnboardingGuard';
import { useAdminStatus } from '@/hooks/use-admin-status';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { FileText, MessageSquare } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useI18n } from '@/context/i18n-context';
import { P2PSafetyBanner } from '@/components/p2p/P2PSafetyBanner';

export default function TradePage() {
  const params = useParams();
  const tradeIdParam = (params?.id || params?.tradeId) as string;
  const supabase = createClient();
  const { isAdmin } = useAdminStatus();
  const { t } = useI18n();

  const [trade, setTrade] = useState<any>(null);
  const [ad, setAd] = useState<any>(null);
  const [opponent, setOpponent] = useState<any>(null);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isCounterpartyOpen, setIsCounterpartyOpen] = useState(false);
  const [completedTradesWithUser, setCompletedTradesWithUser] = useState(0);

  // Mobile active view toggle ('details' | 'chat')
  const [mobileActiveTab, setMobileActiveTab] = useState<'details' | 'chat'>('details');

  const loadTradeData = useCallback(async () => {
    if (!tradeIdParam) return;

    try {
      // 1. Get authenticated user
      const {
        data: { user },
        error: authErr
      } = await supabase.auth.getUser();

      if (authErr || !user) {
        setError('AUTH_REQUIRED');
        setLoading(false);
        return;
      }
      setCurrentUser(user);

      // 2. Fetch trade details defensively
      const cleanParam = (tradeIdParam || '').trim();
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cleanParam);
      let tradeData: any = null;

      if (isUuid) {
        try {
          const { data } = await supabase.from('trades').select('*').eq('id', cleanParam).maybeSingle();
          if (data) tradeData = data;
        } catch {}
      }

      if (!tradeData) {
        try {
          const { data } = await supabase.from('trades').select('*').eq('trade_id', cleanParam).maybeSingle();
          if (data) tradeData = data;
        } catch {}
      }

      if (!tradeData && !isUuid) {
        try {
          const { data } = await supabase.from('trades').select('*').eq('public_id', cleanParam).maybeSingle();
          if (data) tradeData = data;
        } catch {}
      }

      if (!tradeData) {
        setError('TRADE_NOT_FOUND');
        setLoading(false);
        return;
      }

      if (tradeData) {
        setTrade(tradeData);

        // If accessed via UUID or legacy ID, canonicalize browser URL to 12-char trade ID seamlessly
        const canonicalTradeId = tradeData.trade_id || tradeData.public_id;
        if (canonicalTradeId && cleanParam !== canonicalTradeId && typeof window !== 'undefined') {
          window.history.replaceState(null, '', `/trade/${canonicalTradeId}`);
        }
      }

      // 3. Determine counterparty & role
      const isBuyer = user.id === (tradeData.buyer_id || tradeData.buyerId);
      const opponentId = isBuyer ? (tradeData.seller_id || tradeData.sellerId) : (tradeData.buyer_id || tradeData.buyerId);

      // 4. Fetch Counterparty Profile
      if (opponentId) {
        const { data: opponentProfile } = await supabase
          .from('public_profiles')
          .select('id, username, display_name, country, avatar_url, photo_url, feedback_score, positive_feedback, negative_feedback, completed_trades, created_at, is_online')
          .eq('id', opponentId)
          .maybeSingle();

        if (opponentProfile) {
          setOpponent({
            id: opponentProfile.id,
            userId: opponentProfile.username || opponentProfile.display_name || 'Trader',
            username: opponentProfile.username || opponentProfile.display_name || 'Trader',
            display_name: opponentProfile.display_name,
            country: opponentProfile.country,
            photoURL: opponentProfile.photo_url || opponentProfile.avatar_url || `/api/media/avatar/${opponentProfile.id}`,
            photo_url: opponentProfile.photo_url || opponentProfile.avatar_url || `/api/media/avatar/${opponentProfile.id}`,
            avatar_url: opponentProfile.avatar_url || opponentProfile.photo_url || `/api/media/avatar/${opponentProfile.id}`,
            feedbackScore: opponentProfile.feedback_score,
            positiveFeedback: opponentProfile.positive_feedback,
            negativeFeedback: opponentProfile.negative_feedback,
            completedTrades: opponentProfile.completed_trades,
            createdAt: opponentProfile.created_at,
            is_online: opponentProfile.is_online === true,
            last_seen: null,
            last_seen_at: null,
            last_active: null,
            lastActive: null
          });
        } else {
          setOpponent({
            id: opponentId,
            userId: isBuyer ? 'Seller' : 'Buyer',
            username: isBuyer ? 'Seller' : 'Buyer'
          });
        }

        // Fetch completed trades count between these two users
        const { count } = await supabase
          .from('trades')
          .select('*', { count: 'exact', head: true })
          .eq('status', 'released')
          .or(`and(buyer_id.eq.${user.id},seller_id.eq.${opponentId}),and(buyer_id.eq.${opponentId},seller_id.eq.${user.id})`);

        if (count !== null) {
          setCompletedTradesWithUser(count);
        }
      }

      // 5. Fetch Ad details defensively across tables (p2p_ads & ads) and fallback references
      const rawAdRef = tradeData.ad_id || tradeData.adId || tradeData.public_ad_id || tradeData.ad_public_id || tradeData.ad;
      let adResult: any = null;

      const isUuidAd = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(rawAdRef || '').trim());

      if (rawAdRef) {
        if (isUuidAd) {
          try {
            const { data } = await supabase.from('p2p_ads').select('*').eq('id', String(rawAdRef).trim()).maybeSingle();
            if (data) adResult = data;
          } catch {}
          if (!adResult) {
            try {
              const { data } = await supabase.from('ads').select('*').eq('id', String(rawAdRef).trim()).maybeSingle();
              if (data) adResult = data;
            } catch {}
          }
        }
        if (!adResult) {
          try {
            const { data } = await supabase.from('p2p_ads').select('*').eq('public_ad_id', String(rawAdRef).trim()).maybeSingle();
            if (data) adResult = data;
          } catch {}
        }
      }

      // Fallback: If ad still not found by direct ID, search participants' recent ad matching the trade crypto & fiat
      if (!adResult) {
        const adTables = ['p2p_ads', 'ads'] as const;
        const participantIds = [tradeData.seller_id, tradeData.buyer_id, tradeData.sellerId, tradeData.buyerId].filter(Boolean);
        for (const pId of participantIds) {
          if (adResult) break;
          for (const table of adTables) {
            if (adResult) break;
            try {
              const cryptoSym = tradeData.crypto || tradeData.asset_symbol || tradeData.coin || 'USDT';
              const { data: matchedAd } = await supabase
                .from(table)
                .select('*')
                .eq('user_id', pId)
                .ilike('asset_symbol', cryptoSym)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();

              if (matchedAd) adResult = matchedAd;
            } catch {}
          }
        }
      }

      if (adResult) {
        setAd(adResult);
      } else {
        // Construct ad metadata from trade record
        const fallbackAdId = tradeData.ad_id || tradeData.public_ad_id || tradeData.ad_public_id || tradeData.adId || tradeData.ad || '';
        setAd({
          id: fallbackAdId,
          public_id: fallbackAdId,
          public_ad_id: fallbackAdId,
          terms: tradeData.terms || tradeData.seller_terms || tradeData.terms_conditions || '',
          terms_conditions: tradeData.terms_conditions || tradeData.terms || tradeData.seller_terms || '',
          offer_label: tradeData.offer_label || tradeData.label || '',
          tags: tradeData.tags || tradeData.ad_tags || tradeData.offer_tags || [],
          ad_tags: tradeData.ad_tags || tradeData.tags || tradeData.offer_tags || [],
          payment_methods: tradeData.payment_methods || (tradeData.payment_method ? [tradeData.payment_method] : []),
        });
      }
    } catch (err: any) {
      console.error('Error loading trade:', err);
      setError(err.message || t('tradeRoomPage.unableToLoad'));
    } finally {
      setLoading(false);
    }
  }, [tradeIdParam, supabase, t]);

  useEffect(() => {
    loadTradeData();

    // Subscribe to trade updates
    const pageTopic = `trade-page-${tradeIdParam}-${Math.random().toString(36).substring(2, 9)}`;
    const tradeChannel = supabase
      .channel(pageTopic)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'trades' },
        (payload) => {
          if (
            payload.new?.id === tradeIdParam ||
            payload.new?.trade_id === tradeIdParam ||
            payload.new?.public_id === tradeIdParam ||
            (trade?.id && payload.new?.id === trade.id)
          ) {
            setTrade((prev: any) => ({ ...prev, ...payload.new }));
          }
        }
      )
      .subscribe();

    const handleTradeUpdated = (e: any) => {
      if (e?.detail) {
        setTrade((prev: any) => (prev ? { ...prev, ...e.detail } : prev));
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('trade-updated', handleTradeUpdated);
    }

    return () => {
      supabase.removeChannel(tradeChannel);
      if (typeof window !== 'undefined') {
        window.removeEventListener('trade-updated', handleTradeUpdated);
      }
    };
  }, [tradeIdParam, loadTradeData, supabase, trade?.id]);

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-4">
        <div className="w-full max-w-5xl space-y-4">
          <Skeleton className="h-16 w-full" />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <Skeleton className="h-[550px] w-full" />
            <Skeleton className="h-[550px] w-full" />
          </div>
        </div>
      </div>
    );
  }

  if (error || !trade) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center text-destructive p-4">
        <p className="text-base font-semibold mb-2">{error === 'AUTH_REQUIRED' ? t('tradeRoomPage.signInRequired') : error === 'TRADE_NOT_FOUND' ? t('tradeRoomPage.tradeNotFound') : error || t('tradeRoomPage.unableToLoad')}</p>
      </div>
    );
  }

  const isBuyer = currentUser?.id === (trade.buyer_id || trade.buyerId);
  const currentUserRole: 'buy' | 'sell' = isBuyer ? 'buy' : 'sell';
  const sellerTerms = ad?.terms || trade.terms || trade.seller_terms;

  return (
    <OnboardingGuard>
      <div className="flex-1 min-h-0 flex flex-col h-full overflow-hidden bg-background text-foreground">
        <div className="px-3 sm:px-4 pt-2 max-w-7xl mx-auto w-full shrink-0 max-h-48 overflow-y-auto">
          <P2PSafetyBanner showPaymentReleaseRules tradeId={trade?.id} />
        </div>
        {/* Desktop View: Dual-pane side-by-side filling height with independent scrolling */}
        <div className="hidden lg:flex flex-1 min-h-0 p-4 max-w-7xl mx-auto w-full">
          <div className="w-full h-full grid grid-cols-12 border border-border/80 rounded-2xl overflow-hidden bg-card shadow-sm min-h-0">
            {/* Left Column: Trade Details */}
            <div className="lg:col-span-5 border-r border-border/80 flex flex-col h-full min-h-0 overflow-hidden">
              <TradeDetails
                trade={trade}
                ad={ad}
                currentUserRole={currentUserRole}
              />
            </div>

            {/* Right Column: Encrypted Escrow Chat */}
            <div className="lg:col-span-7 flex flex-col h-full min-h-0 overflow-hidden">
              <TradeChat
                currentUserId={currentUser.id}
                trade={trade}
                opponent={opponent}
                isAdmin={isAdmin}
                sellerTerms={sellerTerms}
                onInfoClick={() => setIsCounterpartyOpen(true)}
              />
            </div>
          </div>
        </div>

        {/* Mobile View: Scrollable middle content between top navigation header and bottom footer */}
        <div className="lg:hidden flex-1 min-h-0 flex flex-col overflow-hidden relative">
          <div className="flex-1 min-h-0 h-full overflow-hidden flex flex-col bg-card">
            {mobileActiveTab === 'details' ? (
              <div className="h-full flex flex-col min-h-0 overflow-hidden">
                <TradeDetails
                  trade={trade}
                  ad={ad}
                  currentUserRole={currentUserRole}
                />
              </div>
            ) : (
              <div className="h-full flex flex-col min-h-0 overflow-hidden">
                <TradeChat
                  currentUserId={currentUser.id}
                  trade={trade}
                  opponent={opponent}
                  isAdmin={isAdmin}
                  sellerTerms={sellerTerms}
                  onInfoClick={() => setIsCounterpartyOpen(true)}
                />
              </div>
            )}
          </div>

          {/* Mobile Bottom Footer: Fixed Tabs for Trade Details and Trade Chat */}
          <footer className="shrink-0 border-t border-border bg-card/95 backdrop-blur-md px-3 py-2 shadow-lg z-30">
            <nav aria-label={t('tradeRoomPage.navLabel')} className="flex items-center gap-2 max-w-md mx-auto">
              <Button
                id="trade-tab-details-btn"
                variant={mobileActiveTab === 'details' ? 'default' : 'ghost'}
                size="default"
                onClick={() => setMobileActiveTab('details')}
                className={cn(
                  'flex-1 h-11 text-xs sm:text-sm font-bold gap-2 rounded-xl transition-all shadow-xs',
                  mobileActiveTab === 'details'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/80'
                )}
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span>{t('tradeRoomPage.detailsTab')}</span>
              </Button>
              <Button
                id="trade-tab-chat-btn"
                variant={mobileActiveTab === 'chat' ? 'default' : 'ghost'}
                size="default"
                onClick={() => setMobileActiveTab('chat')}
                className={cn(
                  'flex-1 h-11 text-xs sm:text-sm font-bold gap-2 rounded-xl transition-all shadow-xs',
                  mobileActiveTab === 'chat'
                    ? 'bg-primary text-primary-foreground'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/80'
                )}
              >
                <MessageSquare className="h-4 w-4 shrink-0" />
                <span>{t('tradeRoomPage.chatTab')}</span>
              </Button>
            </nav>
          </footer>
        </div>

        {/* Counterparty Inspection Drawer */}
        <CounterpartyInfoPanel
          user={opponent}
          open={isCounterpartyOpen}
          onOpenChange={setIsCounterpartyOpen}
          completedTradesWithUser={completedTradesWithUser}
          activeTradeId={trade?.id}
        />
      </div>
    </OnboardingGuard>
  );
}
