'use client';

import React from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  ShieldAlert,
  AlertOctagon,
  CheckCircle2,
  ExternalLink,
  Calendar,
  Scale,
} from 'lucide-react';
import { useI18n } from '@/context/i18n-context';
import { LocalizedText } from '@/components/i18n/localized-text';
import { getP2PScamGuideBySlug } from '@/lib/guides/p2p-scam-guides';

export function ScamSafetyGuideTemplate({ slug }: { slug: string }) {
  const { t } = useI18n();
  const guide = getP2PScamGuideBySlug(slug);

  if (!guide) {
    return null;
  }

  return (
    <div className="max-w-4xl mx-auto py-8 px-4 sm:px-6 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/guides"
          className="inline-flex items-center text-sm font-medium text-emerald-700 hover:text-emerald-600 dark:text-emerald-400 gap-1.5"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{t('p2pGuides.backToHub')}</span>
        </Link>
        <div className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
          <Calendar className="h-3.5 w-3.5" />
          <span>{t('p2pGuides.lastReviewed')}</span>
        </div>
      </div>

      <div className="border-b border-border pb-6 space-y-3">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
          <ShieldAlert className="h-3.5 w-3.5" />
          <LocalizedText value={guide.badgeText} />
        </div>
        <h1 className="text-3xl sm:text-4xl font-black tracking-tight text-slate-900 dark:text-white">
          {t(guide.titleKey)}
        </h1>
        <p className="text-base sm:text-lg text-muted-foreground leading-relaxed">
          {t(guide.descKey)}
        </p>
      </div>

      {/* Prominent Eight Golden Warnings */}
      <section className="p-5 rounded-2xl border-s-4 border-destructive bg-destructive/10 space-y-3">
        <h2 className="text-lg font-bold text-rose-800 dark:text-rose-200 flex items-center gap-2">
          <AlertOctagon className="h-5 w-5 shrink-0" />
          <span>{t('p2pGuides.goldWarningsHeading')}</span>
        </h2>
        <ul className="space-y-1.5 text-sm text-slate-800 dark:text-slate-200 list-disc list-inside">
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

      <div className="space-y-6 text-slate-700 dark:text-slate-300 leading-relaxed text-sm sm:text-base">
        <section className="p-5 rounded-2xl border bg-card space-y-2">
          <h2 className="text-lg font-bold text-foreground">{t('p2pGuides.secWhatIs')}</h2>
          <p><LocalizedText value={guide.whatIs} /></p>
        </section>

        <section className="p-5 rounded-2xl border bg-card space-y-2">
          <h2 className="text-lg font-bold text-foreground">{t('p2pGuides.secHowAppears')}</h2>
          <p><LocalizedText value={guide.howAppears} /></p>
        </section>

        <div className="grid sm:grid-cols-2 gap-4">
          <section className="p-5 rounded-2xl border bg-card space-y-2">
            <h2 className="text-base font-bold text-foreground">{t('p2pGuides.secBuyerSees')}</h2>
            <p className="text-sm"><LocalizedText value={guide.buyerSees} /></p>
          </section>
          <section className="p-5 rounded-2xl border bg-card space-y-2">
            <h2 className="text-base font-bold text-foreground">{t('p2pGuides.secSellerSees')}</h2>
            <p className="text-sm"><LocalizedText value={guide.sellerSees} /></p>
          </section>
        </div>

        <section className="p-5 rounded-2xl border border-emerald-500/30 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-2.5">
          <h2 className="text-lg font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="h-5 w-5 shrink-0" />
            <span>{t('p2pGuides.secAvoid')}</span>
          </h2>
          <ul className="list-disc list-inside space-y-1.5 text-sm">
            {guide.howToAvoid.map((item, idx) => (
              <li key={idx}><LocalizedText value={item} /></li>
            ))}
          </ul>
        </section>

        <section className="p-5 rounded-2xl border bg-card space-y-2.5">
          <h2 className="text-lg font-bold text-foreground">{t('p2pGuides.secOccurs')}</h2>
          <ul className="list-disc list-inside space-y-1.5 text-sm">
            {guide.whatIfOccurs.map((item, idx) => (
              <li key={idx}><LocalizedText value={item} /></li>
            ))}
          </ul>
        </section>

        <div className="grid sm:grid-cols-2 gap-4">
          <section className="p-5 rounded-2xl border bg-card space-y-2">
            <h2 className="text-base font-bold text-foreground">{t('p2pGuides.secReport')}</h2>
            <p className="text-sm"><LocalizedText value={guide.howToReport} /></p>
          </section>
          <section className="p-5 rounded-2xl border bg-card space-y-2">
            <h2 className="text-base font-bold text-foreground">{t('p2pGuides.secEvidence')}</h2>
            <ul className="list-disc list-inside space-y-1 text-sm">
              {guide.evidenceToPreserve.map((item, idx) => (
                <li key={idx}><LocalizedText value={item} /></li>
              ))}
            </ul>
          </section>
        </div>

        <section className="p-5 rounded-2xl border bg-muted/40 space-y-2">
          <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
            <Scale className="h-5 w-5 text-primary shrink-0" />
            <span>{t('p2pGuides.secSupport')}</span>
          </h2>
          <p className="text-sm"><LocalizedText value={guide.supportCanAndCannot} /></p>
        </section>

        <section className="p-5 rounded-2xl border bg-card space-y-3 text-xs">
          <h3 className="font-bold text-sm text-foreground">{t('p2pGuides.refHeading')}</h3>
          <ul className="space-y-1.5">
            {guide.references.map((ref) => (
              <li key={ref.url}>
                <a
                  href={ref.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 underline text-primary"
                >
                  <LocalizedText value={ref.label} />
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
              </li>
            ))}
          </ul>
          <div className="pt-2 border-t text-muted-foreground space-y-1">
            <p className="font-semibold text-foreground">{t('p2pGuides.disclaimerTitle')}</p>
            <p>{t('p2pGuides.disclaimerBody')}</p>
          </div>
        </section>
      </div>
    </div>
  );
}
