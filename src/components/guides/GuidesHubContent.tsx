'use client';

import Link from 'next/link';
import {
  ArrowLeftRight,
  Gavel,
  Lock,
  ShieldCheck,
  Star,
  Wand2,
  ShieldAlert,
  AlertOctagon,
  ExternalLink,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { LocalizedText } from '@/components/i18n/localized-text';
import { useI18n } from '@/context/i18n-context';
import { P2P_OFFICIAL_SOURCES, P2P_SCAM_AND_POLICY_GUIDES } from '@/lib/guides/p2p-scam-guides';

const CORE_GUIDES = [
  {
    icon: Wand2,
    title: 'Welcome to WAYONES',
    description: 'Get to know the WAYONES platform and how it empowers users.',
    href: '/guides/welcome',
  },
  {
    icon: ArrowLeftRight,
    title: 'Your First Trade',
    description: 'Learn how to complete your first trade step by step.',
    href: '/guides/first-trade',
  },
  {
    icon: ShieldCheck,
    title: 'Trade Safely',
    description: 'Discover essential tips and tools to help you trade securely and avoid common risks.',
    href: '/guides/safety',
  },
  {
    icon: Lock,
    title: 'Understanding Escrow',
    description: 'Learn how our secure escrow system protects you during every trade.',
    href: '/guides/escrow',
  },
  {
    icon: Gavel,
    title: 'Dispute Resolution',
    description: 'Understand the dispute process, evidence submission, and how our moderators ensure fair outcomes.',
    href: '/guides/dispute-resolution',
  },
  {
    icon: Star,
    title: 'Building Your Reputation',
    description: 'Learn how to get positive feedback and become a trusted trader on the platform.',
    href: '/guides/reputation',
  },
];

export function GuidesHubContent() {
  const { t } = useI18n();

  return (
    <div className="max-w-5xl mx-auto py-8 px-4 sm:px-6 space-y-12">
      <div className="text-center space-y-3">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
          <ShieldAlert className="h-3.5 w-3.5" />
          <span>{t('p2pGuides.hubBadge')}</span>
        </div>
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
          <LocalizedText value={'Trading Guides & Safety'} />
        </h1>
        <p className="text-base sm:text-lg text-muted-foreground max-w-2xl mx-auto">
          {t('p2pGuides.lastReviewed')}
        </p>
      </div>

      {/* Prominent Golden Warnings Box */}
      <section className="p-6 border-s-4 border-destructive bg-destructive/10 rounded-e-xl space-y-3">
        <h2 className="font-bold text-lg text-rose-800 dark:text-rose-200 flex items-center gap-2">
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

      {/* Core Guides */}
      <section className="space-y-4">
        <h2 className="text-2xl font-bold">{t('p2pGuides.catCore')}</h2>
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-5">
          {CORE_GUIDES.map((guide) => (
            <Link href={guide.href} key={guide.href}>
              <Card className="h-full hover:border-primary hover:shadow-md transition-all">
                <CardHeader>
                  <div className="bg-primary/10 text-primary p-3 rounded-lg w-max mb-2">
                    <guide.icon className="h-6 w-6" />
                  </div>
                  <CardTitle className="text-lg">
                    <LocalizedText value={guide.title} />
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription>
                    <LocalizedText value={guide.description} />
                  </CardDescription>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </section>

      {/* Scam Playbooks & Policy Guides */}
      <section className="space-y-4">
        <h2 className="text-2xl font-bold">
          {t('p2pGuides.catScam')} {'&'} {t('p2pGuides.catPolicy')}
        </h2>
        <div className="grid md:grid-cols-2 gap-5">
          {P2P_SCAM_AND_POLICY_GUIDES.map((guide) => (
            <Link href={`/guides/${guide.slug}`} key={guide.slug}>
              <Card className="h-full hover:border-primary hover:shadow-md transition-all">
                <CardHeader className="pb-2">
                  <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
                    <LocalizedText value={guide.badgeText} />
                  </div>
                  <CardTitle className="text-base">{t(guide.titleKey)}</CardTitle>
                </CardHeader>
                <CardContent>
                  <CardDescription>{t(guide.descKey)}</CardDescription>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      </section>

      {/* Official Public Reference Sources & Non-Affiliation Notice */}
      <section className="p-5 rounded-2xl border bg-card space-y-3 text-xs">
        <h2 className="font-bold text-base text-foreground">{t('p2pGuides.refHeading')}</h2>
        <ul className="grid sm:grid-cols-2 gap-2">
          {P2P_OFFICIAL_SOURCES.map((src) => (
            <li key={src.url}>
              <a
                href={src.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 underline text-primary"
              >
                <LocalizedText value={src.label} />
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
            </li>
          ))}
        </ul>
        <div className="pt-3 border-t text-muted-foreground space-y-1">
          <p className="font-semibold text-foreground">{t('p2pGuides.disclaimerTitle')}</p>
          <p>{t('p2pGuides.disclaimerBody')}</p>
        </div>
      </section>
    </div>
  );
}
