'use client';

import { Globe, Check } from 'lucide-react';
import { LANGUAGES } from '@/lib/constants';
import { useI18n } from '@/context/i18n-context';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

type LanguageSwitcherProps = { compact?: boolean; className?: string };

/** Shared language picker for public, authentication, signed-in, and admin screens. */
export function LanguageSwitcher({ compact = false, className = '' }: LanguageSwitcherProps) {
  const { language, setLanguage, t } = useI18n();
  const selected = LANGUAGES.find((item) => item.code === language) || LANGUAGES[0];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size={compact ? 'sm' : 'default'} className={`inline-flex items-center gap-2 max-w-full ${className}`} aria-label={t('settings.platformLanguage')}>
          <Globe className="h-4 w-4 shrink-0" />
          <span className="truncate">{compact ? selected.code.toUpperCase() : selected.nativeName}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="z-[100] max-h-[min(70vh,420px)] w-60 overflow-y-auto">
        <DropdownMenuLabel>{t('settings.platformLanguage')}</DropdownMenuLabel>
        {LANGUAGES.map((item) => (
          <DropdownMenuItem key={item.code} onClick={() => setLanguage(item.code)} className="flex items-center justify-between gap-3 cursor-pointer">
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{item.nativeName}</span>
              <span className="text-xs text-muted-foreground">{item.name}</span>
            </span>
            {language === item.code ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
