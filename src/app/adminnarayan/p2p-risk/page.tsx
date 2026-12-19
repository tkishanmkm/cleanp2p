'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { ShieldAlert, Search, CheckCircle2, AlertTriangle, RefreshCw } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

export default function AdminP2PRiskConsolePage() {
  const { t } = useI18n();
  const [targetUserId, setTargetUserId] = useState('');
  const [overview, setOverview] = useState<any>(null);
  const [userDetail, setUserDetail] = useState<any>(null);
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState('24');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/p2p/risk', { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) setOverview(json);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const inspectUser = async (uid: string) => {
    const clean = uid.trim();
    if (!clean) return;
    setLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/p2p/risk?userId=${encodeURIComponent(clean)}`, { cache: 'no-store' });
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setUserDetail(json);
      } else {
        setFeedback(json?.error || t('common.error'));
      }
    } finally {
      setLoading(false);
    }
  };

  const runAction = async (action: string, extra: Record<string, unknown> = {}) => {
    const uid = (extra.targetUserId as string) || targetUserId.trim();
    setFeedback(null);
    const res = await fetch('/api/admin/p2p/risk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        targetUserId: uid,
        reason,
        hours: Number(hours || 24),
        ...extra,
      }),
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.success) {
      setFeedback(`${action}: ${t('common.save')}`);
      setReason('');
      await loadOverview();
      if (uid) await inspectUser(uid);
    } else {
      setFeedback(json?.error || t('common.error'));
    }
  };

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight flex items-center gap-2">
            <ShieldAlert className="h-6 w-6 text-rose-600" />
            <span><LocalizedText value={"P2P Fraud, Reliability & Risk Console"} /></span>
          </h1>
          <p className="text-sm text-muted-foreground">
            <LocalizedText value={"Inspect 3-active-trade caps, cooldowns, 30-day completion floors, appeals, and money-mule alerts."} />
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={loadOverview} disabled={loading}>
          <RefreshCw className="h-4 w-4 me-1.5" />
          <LocalizedText value={"Refresh"} />
        </Button>
      </div>

      {feedback && (
        <div className="rounded-xl border bg-muted p-3 text-sm">{feedback}</div>
      )}

      <Card>
        <CardHeader>
          <CardTitle><LocalizedText value={"Inspect User P2P Risk Profile"} /></CardTitle>
          <CardDescription><LocalizedText value={"Enter a user UUID to inspect active trades, cooldowns, ads, 30d metrics, and perform audited actions."} /></CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Input
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              placeholder={t('p2pSafety.inspectUserPlaceholder')}
              className="max-w-md font-mono text-xs"
            />
            <Button onClick={() => inspectUser(targetUserId)} disabled={loading || !targetUserId.trim()}>
              <Search className="h-4 w-4 me-1.5" />
              <LocalizedText value={"Inspect User"} />
            </Button>
          </div>

          <div className="grid sm:grid-cols-2 gap-3">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t('p2pSafety.appealPlaceholder')}
              rows={2}
            />
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground"><LocalizedText value={"Cooldown hours:"} /></span>
                <Input
                  type="number"
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  className="w-24"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="destructive" onClick={() => runAction('pause_ads')}><LocalizedText value={"Pause Ads"} /></Button>
                <Button size="sm" variant="outline" onClick={() => runAction('reinstate_ads')}><LocalizedText value={"Reinstate Ads"} /></Button>
                <Button size="sm" variant="destructive" onClick={() => runAction('suspend_p2p')}><LocalizedText value={"Suspend P2P"} /></Button>
                <Button size="sm" variant="secondary" onClick={() => runAction('restrict_buy')}><LocalizedText value={"Restrict Buy"} /></Button>
                <Button size="sm" variant="secondary" onClick={() => runAction('restrict_sell')}><LocalizedText value={"Restrict Sell"} /></Button>
                <Button size="sm" variant="outline" onClick={() => runAction('record_warning')}><LocalizedText value={"Record Warning"} /></Button>
                <Button size="sm" variant="destructive" onClick={() => runAction('escalate_money_mule')}><LocalizedText value={"Escalate Mule Risk"} /></Button>
              </div>
            </div>
          </div>

          {userDetail && (
            <div className="grid sm:grid-cols-3 gap-3 pt-2 border-t text-xs">
              <div className="p-3 rounded-lg border bg-card space-y-1">
                <div className="font-semibold"><LocalizedText value={"Trade Capacity"} /></div>
                <div>{userDetail.capacity?.activeCount} / {userDetail.capacity?.maxActiveTrades}</div>
                <div className="text-muted-foreground">{<LocalizedText value={"Active ads:"} />} {userDetail.activeAdsCount}</div>
              </div>
              <div className="p-3 rounded-lg border bg-card space-y-1">
                <div className="font-semibold"><LocalizedText value={"30-Day Reputation"} /></div>
                <div>{userDetail.reputation?.completion_rate ?? 100}% ({userDetail.reputation?.completed_orders ?? 0} / {userDetail.reputation?.valid_orders ?? 0})</div>
                <div className="text-muted-foreground">
                  {<LocalizedText value={"Non-response:"} />} {userDetail.reputation?.seller_non_responses ?? 0} · {<LocalizedText value={"Buyer cancels:"} />} {userDetail.reputation?.at_fault_cancellations ?? 0}
                </div>
              </div>
              <div className="p-3 rounded-lg border bg-card space-y-1">
                <div className="font-semibold"><LocalizedText value={"Appeals & Offenses"} /></div>
                <div>{<LocalizedText value={"Raw appeals:"} />} {userDetail.reputation?.raw_appeal_count ?? 0} · {<LocalizedText value={"Upheld:"} />} {userDetail.reputation?.upheld_complaint_count ?? 0}</div>
                <div className="text-muted-foreground">{<LocalizedText value={"Active restrictions:"} />} {(userDetail.restrictions || []).length}</div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader>
            <CardTitle><LocalizedText value={"Recent Restrictions & Cooldowns"} /></CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(overview?.recentRestrictions || []).length === 0 && (
              <p className="text-muted-foreground"><LocalizedText value={"No active P2P restrictions."} /></p>
            )}
            {(overview?.recentRestrictions || []).map((r: any) => (
              <div key={r.id} className="p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-mono text-[11px]">{r.user_id}</div>
                  <div className="font-semibold">{r.reason_code} ({r.scope})</div>
                  <div className="text-muted-foreground">{r.reason_detail}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge variant={r.status === 'active' ? 'destructive' : 'secondary'}>{r.status}</Badge>
                  {r.status === 'active' && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => runAction('release_restriction', { targetUserId: r.user_id, restrictionId: r.id })}
                    >
                      <LocalizedText value={"Release"} />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle><LocalizedText value={"Appeals & Money-Mule Proof Alerts"} /></CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {(overview?.pendingAppeals || []).map((a: any) => (
              <div key={a.id} className="p-2.5 rounded-lg border space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px]">{a.user_id}</span>
                  <Badge>{a.status}</Badge>
                </div>
                <p>{a.reason}</p>
                {a.status === 'pending' && (
                  <div className="flex gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => runAction('review_appeal', { targetUserId: a.user_id, appealId: a.id, decision: 'upheld_reversed' })}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5 me-1" />
                      <LocalizedText value={"Uphold & Reverse"} />
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => runAction('review_appeal', { targetUserId: a.user_id, appealId: a.id, decision: 'denied' })}
                    >
                      <AlertTriangle className="h-3.5 w-3.5 me-1" />
                      <LocalizedText value={"Deny"} />
                    </Button>
                  </div>
                )}
              </div>
            ))}
            {(overview?.moneyMuleAndProofAlerts || []).map((m: any) => (
              <div key={m.id} className="p-2.5 rounded-lg border border-rose-500/40 bg-rose-50/40 dark:bg-rose-950/20">
                <div className="font-mono text-[11px]">
                  <LocalizedText value={'Trade:'} /> {m.trade_id} {'·'} <LocalizedText value={'Submitter:'} /> {m.submitter_id}
                </div>
                <div className="font-semibold">
                  <LocalizedText value={'DupUTR:'} /> {String(m.duplicate_reference_detected)} {'·'} <LocalizedText value={'DupImg:'} /> {String(m.duplicate_receipt_detected)} {'·'} <LocalizedText value={'Name:'} /> {m.payer_name_match_status}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
