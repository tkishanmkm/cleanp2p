'use client';

import Link from 'next/link';
import { Logo } from '@/components/logo';
import { useI18n } from '@/context/i18n-context';
import { LocalizedText } from '@/components/i18n/localized-text';

export function Footer() {
  const { t } = useI18n();

  return (
    <footer className="w-full bg-slate-50 dark:bg-[#07090e] border-t border-slate-200 dark:border-[#1e2640] py-12 px-6 text-slate-600 dark:text-slate-400 text-xs transition-colors duration-200">
      <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-8 mb-8">
        {/* Brand & Contact Information */}
        <div className="space-y-3">
          <Link href="/" className="inline-block">
            <Logo variant="desktop" className="h-12 md:h-14" />
          </Link>
          <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
            {<LocalizedText value={"\r\n            Secure, peer-to-peer cryptocurrency trading platform with automated escrow protection.\r\n          "} />}</p>
          <div className="pt-2">
            <span className="block text-slate-500 dark:text-slate-500 font-medium mb-1">{t('footer.contact')}:</span>
            <a 
              href="mailto:support@wayones.com"
              className="inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-200 hover:text-[#9273FC] dark:hover:text-[#9273FC] font-mono text-sm underline transition-colors"
            >
              <svg className="h-3.5 w-3.5 text-[#9273FC]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M12 2.5L20.5 7.5V16.5L12 21.5L3.5 16.5V7.5L12 2.5Z" />
                <circle cx="12" cy="12" r="2" fill="currentColor" />
              </svg>
              {<LocalizedText value={"\r\n              support@wayones.com\r\n            "} />}</a>
          </div>
        </div>

        {/* Quick Links */}
        <div>
          <h4 className="text-slate-900 dark:text-white font-semibold mb-3">{<LocalizedText value={"Trading"} />}</h4>
          <ul className="space-y-2">
            <li><Link href="/buy" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"Buy coin"} />}</Link></li>
            <li><Link href="/sell" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"Sell coin"} />}</Link></li>
            <li><Link href="/ads/create" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"Post an Ad"} />}</Link></li>
            <li><Link href="/transfer" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"Internal Transfer (1.5% Fee)"} />}</Link></li>
          </ul>
        </div>

        {/* Support & Help */}
        <div>
          <h4 className="text-slate-900 dark:text-white font-semibold mb-3">{<LocalizedText value={"Support & Help"} />}</h4>
          <ul className="space-y-2">
            <li>
              <a href="mailto:support@wayones.com" className="hover:text-slate-900 dark:hover:text-white transition-colors flex items-center gap-1.5">
                <svg className="h-3.5 w-3.5 text-[#9273FC]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M8 12C8 9.79 9.79 8 12 8C14.21 8 16 9.79 16 12C16 14.21 14.21 16 12 16" />
                  <circle cx="12" cy="12" r="1.5" fill="currentColor" />
                </svg>
                {<LocalizedText value={"\r\n                Help Desk (support@wayones.com)\r\n              "} />}</a>
            </li>
            <li><Link href="/faq" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"FAQ & User Guides"} />}</Link></li>
            <li><Link href="/support" className="hover:text-slate-900 dark:hover:text-white transition-colors">{<LocalizedText value={"Submit Support Ticket"} />}</Link></li>
          </ul>
        </div>

        {/* Legal Disclosures */}
        <div>
          <h4 className="text-slate-900 dark:text-white font-semibold mb-3">{t('footer.legal')}</h4>
          <ul className="space-y-2">
            <li><Link href="/terms" className="hover:text-slate-900 dark:hover:text-white transition-colors">{t('footer.terms')}</Link></li>
            <li><Link href="/policy" className="hover:text-slate-900 dark:hover:text-white transition-colors">{t('footer.privacy')}</Link></li>
          </ul>
        </div>
      </div>

      <p className="max-w-7xl mx-auto mb-5 text-[10px] leading-relaxed text-slate-500 dark:text-slate-500">
        {<LocalizedText value={"\r\n        Market data attribution: Cryptocurrency reference quotes from "} />}<a href="https://www.binance.com/en/markets" target="_blank" rel="noreferrer" className="underline hover:text-slate-800 dark:hover:text-slate-300">{<LocalizedText value={"Binance"} />}</a> {<LocalizedText value="and" after=" " />}<a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer" className="underline hover:text-slate-800 dark:hover:text-slate-300">{<LocalizedText value={"CoinGecko"} />}</a>{<LocalizedText value={"; daily foreign-exchange references from "} />}<a href="https://www.exchangerate-api.com/" target="_blank" rel="noreferrer" className="underline hover:text-slate-800 dark:hover:text-slate-300">{<LocalizedText value={"ExchangeRate-API"} />}</a>{<LocalizedText value={", with "} />}<a href="https://www.frankfurter.app/" target="_blank" rel="noreferrer" className="underline hover:text-slate-800 dark:hover:text-slate-300">{<LocalizedText value={"Frankfurter"} />}</a> {<LocalizedText value={" as fallback. Rates are indicative, not guaranteed execution prices.\r\n      "} />}</p>

      {/* Footer Bottom Bar */}
      <div className="max-w-7xl mx-auto pt-6 border-t border-slate-200 dark:border-[#1e2640]/50 flex flex-col md:flex-row justify-between items-center gap-4 text-[11px] text-slate-500 dark:text-slate-500">
        <p>{<LocalizedText value={"© 2026 Wayones™ "} />}{t('footer.copyright')}</p>
        <p className="flex items-center gap-1.5">
          <span>{<LocalizedText value={"Direct Channel:"} />}</span>
          <a href="mailto:support@wayones.com" className="text-slate-700 dark:text-slate-400 hover:text-[#9273FC] hover:underline flex items-center gap-1 font-mono">
            {<LocalizedText value={"\r\n            support@wayones.com\r\n          "} />}</a>
        </p>
      </div>
    </footer>
  );
}
