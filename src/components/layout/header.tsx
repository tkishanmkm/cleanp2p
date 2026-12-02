
"use client";

import Link from "next/link";
import { useState } from "react";
import { Globe, Menu, ChevronDown, User, Settings, LogOut, Wallet } from "lucide-react";
import { 
  HdBuyCoinIcon, 
  HdSellCoinIcon, 
  HdCreateAdIcon, 
  HdGuideBookIcon, 
  HdTermsPolicyIcon, 
  HdSecurityShieldIcon, 
  HdSupportIcon, 
  HdDashboardIcon,
  HdWalletsIcon,
  HdProfileIcon,
  HdSettingsIcon,
  HdTicketsIcon,
  HdMyAdsIcon,
  HdMyTradesIcon,
} from "@/components/hd-nav-icons";
import { Button } from "@/components/ui/button";
import { Logo } from "@/components/logo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuGroup,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuPortal,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { LANGUAGES } from "@/lib/constants";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetTrigger } from "@/components/ui/sheet";
import { ModeToggle } from "../mode-toggle";
import { useI18n, useAppLanguage } from "@/context/i18n-context";
import type { Language } from "@/lib/types";
import { useAuth } from '@/components/providers/auth-provider';
import { useWallet } from '@/context/wallet-context';
import { useRouter, usePathname } from 'next/navigation';
import { useToast } from '@/hooks/use-toast';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { DefaultAvatar } from '@/components/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { getPublicHandle } from '@/utils/userPrivacy';
import { NotificationBell } from '@/components/notifications/notification-bell';
import { LocalizedText } from '@/components/i18n/localized-text';


const mobileNavLinks = [
  { href: "/buy", label: "Buy Coin", icon: HdBuyCoinIcon },
  { href: "/sell", label: "Sell Coin", icon: HdSellCoinIcon },
  { href: "/wallets", label: "Wallet", icon: HdWalletsIcon },
  { href: "/contact", label: "Support", icon: HdSupportIcon },
];

export function Header() {
  const appLocaleForFormatting = useAppLanguage();
  const { language, setLanguage, t } = useI18n();
  const { user, isUserLoading, signOut } = useAuth();
  const { totalConvertedValue, preferredCurrency } = useWallet();
  const router = useRouter();
  const pathname = usePathname();
  const isHomePage = pathname === '/';
  const { toast } = useToast();
  const selectedLanguage = LANGUAGES.flatMap(l => l.dialects || l).find(l => l.code === language) || LANGUAGES[0];


  const handleLanguageSelect = (language: Language) => {
    setLanguage(language.code);
  };
  
  const handleLogout = async () => {
    try {
      await signOut();
      toast({ title: "Logged Out", description: "You have been successfully logged out." });
      router.push('/login');
    } catch (error) {
      toast({ variant: "destructive", title: t('navigation.logoutFailed'), description: t('navigation.logoutFailedDescription') });
    }
  };

  return (
    <header className="sticky top-0 z-50 w-full border-b border-border bg-background shadow-xs">
      <div className="flex h-16 items-center justify-between px-3 md:px-6">
        <div className="flex items-center gap-0 md:gap-2">
            <Sheet>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="md:hidden -ml-1 h-9 w-9">
                  <Menu className="h-6 w-6" />
                  <span className="sr-only">{t('navigation.toggleNavigation')}</span>
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="flex flex-col">
                  <SheetHeader className="border-b pb-6 mb-6">
                      <SheetTitle asChild>
                          <Link href="/">
                              <Logo />
                          </Link>
                      </SheetTitle>
                      <SheetDescription className="sr-only">{t('navigation.mainNavigation')}</SheetDescription>
                  </SheetHeader>
                <nav className="flex flex-col gap-4">
                  {mobileNavLinks.map((link) => {
                    const IconComponent = link.icon;
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        className="flex items-center gap-3 text-lg font-medium text-foreground hover:text-accent-foreground py-2"
                      >
                        {IconComponent && <IconComponent className="h-5 w-5 text-[#9273FC]" />}
                        <span>{link.href === '/buy' ? t('navigation.buyCoin') : link.href === '/sell' ? t('navigation.sellCoin') : link.href === '/wallets' ? t('navigation.wallet') : t('navigation.support')}</span>
                      </Link>
                    );
                  })}
                </nav>
                 <div className="mt-auto">
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button variant="outline" className="w-full justify-start">
                            <Globe className="mr-2 h-4 w-4" />
                            <span>{selectedLanguage.nativeName}</span>
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                            {LANGUAGES.map((lang) =>
                            lang.dialects ? (
                                <DropdownMenuSub key={lang.code}>
                                <DropdownMenuSubTrigger>
                                    <div className="flex flex-col items-start">
                                    <span className="font-medium">{lang.nativeName}</span>
                                    </div>
                                </DropdownMenuSubTrigger>
                                <DropdownMenuPortal>
                                    <DropdownMenuSubContent>
                                    {lang.dialects.map((dialect) => (
                                        <DropdownMenuItem key={dialect.code} onClick={() => handleLanguageSelect(dialect)}>
                                        <div className="flex flex-col">
                                            <span className="font-medium">{dialect.nativeName}</span>
                                        </div>
                                        </DropdownMenuItem>
                                    ))}
                                    </DropdownMenuSubContent>
                                </DropdownMenuPortal>
                                </DropdownMenuSub>
                            ) : (
                                <DropdownMenuItem key={lang.code} onClick={() => handleLanguageSelect(lang)}>
                                <div className="flex flex-col">
                                    <span className="font-medium">{lang.nativeName}</span>
                                </div>
                                </DropdownMenuItem>
                            )
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
              </SheetContent>
            </Sheet>
          
          {/* Logo */}
          <Link href="/">
            <Logo />
          </Link>
          
          {/* Desktop Nav */}
          <nav className="hidden md:flex items-center gap-6 text-sm ml-6">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                 <Button variant="ghost" className="font-medium text-foreground/80 transition-colors hover:text-foreground px-0">
                    {<LocalizedText value={"\r\n                    Trade\r\n                    "} />}<ChevronDown className="relative top-[1px] ml-1 h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuGroup>
                    <DropdownMenuItem asChild>
                        <Link href="/buy" className="flex items-center gap-2">
                            <HdBuyCoinIcon className="h-4 w-4 text-[#9273FC]" />
                            {<LocalizedText value={"Buy Coin"} />}</Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <Link href="/sell" className="flex items-center gap-2">
                            <HdSellCoinIcon className="h-4 w-4 text-[#9273FC]" />
                            {<LocalizedText value={"Sell Coin"} />}</Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                        <Link href="/ads/create" className="flex items-center gap-2">
                            <HdCreateAdIcon className="h-4 w-4 text-[#9273FC]" />
                            {<LocalizedText value={"Create Ad"} />}</Link>
                    </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
             <Link
                href="/wallets"
                className="font-medium text-foreground/80 transition-colors hover:text-foreground"
              >
                {<LocalizedText value={"Wallet"} />}</Link>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="font-medium text-foreground/80 transition-colors hover:text-foreground px-0">
                  {<LocalizedText value={"\r\n                  Resources\r\n                  "} />}<ChevronDown className="relative top-[1px] ml-1 h-3 w-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <Link href="/academy" className="flex items-center gap-2">
                      <HdGuideBookIcon className="h-4 w-4 text-[#9273FC]" />
                      {<LocalizedText value={"Wayones Academy"} />}</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/faq" className="flex items-center gap-2">
                      <HdSupportIcon className="h-4 w-4 text-[#9273FC]" />
                      {<LocalizedText value={"FAQ"} />}</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/guides" className="flex items-center gap-2">
                      <HdGuideBookIcon className="h-4 w-4 text-[#9273FC]" />
                      {<LocalizedText value={"\r\n                      Trading Guides\r\n                    "} />}</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/terms" className="flex items-center gap-2">
                      <HdTermsPolicyIcon className="h-4 w-4 text-[#9273FC]" />
                      {<LocalizedText value={"Terms of Service"} />}</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/policy" className="flex items-center gap-2">
                      <HdSecurityShieldIcon className="h-4 w-4 text-[#9273FC]" />
                      {<LocalizedText value={"Privacy Policy"} />}</Link>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
             <Link
                href="/contact"
                className="font-medium text-foreground/80 transition-colors hover:text-foreground"
              >
                {<LocalizedText value={"Support"} />}</Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
            {user && !isHomePage && <NotificationBell />}
            <ModeToggle />
             <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" className="hidden sm:inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
                  <Globe className="h-4 w-4" />
                   <span>{selectedLanguage.code.toUpperCase()}</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-56">
                {LANGUAGES.map((lang) => (
                  lang.dialects ? (
                    <DropdownMenuSub key={lang.code}>
                      <DropdownMenuSubTrigger>
                        <div className="flex flex-col items-start">
                          <span className="font-medium">{lang.nativeName}</span>
                          <span className="text-xs text-muted-foreground">{lang.name}</span>
                        </div>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuPortal>
                        <DropdownMenuSubContent>
                          {lang.dialects.map(dialect => (
                            <DropdownMenuItem key={dialect.code} onClick={() => handleLanguageSelect(dialect)}>
                              <div className="flex flex-col">
                                  <span className="font-medium">{dialect.nativeName}</span>
                                  <span className="text-xs text-muted-foreground">{dialect.name}</span>
                              </div>
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuSubContent>
                      </DropdownMenuPortal>
                    </DropdownMenuSub>
                  ) : (
                    <DropdownMenuItem key={lang.code} onClick={() => handleLanguageSelect(lang)}>
                      <div className="flex flex-col">
                          <span className="font-medium">{lang.nativeName}</span>
                          <span className="text-xs text-muted-foreground">{lang.name}</span>
                      </div>
                    </DropdownMenuItem>
                  )
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            
            {isUserLoading ? (
              <Skeleton className="h-10 w-24" />
            ) : user ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                   <Button variant="ghost" className="flex shrink-0 items-center gap-1.5 md:gap-2 p-1 h-auto rounded-md">
                    <Avatar className="h-8 w-8 shrink-0">
                      {(user.photoURL || user.avatar_url || (user as any).photo_url) ? (
                        <AvatarImage src={user.photoURL || user.avatar_url || (user as any).photo_url} alt={user.displayName || 'User Avatar'} />
                      ) : (
                        <AvatarFallback className="bg-transparent">
                          <DefaultAvatar />
                        </AvatarFallback>
                      )}
                    </Avatar>
                    <div className="hidden sm:block flex-shrink min-w-0 text-left">
                        {user.displayName ? (
                          <p className="font-semibold text-sm leading-tight truncate">{getPublicHandle(user.displayName)}</p>
                        ) : (
                          <Skeleton className="h-4 w-16" />
                        )}
                        <div className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 font-mono leading-none mt-0.5">
                          <Wallet className="h-2.5 w-2.5 text-emerald-500 shrink-0" />
                          <span className="truncate">
                            {totalConvertedValue.toLocaleString(appLocaleForFormatting, {
                              style: 'currency',
                              currency: preferredCurrency,
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}
                          </span>
                        </div>
                    </div>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <div className="px-3 py-2 border-b border-border/60 mb-1">
                    <p className="text-xs font-bold text-foreground truncate">{getPublicHandle(user.displayName)}</p>
                    <div className="flex items-center gap-1.5 mt-1 text-xs">
                      <Wallet className="w-3 h-3 text-emerald-500 shrink-0" />
                      <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-xs">
                        {totalConvertedValue.toLocaleString(appLocaleForFormatting, {
                          style: 'currency',
                          currency: preferredCurrency,
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard" className="flex items-center gap-2.5">
                      <HdDashboardIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.dashboard')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/profile" className="flex items-center gap-2.5">
                      <HdProfileIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.profile')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/wallets" className="flex items-center gap-2.5">
                      <HdWalletsIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.wallets')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/my-ads" className="flex items-center gap-2.5">
                      <HdMyAdsIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.myAds')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/trades" className="flex items-center gap-2.5">
                      <HdMyTradesIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.myTrades')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/my-tickets" className="flex items-center gap-2.5">
                      <HdTicketsIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.myTickets')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/settings" className="flex items-center gap-2.5">
                      <HdSettingsIcon className="h-4 w-4 text-[#9273FC]" />
                      <span>{t('navigation.settings')}</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleLogout} className="text-destructive">
                    <LogOut className="mr-2 h-4 w-4" />
                    <span>{t('navigation.logout')}</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                <Button variant="ghost" asChild className="text-foreground/80 px-2 font-semibold">
                  <Link href="/login">{t('navigation.login')}</Link>
                </Button>
                <Button asChild>
                  <Link href="/signup">{t('navigation.joinUs')}</Link>
                </Button>
              </>
            )}

        </div>
      </div>
    </header>
  );
}
