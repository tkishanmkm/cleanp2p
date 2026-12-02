'use client';

import { Globe, ChevronDown } from 'lucide-react';
import { LANGUAGES } from '@/lib/constants';
import { useI18n } from '@/context/i18n-context';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type LanguageSwitcherProps = { compact?: boolean; className?: string };

/** Shared, native and keyboard-accessible language picker for all app surfaces. */
export function LanguageSwitcher({ compact = false, className = '' }: LanguageSwitcherProps) {
  const { language, setLanguage, t } = useI18n();
  const selected = LANGUAGES.find((item) => item.code === language) || LANGUAGES[0];
  const visibleName = compact ? selected.code.toUpperCase() : selected.nativeName;

  return (
    <div className={cn(buttonVariants({ variant: 'outline', size: compact ? 'sm' : 'default' }), 'relative inline-flex max-w-full items-center gap-2', className)}>
      <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="truncate" aria-hidden="true">{visibleName}</span>
      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <select
        key={language}
        defaultValue={language}
        data-language-select="true"
        aria-label={visibleName}
        title={t('settings.platformLanguage')}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      >
        {LANGUAGES.map((item) => (
          <option key={item.code} value={item.code}>
            {item.nativeName} — {item.name}
          </option>
        ))}
      </select>
    </div>
  );
}
