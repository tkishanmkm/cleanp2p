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

const PRACTICAL_GUIDES = [
  {
    title: 'Before you accept a trade',
    description: 'A short preparation checklist that reduces avoidable mistakes before funds are committed.',
    steps: [
      'Read the complete offer, limits, settlement window, payment method and counterparty terms before accepting.',
      'Check that the payment account belongs to the verified person named in the trade. Do not use a friend or third-party account.',
      'Confirm that the amount, currency and receiving details match the order. Never rely on a changed detail sent outside the trade.',
      'Keep communication and evidence in the official trade conversation. Never share passwords, one-time codes or recovery phrases.',
    ],
  },
  {
    title: 'While payment is in progress',
    description: 'Keep the order traceable and avoid pressure or off-platform instructions.',
    steps: [
      'Use only the payment method and beneficiary details shown for the active order.',
      'Do not split, redirect or send funds to a different account because a counterparty asks you to.',
      'Treat screenshots, forwarded messages and SMS alerts as unverified until your own bank or payment app confirms settlement.',
      'If a payment is delayed, disputed or sent by the wrong person, stop and use the trade help or dispute process.',
    ],
  },
  {
    title: 'Confirming receipt and releasing crypto',
    description: 'A release is final on-chain or in the platform ledger. Verify the real payment first.',
    steps: [
      'Open your bank or payment app independently and confirm the cleared amount in your available balance or transaction history.',
      'Match the sender name, amount, currency and reference against the active trade before taking any release action.',
      'Never release crypto because of a receipt image, a promise, a countdown or pressure from the other party.',
      'If anything does not match, keep the order unchanged and open a dispute with clear evidence.',
    ],
  },
  {
    title: 'After a trade or when something goes wrong',
    description: 'Protect your account, preserve records and use the formal support process.',
    steps: [
      'Check the final trade status and save the trade reference and relevant payment record.',
      'Leave feedback that reflects the actual completed transaction, not a promise or incentive.',
      'For a dispute, provide original and unedited evidence with dates, amounts and references; never alter screenshots or statements.',
      'Change your password and review active sessions if you suspect account access was shared or compromised.',
    ],
  },
] as const;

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
              <Card className="h-full hover:border-primary hover:shadow-md transition-all duration-200 motion-safe:active:scale-[0.99]">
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

      {/* Practical step-by-step checklists */}
      <section className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-2xl font-bold">Practical Trading Checklists</h2>
          <p className="text-sm text-muted-foreground">Follow these steps at each stage of a peer-to-peer transaction. If an instruction conflicts with the active order or official support guidance, stop and request a review.</p>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          {PRACTICAL_GUIDES.map((guide) => (
            <Card key={guide.title} className="h-full border-border transition-all duration-200 motion-safe:hover:-translate-y-0.5 motion-safe:hover:shadow-md motion-safe:active:scale-[0.99]">
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-start gap-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span>{guide.title}</span>
                </CardTitle>
                <CardDescription>{guide.description}</CardDescription>
              </CardHeader>
              <CardContent>
                <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
                  {guide.steps.map((step) => <li key={step}>{step}</li>)}
                </ol>
              </CardContent>
            </Card>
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
