'use client';

import Link from 'next/link';
import { LocalizedText } from '@/components/i18n/localized-text';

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

export function KYCVerifyButton({
  initialStatus = 'NOT_STARTED',
  initialAttempts = 0,
}: KYCVerifyButtonProps) {
  const status = String(initialStatus || 'NOT_STARTED').trim().toUpperCase();
  const attempts = Math.max(0, Number(initialAttempts) || 0);

  if (status === 'APPROVED' || status === 'VERIFIED') {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
        <span aria-hidden="true">✓</span>
        <span><LocalizedText value={"Existing identity verification is recorded as approved."} /></span>
      </div>
    );
  }

  if (status === 'SUPPORT_REQUIRED' || attempts >= 3) {
    return (
      <div className="space-y-3 rounded-lg border border-red-300 bg-red-50 p-4 text-center dark:border-red-800 dark:bg-red-950/30">
        <p className="font-medium text-red-700 dark:text-red-300">
          <LocalizedText value={"Your current KYC attempt allowance is exhausted."} />
        </p>
        <Link
          href="/support?reason=kyc_limit_exceeded"
          className="inline-block rounded bg-red-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-700"
        >
          <LocalizedText value={"Contact Support"} />
        </Link>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
    >
      <p className="font-semibold"><LocalizedText value={"New KYC submissions are temporarily unavailable."} /></p>
      <p>
        <LocalizedText value={"WAYONES has disabled Didit and is not using a paid KYC provider. The free self-hosted replacement has not passed production validation, so this page will not collect or send new identity documents. Your existing account limits remain in place."} />
      </p>
      <Link
        href="/support?reason=kyc_provider_disabled"
        className="inline-flex items-center rounded-lg border border-amber-400 px-4 py-2 text-xs font-semibold transition hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900/40"
      >
        <LocalizedText value={"Contact Support"} />
      </Link>
    </div>
  );
}

export default KYCVerifyButton;
