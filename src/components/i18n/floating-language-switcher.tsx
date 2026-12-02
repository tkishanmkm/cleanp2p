'use client';

import { usePathname } from 'next/navigation';
import { LanguageSwitcher } from '@/components/i18n/language-switcher';

const STANDALONE_LANGUAGE_PATHS = new Set([
  '/forgot-password',
  '/reset-password',
  '/auth/2fa',
  '/auth/auth-code-error',
  '/dashboard/banned',
  '/dashboard/kyc/callback',
  '/verify/done',
  '/adminnarayan/login',
  '/adminnarayan/login/challenge',
  '/unauthorized',
]);

/** Keeps language selection available on standalone flows without a site header. */
export function FloatingLanguageSwitcher() {
  const pathname = usePathname();
  if (!STANDALONE_LANGUAGE_PATHS.has(pathname)) return null;
  return (
    <div className="fixed right-4 top-4 z-[110] flex items-center gap-2">
      <LanguageSwitcher compact />
    </div>
  );
}
