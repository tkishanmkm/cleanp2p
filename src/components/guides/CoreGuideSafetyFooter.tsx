'use client';

import Link from 'next/link';
import { AlertOctagon, ExternalLink, ShieldAlert } from 'lucide-react';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';
import { P2P_OFFICIAL_SOURCES, P2P_SCAM_AND_POLICY_GUIDES } from '@/lib/guides/p2p-scam-guides';

export function CoreGuideSafetyFooter() {
  const { t } = useI18n();

  return (
    <div className="space-y-6 pt-8 mt-8 border-t border-slate-200 dark:border-[#1e2640]">
      <section className="p-5 border-s-4 border-destructive bg-destructive/10 rounded-e-xl space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold text-base text-rose-800 dark:text-rose-200 flex items-center gap-2">
            <AlertOctagon className="h-5 w-5 shrink-0" />
            <span>{t('p2pGuides.goldWarningsHeading')}</span>
          </h2>
          <span className="text-xs font-medium text-muted-foreground">
            {t('p2pGuides.lastReviewed')}
          </span>
        </div>
        <ul className="space-y-1 text-xs sm:text-sm text-slate-800 dark:text-slate-200 list-disc list-inside">
          <li>{t('p2pSafety.goldenRuleScreenshot')}</li>
          <li>{t('p2pSafety.goldenRuleThirdParty')}</li>
          <li>{t('p2pSafety.goldenRuleNoCancelPaid')}</li>
          <li>{t('p2pSafety.goldenRuleNoMutualCancel')}</li>
          <li>{t('p2pSafety.goldenRuleStayOnPlatform')}</li>
          <li>{t('p2pSafety.goldenRuleUpiPin')}</li>
          <li>{t('p2pSafety.goldenRuleSupportAuth')}</li>
          <li>{t('p2pSafety.goldenRuleAppeal')}</li>
        </ul>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-bold flex items-center gap-1.5 text-foreground">
          <ShieldAlert className="h-4 w-4 text-rose-600" />
          <span>{t('p2pGuides.catScam')} {'/'} {t('p2pGuides.catPolicy')}</span>
        </h3>
        <div className="flex flex-wrap gap-2">
          {P2P_SCAM_AND_POLICY_GUIDES.map((g) => (
            <Link
              key={g.slug}
              href={`/guides/${g.slug}`}
              className="text-xs px-2.5 py-1.5 rounded-lg border bg-card hover:border-primary transition-colors"
            >
              {t(g.titleKey)}
            </Link>
          ))}
        </div>
      </section>

      <section className="p-4 rounded-xl border bg-card/60 space-y-2 text-xs text-muted-foreground">
        <div className="font-semibold text-foreground">{t('p2pGuides.refHeading')}</div>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {P2P_OFFICIAL_SOURCES.slice(0, 6).map((src) => (
            <a
              key={src.url}
              href={src.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline text-primary"
            >
              <LocalizedText value={src.label} />
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>
          ))}
        </div>
        <p className="pt-1 border-t">
          <strong className="text-foreground">{t('p2pGuides.disclaimerTitle')}{': '}</strong>
          {t('p2pGuides.disclaimerBody')}
        </p>
      </section>
    </div>
  );
}
