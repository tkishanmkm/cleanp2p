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

  React.useEffect(() => {
    if (initialStatus) setStatus(initialStatus);
  }, [initialStatus]);

  React.useEffect(() => {
    if (typeof initialAttempts === 'number' && Number.isFinite(initialAttempts)) {
      setAttempts(Math.max(0, Math.floor(initialAttempts)));
    }
  }, [initialAttempts]);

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
    <div className="space-y-2">
      {error && <p className="text-sm text-red-600 dark:text-red-400" role="alert">{error}</p>}
      <button
        type="button"
        onClick={startVerification}
        disabled={loading}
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
