'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import QRCode from 'qrcode.react';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/context/i18n-context';

interface FactorSummary {
  id: string;
  friendlyName: string | null;
  status: 'verified' | 'unverified';
  createdAt: string | null;
}

interface MfaState {
  currentLevel: 'aal1' | 'aal2' | null;
  nextLevel: 'aal1' | 'aal2' | null;
  hasVerifiedTotp: boolean;
  aal2Satisfied: boolean;
  factors: FactorSummary[];
}

interface EnrollmentDraft {
  factorId: string;
  friendlyName: string;
  otpauthUri: string | null;
  qrCodeSvg: string | null;
}

export function SupabaseMfaManager(props: {
  compact?: boolean;
  onStatusChange?: (state: MfaState) => void;
}) {
  const { compact = false, onStatusChange } = props;
  const { translateText } = useI18n();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<MfaState | null>(null);
  const [enrollment, setEnrollment] = useState<EnrollmentDraft | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [challengeCode, setChallengeCode] = useState('');
  const [selectedFactorId, setSelectedFactorId] = useState<string>('');
  const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const supabase = createClient();
      const [aalRes, factorsRes] = await Promise.all([
        supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
        supabase.auth.mfa.listFactors(),
      ]);

      if (aalRes.error || factorsRes.error) {
        const res = await fetch('/api/auth/mfa', { cache: 'no-store' });
        const json = await res.json().catch(() => null);
        if (res.ok && json) {
          const nextState: MfaState = {
            currentLevel: json.currentLevel ?? null,
            nextLevel: json.nextLevel ?? null,
            hasVerifiedTotp: Boolean(json.hasVerifiedTotp),
            aal2Satisfied: Boolean(json.aal2Satisfied),
            factors: Array.isArray(json.factors) ? json.factors : [],
          };
          setStatus(nextState);
          const firstVerified = nextState.factors.find((f) => f.status === 'verified');
          if (firstVerified) setSelectedFactorId(firstVerified.id);
          onStatusChange?.(nextState);
          return;
        }
        throw new Error('Unable to load authenticator MFA status.');
      }

      const rawFactors = factorsRes.data?.totp ?? [];
      const factors: FactorSummary[] = rawFactors.map((item) => ({
        id: item.id,
        friendlyName: item.friendly_name ?? null,
        status: item.status === 'verified' ? 'verified' : 'unverified',
        createdAt: item.created_at ?? null,
      }));
      const verified = factors.filter((f) => f.status === 'verified');
      const rawCurrent = aalRes.data?.currentLevel;
      const rawNext = aalRes.data?.nextLevel;
      const currentLevel: 'aal1' | 'aal2' | null =
        rawCurrent === 'aal2' ? 'aal2' : rawCurrent === 'aal1' ? 'aal1' : null;
      const nextLevel: 'aal1' | 'aal2' | null =
        rawNext === 'aal2' ? 'aal2' : rawNext === 'aal1' ? 'aal1' : null;
      const nextState: MfaState = {
        currentLevel,
        nextLevel,
        hasVerifiedTotp: verified.length > 0,
        aal2Satisfied: currentLevel === 'aal2',
        factors,
      };
      setStatus(nextState);
      if (verified[0]) {
        setSelectedFactorId((prev) => prev || verified[0].id);
      }
      onStatusChange?.(nextState);
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to check MFA status.',
      });
    } finally {
      setLoading(false);
    }
  }, [onStatusChange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleStartEnroll = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const friendlyName = `WAYONES TOTP (${new Date().toISOString().slice(0, 10)})`;
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName,
        issuer: 'WAYONES',
      });
      if (error || !data) {
        throw new Error(error?.message || 'Unable to start authenticator enrollment.');
      }
      setEnrollment({
        factorId: data.id,
        friendlyName: data.friendly_name || friendlyName,
        otpauthUri: data.totp?.uri || null,
        qrCodeSvg: data.totp?.qr_code || null,
      });
      setVerifyCode('');
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Enrollment initialization failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enrollment) return;
    const code = verifyCode.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(code)) {
      setFeedback({ kind: 'error', text: 'Enter the 6-digit code from your authenticator app.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const challenge = await supabase.auth.mfa.challenge({ factorId: enrollment.factorId });
      if (challenge.error || !challenge.data?.id) {
        throw new Error(challenge.error?.message || 'Unable to create MFA challenge.');
      }
      const verified = await supabase.auth.mfa.verify({
        factorId: enrollment.factorId,
        challengeId: challenge.data.id,
        code,
      });
      if (verified.error) {
        throw new Error(verified.error.message || 'Verification failed.');
      }
      setEnrollment(null);
      setVerifyCode('');
      setFeedback({ kind: 'success', text: 'Authenticator verified. Session upgraded to AAL2.' });
      await loadStatus();
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Code verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleElevateSessionAal2 = async (e: React.FormEvent) => {
    e.preventDefault();
    const factorId = selectedFactorId || status?.factors.find((f) => f.status === 'verified')?.id;
    const code = challengeCode.replace(/\s+/g, '').trim();
    if (!factorId) {
      setFeedback({ kind: 'error', text: 'No verified authenticator factor is selected.' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      setFeedback({ kind: 'error', text: 'Enter the 6-digit TOTP code to reach AAL2.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = createClient();
      const challenge = await supabase.auth.mfa.challenge({ factorId });
      if (challenge.error || !challenge.data?.id) {
        throw new Error(challenge.error?.message || 'Unable to issue authenticator challenge.');
      }
      const verified = await supabase.auth.mfa.verify({
        factorId,
        challengeId: challenge.data.id,
        code,
      });
      if (verified.error) {
        throw new Error(verified.error.message || 'Invalid authenticator code.');
      }
      setChallengeCode('');
      setFeedback({ kind: 'success', text: 'Session elevated to AAL2.' });
      await loadStatus();
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'AAL2 elevation failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleUnenroll = async (factorId: string, isVerifiedFactor: boolean) => {
    if (isVerifiedFactor && !status?.aal2Satisfied) {
      setFeedback({
        kind: 'error',
        text: 'Verify your session to AAL2 above before removing an active authenticator factor.',
      });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/auth/mfa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'unenroll', factorId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json.error || 'Unable to remove authenticator factor.');
      }
      if (enrollment?.factorId === factorId) {
        setEnrollment(null);
      }
      setFeedback({ kind: 'success', text: 'Authenticator factor removed.' });
      await loadStatus();
    } catch (err: unknown) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to remove factor.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="p-4 rounded-xl border border-border bg-card/50 flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{translateText('Checking Supabase Auth TOTP MFA assurance status...')}</span>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-5 rounded-xl border border-border bg-card/60 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {status?.aal2Satisfied ? (
            <ShieldCheck className="w-4 h-4 text-emerald-500" />
          ) : (
            <ShieldAlert className="w-4 h-4 text-amber-500" />
          )}
          <div>
            <h4 className="text-xs font-bold text-foreground">
              {translateText('Supabase Auth TOTP MFA (AAL2)')}
            </h4>
            {!compact && (
              <p className="text-[11px] text-muted-foreground">
                {translateText('Cryptographic session assurance enforced for withdrawals, escrow releases, and admin actions.')}
              </p>
            )}
          </div>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${
            status?.aal2Satisfied
              ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
              : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
          }`}
        >
          {status?.aal2Satisfied
            ? 'AAL2 VERIFIED'
            : status?.hasVerifiedTotp
              ? 'AAL1 — AAL2 REQUIRED'
              : 'NO TOTP ENROLLED'}
        </span>
      </div>

      {feedback && (
        <div
          className={`p-3 rounded-lg text-xs flex items-start gap-2 border ${
            feedback.kind === 'error'
              ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300 border-rose-500/30'
              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
          }`}
        >
          {feedback.kind === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {status && status.hasVerifiedTotp && !status.aal2Satisfied && (
        <form onSubmit={handleElevateSessionAal2} className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/5 space-y-2.5">
          <p className="text-xs font-medium text-foreground">
            {translateText('Verify this session to AAL2 with your 6-digit TOTP authenticator code')}
          </p>
          <div className="flex flex-col sm:flex-row gap-2">
            <Input
              value={challengeCode}
              onChange={(e) => setChallengeCode(e.target.value)}
              placeholder="123456"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              className="font-mono text-center tracking-widest sm:max-w-[160px]"
            />
            <Button type="submit" disabled={busy} size="sm" className="font-semibold">
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <KeyRound className="w-3.5 h-3.5 mr-1.5" />}
              {translateText('Verify AAL2 Session')}
            </Button>
          </div>
        </form>
      )}

      {enrollment ? (
        <form onSubmit={handleVerifyEnrollment} className="p-4 rounded-xl border border-border bg-background/70 space-y-3">
          <p className="text-xs font-semibold text-foreground">
            {translateText(`Scan this QR code in your authenticator app (${enrollment.friendlyName})`)}
          </p>
          {enrollment.otpauthUri ? (
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <div className="p-2.5 bg-white rounded-lg border border-border shrink-0">
                <QRCode value={enrollment.otpauthUri} size={132} />
              </div>
              <div className="space-y-2 min-w-0 flex-1">
                <p className="text-[11px] text-muted-foreground">
                  {translateText('Manual URI is shown once during setup and never persisted to WAYONES database tables.')}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    if (enrollment.otpauthUri) {
                      await navigator.clipboard.writeText(enrollment.otpauthUri).catch(() => undefined);
                      setFeedback({ kind: 'success', text: 'Setup URI copied cleanly.' });
                    }
                  }}
                >
                  <Copy className="w-3.5 h-3.5 mr-1.5" />
                  {translateText('Copy Setup URI')}
                </Button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <Input
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value)}
              placeholder="123456"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={8}
              className="font-mono sm:max-w-[220px]"
            />
            <Button type="submit" disabled={busy} size="sm">
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : null}
              {translateText('Confirm & Activate')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => setEnrollment(null)}
            >
              {translateText('Cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={handleStartEnroll}
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> : <KeyRound className="w-3.5 h-3.5 mr-1.5" />}
            {translateText('Enroll Supabase Authenticator')}
          </Button>
        </div>
      )}

      {status && status.factors.length > 0 && (
        <div className="space-y-2 pt-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {translateText('Enrolled Authenticators')}
          </p>
          {status.factors.map((factor) => (
            <div
              key={factor.id}
              className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-border bg-background/60 text-xs"
            >
              <div className="min-w-0">
                <p className="font-medium truncate text-foreground">
                  {factor.friendlyName || 'TOTP Authenticator'}
                </p>
                <p className="text-[11px] text-muted-foreground">
                  {translateText(`Status: ${factor.status === 'verified' ? 'Verified' : 'Pending verification'}`)}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => handleUnenroll(factor.id, factor.status === 'verified')}
                className="text-rose-600 hover:text-rose-700 hover:bg-rose-500/10"
              >
                <Trash2 className="w-3.5 h-3.5 mr-1" />
                {translateText('Remove')}
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
