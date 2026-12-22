'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { ShieldAlert, AlertTriangle, CheckCircle2, Clock, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/context/i18n-context';
import { LocalizedText } from '@/components/i18n/localized-text';

type SafetyStatusResponse = {
  success: boolean;
  capacity?: {
    activeCount: number;
    maxActiveTrades: number;
    remainingSlots: number;
    capacityReached: boolean;
    activeTradeIds: string[];
  };
  restrictions?: Array<{
    id: string;
    scope: string;
    reasonCode: string;
    reasonDetail: string;
    startsAt: string;
    expiresAt: string | null;
    requiresAdminReview: boolean;
  }>;
  pausedAds?: Array<{
    public_ad_id?: string;
    pause_reason?: string;
    status?: string;
  }>;
  reputation?: {
    completion_rate?: number;
    completed_orders?: number;
    valid_orders?: number;
    meets_advertiser_floor?: boolean;
  };
};

export function P2PSafetyBanner({
  showPaymentReleaseRules = false,
  tradeId,
}: {
  showPaymentReleaseRules?: boolean;
  tradeId?: string;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<SafetyStatusResponse | null>(null);
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealTargetId, setAppealTargetId] = useState<string | null>(null);
  const [appealReason, setAppealReason] = useState('');
  const [appealFeedback, setAppealFeedback] = useState<string | null>(null);
  const [utrRef, setUtrRef] = useState('');
  const [payerName, setPayerName] = useState('');
  const [proofResult, setProofResult] = useState<{
    duplicate: boolean;
    mismatch: boolean;
    warning?: string;
  } | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/p2p/safety-status', { cache: 'no-store', credentials: 'include' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.success) setStatus(json);
    } catch {
      // Fail quietly on unauthenticated pages
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleSubmitAppeal = async (e: React.FormEvent) => {
    e.preventDefault();
    setAppealFeedback(null);
    const res = await fetch('/api/p2p/appeals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        restrictionId: appealTargetId,
        tradeId: tradeId || null,
        reason: appealReason,
      }),
    });
    if (res.ok) {
      setAppealFeedback(t('p2pSafety.appealSubmitted'));
      setAppealReason('');
      setAppealOpen(false);
      await loadStatus();
    } else {
      const j = await res.json().catch(() => null);
      setAppealFeedback(j?.error || t('common.error'));
    }
  };

  const handleProofCheck = async () => {
    if (!tradeId) return;
    const res = await fetch(`/api/trades/${encodeURIComponent(tradeId)}/payment-proof`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        referenceNumber: utrRef,
        claimedPayerName: payerName,
      }),
    });
    const j = await res.json().catch(() => null);
    if (res.ok && j?.claim) {
      setProofResult({
        duplicate: Boolean(j.claim.duplicate_reference_detected || j.claim.duplicate_receipt_detected),
        mismatch: j.claim.payer_name_match_status === 'mismatch_flagged',
        warning: j.manualReleaseWarning,
      });
    }
  };

  const cap = status?.capacity;
  const activeRestrictions = status?.restrictions || [];
  const rep = status?.reputation;

  return (
    <div className="space-y-3" data-testid="p2p-safety-banner">
      {cap && (
        <div
          className={`rounded-xl border p-3.5 text-sm ${
            cap.capacityReached
              ? 'border-rose-500/40 bg-rose-50/70 dark:bg-rose-950/30 text-rose-900 dark:text-rose-100'
              : 'border-border bg-card text-card-foreground'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {cap.capacityReached ? (
                <AlertTriangle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              )}
              <span>
                {cap.capacityReached
                  ? t('p2pSafety.limitReachedTitle', { count: cap.activeCount, max: cap.maxActiveTrades })
                  : t('p2pSafety.activeTradesMeter', { count: cap.activeCount, max: cap.maxActiveTrades })}
              </span>
            </div>
            {rep && typeof rep.completion_rate === 'number' && (
              <Badge variant="secondary" className="text-xs">
                {t('p2pSafety.reputationSummary', {
                  rate: rep.completion_rate,
                  completed: rep.completed_orders ?? 0,
                  valid: rep.valid_orders ?? 0,
                })}
              </Badge>
            )}
          </div>

          {cap.capacityReached && (
            <div className="mt-2 text-xs space-y-1">
              <p>{t('p2pSafety.limitReachedDesc')}</p>
              {cap.activeTradeIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {cap.activeTradeIds.map((tid) => (
                    <Link
                      key={tid}
                      href={`/trade/${tid}`}
                      className="underline font-mono px-2 py-0.5 rounded bg-background/80 border"
                    >
                      {tid}
                    </Link>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {activeRestrictions.map((r) => (
        <div
          key={r.id}
          className="rounded-xl border border-amber-500/40 bg-amber-50/70 dark:bg-amber-950/30 p-3.5 text-sm text-amber-950 dark:text-amber-100 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>{t('p2pSafety.cooldownBannerTitle')}</span>
              <Badge variant="outline">{r.scope}</Badge>
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setAppealTargetId(r.id);
                setAppealOpen(true);
              }}
            >
              {t('p2pSafety.appealBtn')}
            </Button>
          </div>
          <p className="text-xs">{r.reasonDetail}</p>
          <div className="flex flex-wrap gap-4 text-xs opacity-90">
            <span>
              {t('p2pSafety.cooldownStartsLabel')} {r.startsAt}
            </span>
            <span>
              {r.expiresAt
                ? `${t('p2pSafety.cooldownExpiresLabel')} ${r.expiresAt}`
                : t('p2pSafety.cooldownManualReview')}
            </span>
          </div>
        </div>
      ))}

      {(status?.pausedAds || []).length > 0 && (
        <div className="rounded-xl border border-slate-300 dark:border-slate-700 bg-muted/50 p-3 text-xs flex flex-wrap items-center justify-between gap-2">
          <span>
            {t('p2pSafety.pausedAdsNotice')}{' '}
            {(status?.pausedAds || [])
              .map((a) => `${a.public_ad_id || ''} (${a.pause_reason || a.status || 'paused'})`)
              .join(', ')}
          </span>
          <Link href="/guides/advertiser-rules-and-limits" className="underline font-medium">
            {t('p2pGuides.g_rules_title')}
          </Link>
        </div>
      )}

      {appealOpen && (
        <form onSubmit={handleSubmitAppeal} className="rounded-xl border bg-card p-3.5 space-y-2.5">
          <Textarea
            value={appealReason}
            onChange={(e) => setAppealReason(e.target.value)}
            placeholder={t('p2pSafety.appealPlaceholder')}
            rows={3}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setAppealOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" size="sm">
              <Send className="h-3.5 w-3.5 me-1.5" />
              {t('p2pSafety.appealSubmitBtn')}
            </Button>
          </div>
        </form>
      )}

      {appealFeedback && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-50/60 dark:bg-emerald-950/30 p-2.5 text-xs">
          {appealFeedback}
        </div>
      )}

      {showPaymentReleaseRules && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-50/60 dark:bg-rose-950/25 p-4 space-y-3 text-xs">
          <div className="flex items-center gap-2 font-bold text-rose-800 dark:text-rose-200 text-sm">
            <ShieldAlert className="h-4 w-4 shrink-0" />
            <span>{t('p2pSafety.paymentReleaseCardTitle')}</span>
          </div>
          <ul className="space-y-1.5 text-slate-800 dark:text-slate-200 list-disc list-inside">
            <li>{t('p2pSafety.goldenRuleScreenshot')}</li>
            <li>{t('p2pSafety.goldenRuleThirdParty')}</li>
            <li>{t('p2pSafety.goldenRuleUpiPin')}</li>
            <li>{t('p2pSafety.goldenRuleNoCancelPaid')}</li>
            <li>{t('p2pSafety.goldenRuleStayOnPlatform')}</li>
          </ul>
          {tradeId && (
            <div className="pt-2 border-t border-rose-200 dark:border-rose-900/50 space-y-2">
              <div className="grid sm:grid-cols-2 gap-2">
                <Input
                  value={utrRef}
                  onChange={(e) => setUtrRef(e.target.value)}
                  placeholder={t('p2pSafety.utrPlaceholder')}
                />
                <Input
                  value={payerName}
                  onChange={(e) => setPayerName(e.target.value)}
                  placeholder={t('p2pSafety.payerNamePlaceholder')}
                />
              </div>
              <Button type="button" size="sm" variant="outline" onClick={handleProofCheck}>
                {t('p2pSafety.paymentProofCheckBtn')}
              </Button>
              {proofResult?.duplicate && (
                <p className="font-semibold text-rose-700 dark:text-rose-300">
                  {t('p2pSafety.proofDuplicateWarn')}
                </p>
              )}
              {proofResult?.mismatch && (
                <p className="font-semibold text-rose-700 dark:text-rose-300">
                  {t('p2pSafety.proofMismatchWarn')}
                </p>
              )}
            </div>
          )}
          <div className="pt-1 flex flex-wrap gap-3">
            <Link href="/guides/upi-fraud" className="underline font-medium">
              {t('p2pGuides.g_upi_title')}
            </Link>
            <Link href="/guides/fake-payment-proof" className="underline font-medium">
              {t('p2pGuides.g_fake_title')}
            </Link>
            <button
              type="button"
              onClick={() => setAppealOpen(true)}
              className="underline font-medium text-start"
            >
              <LocalizedText value={t('p2pSafety.appealBtn')} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
