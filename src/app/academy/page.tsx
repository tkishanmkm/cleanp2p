"use client";

import React, { useState } from 'react';
import Link from 'next/link';
import { 
  GraduationCap, 
  BookOpen, 
  ShieldCheck, 
  Scale, 
  AlertTriangle, 
  Lock, 
  ArrowRight,
  ArrowLeft,
  CheckCircle2, 
  Search, 
  HelpCircle, 
  FileCheck,
  TrendingUp,
  Award,
  Clock,
  Sparkles
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useI18n } from '@/context/i18n-context';
import { LocalizedText } from '@/components/i18n/localized-text';

export default function AcademyPage() {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'all' | 'escrow' | 'disputes' | 'safety' | 'merchants'>('all');

  const guides = [
    {
      id: 'how-p2p-escrow-works', category: 'escrow',
      titleKey: 'academyPage.escrowTitle', excerptKey: 'academyPage.escrowExcerpt', readTimeKey: 'academyPage.readTime4',
      contentKeys: ['academyPage.escrowPoint1', 'academyPage.escrowPoint2', 'academyPage.escrowPoint3', 'academyPage.escrowPoint4'],
    },
    {
      id: 'dispute-resolution-guide', category: 'disputes',
      titleKey: 'academyPage.disputeTitle', excerptKey: 'academyPage.disputeExcerpt', readTimeKey: 'academyPage.readTime6',
      contentKeys: ['academyPage.disputePoint1', 'academyPage.disputePoint2', 'academyPage.disputePoint3', 'academyPage.disputePoint4'],
    },
    {
      id: 'anti-fraud-and-safety', category: 'safety',
      titleKey: 'academyPage.safetyTitle', excerptKey: 'academyPage.safetyExcerpt', readTimeKey: 'academyPage.readTime5',
      contentKeys: ['academyPage.safetyPoint1', 'academyPage.safetyPoint2', 'academyPage.safetyPoint3'],
    },
    {
      id: 'becoming-a-verified-merchant', category: 'merchants',
      titleKey: 'academyPage.merchantTitle', excerptKey: 'academyPage.merchantExcerpt', readTimeKey: 'academyPage.readTime5',
      contentKeys: ['academyPage.merchantPoint1', 'academyPage.merchantPoint2', 'academyPage.merchantPoint3'],
    }
  ];

  const filteredGuides = guides.filter((guide) => {
    const matchesCategory = selectedCategory === 'all' || guide.category === selectedCategory;
    const searchableText = [
      t(guide.titleKey),
      t(guide.excerptKey),
      ...guide.contentKeys.map((key) => t(key)),
    ].join(' ').toLocaleLowerCase();
    const matchesSearch = searchableText.includes(search.trim().toLocaleLowerCase());
    return matchesCategory && matchesSearch;
  });

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 sm:py-10 space-y-8">
      <Link href="/dashboard" className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm font-medium text-foreground hover:bg-muted transition-colors">
        <ArrowLeft className="h-4 w-4" /> {t('academyPage.backHome')}
      </Link>
      {/* Hero Section */}
      <div className="text-center space-y-4 max-w-3xl mx-auto">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-primary/10 border border-primary/20 text-primary text-xs font-bold">
          <GraduationCap className="h-4 w-4" />
          <span>{t('academyPage.brand')}</span>
        </div>

        <h1 className="text-3xl sm:text-5xl font-black text-foreground tracking-tight leading-tight">
          {t('academyPage.headline')}
        </h1>

        <p className="text-sm sm:text-base text-muted-foreground font-normal leading-relaxed">
          {t('academyPage.intro')}
        </p>

        {/* Search Bar */}
        <div className="relative max-w-xl mx-auto pt-2">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={t('academyPage.searchPlaceholder')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-11 h-12 rounded-2xl bg-card border-border shadow-sm text-sm"
          />
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap items-center justify-center gap-2">
        {[
          { id: 'all', key: 'academyPage.allArticles' },
          { id: 'escrow', key: 'academyPage.escrowCategory' },
          { id: 'disputes', key: 'academyPage.disputeCategory' },
          { id: 'safety', key: 'academyPage.safetyCategory' },
          { id: 'merchants', key: 'academyPage.merchantCategory' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSelectedCategory(tab.id as any)}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              selectedCategory === tab.id
                ? 'bg-primary text-primary-foreground shadow-sm'
                : 'bg-card border border-border text-muted-foreground hover:text-foreground'
            }`}
          >
            {t(tab.key)}
          </button>
        ))}
      </div>

      {/* Guides Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {filteredGuides.map((guide) => (
          <Card key={guide.id} className="rounded-3xl border border-border bg-card shadow-md flex flex-col justify-between overflow-hidden">
            <CardHeader className="p-6 pb-4 space-y-3">
              <div className="flex items-center justify-between">
                <Badge variant="outline" className="capitalize bg-primary/10 text-primary border-primary/30 text-[11px] font-bold">
                  {t(`academyPage.${guide.category === 'escrow' ? 'escrowCategory' : guide.category === 'disputes' ? 'disputeCategory' : guide.category === 'safety' ? 'safetyCategory' : 'merchantCategory'}`)}
                </Badge>
                <span className="text-xs text-muted-foreground font-medium flex items-center gap-1">
                  <Clock className="h-3 w-3" /> {t(guide.readTimeKey)}
                </span>
              </div>

              <CardTitle className="text-xl font-bold text-foreground leading-snug">
                {t(guide.titleKey)}
              </CardTitle>

              <CardDescription className="text-xs sm:text-sm text-muted-foreground leading-relaxed font-normal">
                {t(guide.excerptKey)}
              </CardDescription>
            </CardHeader>

            <CardContent className="p-6 pt-0 space-y-3">
              <div className="p-4 rounded-2xl bg-muted/60 border border-border space-y-2 text-xs text-foreground">
                <p className="font-bold text-foreground">{t('academyPage.keyTakeaways')}</p>
                <ul className="space-y-1.5 list-disc pl-4 text-[11px] sm:text-xs">
                  {guide.contentKeys.map((contentKey, i) => (
                    <li key={i} className="leading-relaxed">{t(contentKey)}</li>
                  ))}
                </ul>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Platform Leadership Notice citing CEO Samuel Parker (Text Format Only, strictly no photo/avatar) */}
      <div className="p-6 sm:p-8 rounded-3xl bg-card text-card-foreground border border-border shadow-xl space-y-4">
        <div className="flex items-center gap-2.5 text-primary">
          <Award className="h-5 w-5" />
          <h2 className="text-lg font-black tracking-wide uppercase">{t('academyPage.leadershipNotice')}</h2>
        </div>

        <blockquote className="text-sm sm:text-base italic text-muted-foreground leading-relaxed border-l-2 border-primary pl-4">
          {<LocalizedText value={"\r\n          &ldquo;"} />}{t('academyPage.leadershipQuote')}{<LocalizedText value={"&rdquo;\r\n        "} />}</blockquote>

        <div className="pt-2 text-xs text-muted-foreground font-sans">
          <p className="font-bold text-foreground text-sm">{<LocalizedText value={"Samuel Parker"} />}</p>
          <p className="text-muted-foreground">{t('academyPage.ceoTitle')}</p>
        </div>
      </div>
    </div>
  );
}
