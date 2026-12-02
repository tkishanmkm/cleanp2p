'use client';

import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import { LANGUAGES, SUPPORTED_LANGUAGE_CODES } from '@/lib/constants';
import { useOptionalAuth } from '@/components/providers/auth-provider';
import { supabase } from '@/lib/supabase/client';
import { createTranslationTemplate, matchTranslationTemplate, type TranslationTemplate } from '@/lib/i18n-template';
import { isLikelyCorruptedTranslation } from '@/lib/i18n-text-quality';

// Import all active locale data
import en from '@/locales/en.json';
import ar from '@/locales/ar.json';
import fr from '@/locales/fr.json';
import hi from '@/locales/hi.json';
import ko from '@/locales/ko.json';
import ptBR from '@/locales/pt-BR.json';
import ru from '@/locales/ru.json';
import es from '@/locales/es.json';
import vi from '@/locales/vi.json';
import zhCN from '@/locales/zh-CN.json';
import zhTW from '@/locales/zh-TW.json';

const translations: Record<string, any> = {
  en,
  ar,
  fr,
  hi,
  ko,
  'pt-BR': ptBR,
  ru,
  es,
  vi,
  'zh-CN': zhCN,
  'zh-TW': zhTW,
};


interface I18nContextType {
  t: (key: string, values?: Record<string, string | number>) => string;
  translateText: (text: string) => string;
  setLanguage: (lang: string) => void;
  language: string;
}



const persistLanguageCookie = (lang: string) => {
  if (typeof document === 'undefined') return;
  document.cookie = 'paxones-language=' + encodeURIComponent(lang) + '; path=/; max-age=31536000; samesite=lax';
};

const readLanguageCookie = (): string | null => {
  if (typeof document === 'undefined') return null;
  const cookie = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('paxones-language='));
  if (!cookie) return null;
  try { return decodeURIComponent(cookie.slice('paxones-language='.length)); } catch { return null; }
};

const decodeUiText = (value: string) => value
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&ldquo;|&rdquo;/g, '"')
  .replace(/&lsquo;|&rsquo;/g, "'")
  .replace(/&mdash;/g, String.fromCharCode(8212))
  .replace(/&ndash;/g, String.fromCharCode(8211))
  .replace(/&nbsp;/g, ' ');

const englishTextKeys = new Map<string, string>();
const englishTextTemplates: TranslationTemplate[] = [];
const indexEnglishText = (value: unknown, prefix = '') => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [part, child] of Object.entries(value as Record<string, unknown>)) {
    const key = prefix ? prefix + '.' + part : part;
    if (typeof child === 'string') {
      const normalized = decodeUiText(child).replace(/\s+/g, ' ').trim();
      if (!normalized || !/[A-Za-z]/.test(normalized)) continue;
      if (!englishTextKeys.has(normalized) || key.startsWith('common.')) englishTextKeys.set(normalized, key);
      const template = createTranslationTemplate(key, normalized);
      if (template) englishTextTemplates.push(template);
    } else if (child && typeof child === 'object') {
      indexEnglishText(child, key);
    }
  }
};
indexEnglishText(en);

const I18nContext = createContext<I18nContextType | undefined>(undefined);

const getNestedValue = (obj: any, key: string) => {
  return key.split('.').reduce((acc, part) => acc && acc[part], obj);
};

export function I18nProvider({ children }: { children: ReactNode }) {
  const authContext = useOptionalAuth();
  const authenticatedUserId = authContext?.user?.uid || null;
  const authenticatedSupabaseUserId = authContext?.supabaseUser?.id || null;
  const cloudPreferredLanguage = authContext?.supabaseUser?.user_metadata?.preferred_language;
  const cloudLanguageUpdatedAt = authContext?.supabaseUser?.user_metadata?.preferred_language_updated_at;
  const [language, setLanguageState] = useState('en');
  const [messages, setMessages] = useState(translations.en);

  useEffect(() => {
    try {
      const savedLang = ['paxones-language', 'tradeflow-lang']
        .map((key) => localStorage.getItem(key))
        .find((value): value is string => Boolean(value && SUPPORTED_LANGUAGE_CODES.includes(value)))
        || (() => { const cookieLanguage = readLanguageCookie(); return cookieLanguage && SUPPORTED_LANGUAGE_CODES.includes(cookieLanguage) ? cookieLanguage : null; })();
      if (savedLang) {
        persistLanguageCookie(savedLang);
        setLanguageState(savedLang);
        return;
      }

      if (typeof navigator !== 'undefined') {
        const browserLanguages = [navigator.language, ...(navigator.languages || [])].filter(Boolean);
        const exactLanguage = browserLanguages
          .map((value) => LANGUAGES.find((item) => item.code.toLowerCase() === value.toLowerCase()))
          .find(Boolean);
        const baseLanguage = exactLanguage || browserLanguages
          .map((value) => LANGUAGES.find((item) => item.code.split('-')[0].toLowerCase() === value.split('-')[0].toLowerCase()))
          .find(Boolean);
        if (baseLanguage) {
          persistLanguageCookie(baseLanguage.code);
          setLanguageState(baseLanguage.code);
          return;
        }
      }
      setLanguageState('en');
    } catch {
      setLanguageState('en');
    }
  }, []);

  // Reconcile browser preference with the signed-in user's Supabase Auth metadata.
  // Auth metadata keeps the chosen interface language available on other devices
  // without requiring a new profiles-table column or a database migration.
  useEffect(() => {
    if (!authenticatedUserId || typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem('p2p_preferences_' + authenticatedUserId);
      const preferences = raw ? JSON.parse(raw) as { language?: unknown; languageUpdatedAt?: unknown } : {};
      const localLanguage = typeof preferences.language === 'string' && SUPPORTED_LANGUAGE_CODES.includes(preferences.language)
        ? preferences.language : null;
      const localTime = typeof preferences.languageUpdatedAt === 'string' ? Date.parse(preferences.languageUpdatedAt) : 0;
      const remoteLanguage = typeof cloudPreferredLanguage === 'string' && SUPPORTED_LANGUAGE_CODES.includes(cloudPreferredLanguage)
        ? cloudPreferredLanguage : null;
      const remoteTime = typeof cloudLanguageUpdatedAt === 'string' ? Date.parse(cloudLanguageUpdatedAt) : 0;
      const selected = remoteLanguage && (!localLanguage || (Number.isFinite(remoteTime) && remoteTime > (Number.isFinite(localTime) ? localTime : 0)))
        ? remoteLanguage : localLanguage || remoteLanguage;
      if (!selected) return;
      setLanguageState(selected);
      persistLanguageCookie(selected);
      localStorage.setItem('tradeflow-lang', selected);
      localStorage.setItem('paxones-language', selected);
      localStorage.setItem('p2p_preferences_' + authenticatedUserId, JSON.stringify({ ...preferences, language: selected }));
    } catch {
      // Malformed or unavailable local preferences must never block app startup.
    }
  }, [authenticatedUserId, cloudPreferredLanguage, cloudLanguageUpdatedAt]);

  useEffect(() => {
    const isSupported = (value: unknown): value is string =>
      typeof value === 'string' && SUPPORTED_LANGUAGE_CODES.includes(value);
    const syncLanguage = (event: Event) => {
      const lang = (event as CustomEvent<string>).detail;
      if (isSupported(lang)) setLanguageState(lang);
    };
    const syncStorageLanguage = (event: StorageEvent) => {
      if (event.key && !['paxones-language', 'tradeflow-lang'].includes(event.key)) return;
      if (isSupported(event.newValue)) setLanguageState(event.newValue);
    };
    window.addEventListener('language-changed', syncLanguage);
    window.addEventListener('storage', syncStorageLanguage);
    return () => {
      window.removeEventListener('language-changed', syncLanguage);
      window.removeEventListener('storage', syncStorageLanguage);
    };
  }, []);

  useEffect(() => {
    setMessages(translations[language] || translations.en);
  }, [language]);

  // Keep assistive technology, browser language tools, and layout direction in sync
  // with the selected locale. Arabic is the only currently supported RTL locale.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);

  const setLanguage = useCallback((lang: string) => {
    if (!SUPPORTED_LANGUAGE_CODES.includes(lang) || !translations[lang]) return;
    // Keep the selected locale consistent across navigation, reloads and signed-in devices.
    const updatedAt = new Date().toISOString();
    try {
      localStorage.setItem('tradeflow-lang', lang);
      localStorage.setItem('paxones-language', lang);
      persistLanguageCookie(lang);
      if (authenticatedUserId) {
        const preferenceKey = 'p2p_preferences_' + authenticatedUserId;
        const current = JSON.parse(localStorage.getItem(preferenceKey) || '{}') as Record<string, unknown>;
        localStorage.setItem(preferenceKey, JSON.stringify({ ...current, language: lang, languageUpdatedAt: updatedAt }));
      }
    } catch {
      // Keep the selection in memory for the current page session.
    }
    setLanguageState(lang);
    if (authenticatedSupabaseUserId) {
      void supabase.auth.updateUser({ data: { preferred_language: lang, preferred_language_updated_at: updatedAt } }).then(({ error }) => {
        if (error) console.warn('Could not sync language preference to the signed-in account:', error.message);
      }).catch((error) => console.warn('Could not sync language preference to the signed-in account:', error));
    }
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('language-changed', { detail: lang }));
  }, [authenticatedUserId, authenticatedSupabaseUserId]);

  // Delegate native language-select changes from the root provider so selection
  // stays reliable across public, authentication and admin routes.
  useEffect(() => {
    const handleNativeLanguageChange = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement) || target.dataset.languageSelect !== 'true') return;
      if (SUPPORTED_LANGUAGE_CODES.includes(target.value)) setLanguage(target.value);
    };
    document.documentElement.dataset.languageSelectionReady = 'true';
    document.addEventListener('change', handleNativeLanguageChange, true);
    return () => {
      document.removeEventListener('change', handleNativeLanguageChange, true);
      delete document.documentElement.dataset.languageSelectionReady;
    };
  }, [setLanguage]);

  const t = useCallback((key: string, values?: Record<string, string | number>): string => {
    const candidate = getNestedValue(messages, key);
    const value = typeof candidate === 'string' && isLikelyCorruptedTranslation(candidate)
      ? undefined
      : candidate;
    const enValue = value !== undefined && value !== null && value !== ''
      ? value
      : getNestedValue(translations.en, key);
    if (enValue === undefined || enValue === null || enValue === '') return key;
    const text = String(enValue);
    return values ? text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : match
    ) : text;
  }, [messages]);

  const translateText = useCallback((text: string): string => {
    const normalized = decodeUiText(text).replace(/\s+/g, ' ').trim();
    const key = englishTextKeys.get(normalized);
    if (key) return t(key);
    for (const template of englishTextTemplates) {
      const values = matchTranslationTemplate(normalized, template);
      if (values) return t(template.key, values);
    }
    return decodeUiText(text);
  }, [t]);

  // Translate legacy browser dialogs through the same locale dictionary.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const nativeAlert = window.alert;
    const nativeConfirm = window.confirm;
    const nativePrompt = window.prompt;
    const localizedAlert = (message?: string) => nativeAlert.call(window, translateText(String(message ?? '')));
    const localizedConfirm = (message?: string) => nativeConfirm.call(window, translateText(String(message ?? '')));
    const localizedPrompt = (message?: string, defaultValue?: string) => nativePrompt.call(window, translateText(String(message ?? '')), defaultValue);
    window.alert = localizedAlert;
    window.confirm = localizedConfirm;
    window.prompt = localizedPrompt;
    return () => {
      if (window.alert === localizedAlert) window.alert = nativeAlert;
      if (window.confirm === localizedConfirm) window.confirm = nativeConfirm;
      if (window.prompt === localizedPrompt) window.prompt = nativePrompt;
    };
  }, [translateText]);

  return (
    <I18nContext.Provider value={{ t, translateText, setLanguage, language }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  const context = useContext(I18nContext);
  if (context === undefined) {
    throw new Error('useI18n must be used within an I18nProvider');
  }
  return context;
}

/** Safe identity fallback for shared UI primitives rendered outside the provider. */
export function useOptionalI18n() {
  return useContext(I18nContext) ?? {
    t: (key: string) => key,
    translateText: (text: string) => text,
    setLanguage: (_language: string) => undefined,
    language: 'en',
  };
}


/** Selected UI locale for formatting numbers and dates in client components. */
export function useAppLanguage(): string {
  return useOptionalI18n().language || 'en';
}
