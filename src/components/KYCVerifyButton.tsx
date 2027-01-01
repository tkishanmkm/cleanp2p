'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';

export type KYCStatus =
  | 'NOT_STARTED'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'DECLINED'
  | 'RESUBMIT_REQUIRED'
  | 'SUPPORT_REQUIRED'
  | 'EXPIRED'
  | string;

export interface KYCVerifyButtonProps {
  userId: string;
  initialStatus?: KYCStatus;
  initialAttempts?: number;
  onSuccess?: () => void;
  className?: string;
  buttonText?: string;
}

function isAllowedDiditVerificationUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      url.hostname === 'verify.didit.me' &&
      url.port === '' &&
      !url.username &&
      !url.password;
  } catch {
    return false;
  }
}

export function KYCVerifyButton({
  userId,
  initialStatus = 'NOT_STARTED',
  initialAttempts = 0,
  onSuccess,
  className,
  buttonText: customButtonText,
}: KYCVerifyButtonProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string>(initialStatus);
  const [attempts, setAttempts] = useState<number>(initialAttempts);
  const [declarationRecorded, setDeclarationRecorded] = useState(false);
  const [declarationStatusLoading, setDeclarationStatusLoading] = useState(true);
  const [nonUsResident, setNonUsResident] = useState(false);
  const [notPoliticallyExposedPerson, setNotPoliticallyExposedPerson] = useState(false);

  React.useEffect(() => {
    if (initialStatus) setStatus(initialStatus);
  }, [initialStatus]);

  React.useEffect(() => {
    if (typeof initialAttempts === 'number' && Number.isFinite(initialAttempts)) {
      setAttempts(Math.max(0, Math.floor(initialAttempts)));
    }
  }, [initialAttempts]);

  React.useEffect(() => {
    let active = true;
    const loadDeclaration = async () => {
      setDeclarationStatusLoading(true);
      try {
        const response = await fetch('/api/kyc/regulatory-declaration', {
          method: 'GET',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        const result = await response.json().catch(() => null);
        if (active && response.ok && result?.recorded === true) {
          setDeclarationRecorded(true);
        }
      } catch {
        // The server will still enforce and persist the declarations on submit.
      } finally {
        if (active) setDeclarationStatusLoading(false);
      }
    };
    void loadDeclaration();
    return () => { active = false; };
  }, [userId]);

  const startVerification = async () => {
    if (loading) return;
    setLoading(true);
    setError(null);

    try {
      let activeUserId = userId;
      if (!activeUserId) {
        const { createClient } = await import('@/utils/supabase/client');
        const supabase = createClient();
        const { data: { user } } = await supabase.auth.getUser();
        activeUserId = user?.id || '';
      }
      if (!activeUserId) {
        throw new Error(t('kyc.startSessionFailed'));
      }

      if (!declarationRecorded) {
        if (!nonUsResident || !notPoliticallyExposedPerson) {
          throw new Error('Please confirm both regulatory declarations before continuing.');
        }
        const declarationResponse = await fetch('/api/kyc/regulatory-declaration', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            nonUsResident: true,
            notPoliticallyExposedPerson: true,
          }),
        });
        const declarationResult = await declarationResponse.json().catch(() => null);
        if (!declarationResponse.ok || declarationResult?.success !== true) {
          throw new Error(
            typeof declarationResult?.error === 'string'
              ? declarationResult.error
              : 'Unable to save your regulatory declarations. Please retry.',
          );
        }
        setDeclarationRecorded(true);
      }

      const response = await fetch('/api/kyc/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ userId: activeUserId }),
      });
      const data: unknown = await response.json().catch(() => ({}));
      const payload = data && typeof data === 'object' && !Array.isArray(data)
        ? data as Record<string, unknown>
        : {};

      if (!response.ok) {
        const code = typeof payload.code === 'string' ? payload.code : '';
        if (response.status === 403 && ['KYC_LIMIT_REACHED', 'max_attempts_exceeded'].includes(code)) {
          setStatus('SUPPORT_REQUIRED');
          setAttempts(Math.max(3, attempts));
          throw new Error(t('kyc.maxAttemptsError') || 'You have reached the KYC attempt limit. Contact Support.');
        }
        throw new Error(
          typeof payload.message === 'string'
            ? payload.message
            : typeof payload.error === 'string'
              ? payload.error
              : t('kyc.startSessionFailed'),
        );
      }

      if (payload.status === 'approved') {
        setStatus('APPROVED');
        onSuccess?.();
        return;
      }

      const sessionUrl = payload.url;
      if (!isAllowedDiditVerificationUrl(sessionUrl)) {
        throw new Error(t('kyc.sessionUrlMissing') || 'Didit returned an invalid verification link.');
      }

      // The ID document and biometric capture stay on Didit's hosted page.
      // No identity images, document numbers or OCR data are accepted by WAYONES.
      onSuccess?.();
      window.location.assign(sessionUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('kyc.unexpectedVerificationError'));
    } finally {
      setLoading(false);
    }
  };

  const normalizedStatus = String(status || 'NOT_STARTED').trim().toLowerCase();

  if (normalizedStatus === 'support_required' || normalizedStatus === 'permanently_rejected' || attempts >= 3) {
    return (
      <div className="p-4 border border-red-300 bg-red-50 dark:bg-red-950/30 dark:border-red-800/60 rounded-lg text-center space-y-3">
        <p className="text-red-700 dark:text-red-400 font-medium">
          <LocalizedText value="You have used all available identity verification attempts." />
        </p>
        <p className="text-sm text-red-600 dark:text-red-300">
          <LocalizedText value="Contact Support to request another set of three attempts. Only Support can restore your KYC submission allowance." />
        </p>
        <Link
          href="/support?reason=kyc_limit_exceeded"
          className="inline-block px-4 py-2 bg-red-600 text-white font-semibold rounded hover:bg-red-700 transition text-sm"
        >
          <LocalizedText value="Contact Support" />
        </Link>
      </div>
    );
  }

  if (normalizedStatus === 'approved' || normalizedStatus === 'verified') {
    return (
      <div className="flex items-center space-x-2 text-green-600 dark:text-green-400 font-medium p-3 bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800/60 rounded-lg text-sm">
        <span aria-hidden="true">✓</span>
        <span><LocalizedText value="Identity Verified" /></span>
      </div>
    );
  }

  if (['pending_review', 'in_review', 'under_review', 'pending', 'submitted'].includes(normalizedStatus)) {
    return (
      <div className="p-3 bg-yellow-50 dark:bg-yellow-950/30 border border-yellow-200 dark:border-yellow-800/60 text-yellow-800 dark:text-yellow-300 rounded-lg text-center font-medium text-sm space-y-1">
        <div><LocalizedText value="Under Review" /></div>
        <p className="text-[11px] opacity-80">
          <LocalizedText value="Your verification is being processed by Didit. You can check the status again shortly." />
        </p>
      </div>
    );
  }

  const retryRequired = ['resubmit_required', 'declined', 'rejected', 'expired', 'abandoned'].includes(normalizedStatus);
  const buttonText = customButtonText || (retryRequired ? t('kyc.retryVerification') : t('kyc.startVerification'));

  return (
    <div className="space-y-3">
      {!declarationRecorded && (
        <fieldset className="space-y-3 rounded-xl border border-border bg-muted/20 p-3 sm:p-4">
          <legend className="px-1 text-sm font-semibold text-foreground">
            <LocalizedText value="Regulatory declarations" />
          </legend>
          <p className="text-xs leading-relaxed text-muted-foreground">
            <LocalizedText value="Please confirm both statements truthfully before starting identity verification. These declarations are saved with a version and timestamp." />
          </p>
          <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted/60">
            <input
              type="checkbox"
              checked={nonUsResident}
              onChange={(event) => setNonUsResident(event.target.checked)}
              disabled={declarationStatusLoading || loading}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="min-w-0 text-sm leading-relaxed text-foreground">
              <LocalizedText value="I confirm that I am not a United States resident." />
            </span>
          </label>
          <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted/60">
            <input
              type="checkbox"
              checked={notPoliticallyExposedPerson}
              onChange={(event) => setNotPoliticallyExposedPerson(event.target.checked)}
              disabled={declarationStatusLoading || loading}
              className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <span className="min-w-0 text-sm leading-relaxed text-foreground">
              <LocalizedText value="I confirm that I am not a politically exposed person (PEP)." />
            </span>
          </label>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            <LocalizedText value="Do not make a declaration that is not accurate. Contact support if you are unsure how these statements apply to you." />
          </p>
        </fieldset>
      )}
      {declarationRecorded && (
        <p className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300" role="status">
          <span aria-hidden="true">✓</span>
          <LocalizedText value="Regulatory declarations recorded." />
        </p>
      )}
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      <button
        type="button"
        onClick={startVerification}
        disabled={loading || declarationStatusLoading || (!declarationRecorded && (!nonUsResident || !notPoliticallyExposedPerson))}
        className={
          className ||
          "w-full px-4 py-2 bg-blue-600 text-white font-semibold rounded hover:bg-blue-700 disabled:opacity-50 transition cursor-pointer text-sm"
        }
      >
        {loading ? t('common.loading') : buttonText}
      </button>
      {attempts > 0 && (
        <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
          <LocalizedText value="Remaining attempts:" /> {Math.max(0, 3 - attempts)}
        </p>
      )}
    </div>
  );
}

export default KYCVerifyButton;
