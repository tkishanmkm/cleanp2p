/* eslint-disable @next/next/no-img-element */
'use client';

import { LocalizedButton, LocalizedInput } from '@/components/i18n/localized-native-elements';
import React, { useState, useEffect, useRef, ChangeEvent, FormEvent, useMemo } from 'react';
import { createClient } from '@/utils/supabase/client';
import { useAuth } from '@/components/providers/auth-provider';
import {
  User,
  ShieldCheck,
  Lock,
  Sliders,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Upload,
  Trash2,
  Check,
  X,
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Mail,
  Laptop,
  Ban,
  Clock,
  Info,
  Search,
  Key,
  Smartphone,
  HelpCircle,
  ArrowRight,
  RefreshCw,
  Award,
  Store,
  Sparkles,
  Coins,
  Scale,
} from 'lucide-react';
import QRCode from 'qrcode.react';
import { formatTradeDisplayName, getTradeNamePreview, NameVisibility } from '@/lib/name-utils';
import {
  ALL_COUNTRIES,
  ALL_CURRENCIES,
  ALL_UTC_TIMEZONES,
  CountryItem,
  CurrencyItem,
  UtcTimezoneItem,
} from '@/lib/settings-constants';
import { FlagIcon } from '@/components/ui/flag-icon';
import { getCurrencyCountryCode } from '@/lib/currencies';
import { setUserTimezonePreference } from '@/lib/date-utils';
import { MERCHANT_TIERS, type MerchantTier } from '@/lib/merchant';
import { LANGUAGES } from '@/lib/constants';
import { useI18n } from '@/context/i18n-context';
import { MerchantBadge } from '@/components/merchant/merchant-badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { LocalizedText } from '@/components/i18n/localized-text';
import { SupabaseMfaManager } from '@/components/auth/supabase-mfa-manager';
import { assertPasswordNotCompromised } from '@/lib/security/password-breach-client';

// =========================================================================
// TYPES & LIST DEFINITIONS
// =========================================================================
export type CategoryKey = 'all' | 'profile' | 'preferences' | 'security' | 'identity' | 'merchants';
export type SecuritySubCategory = 'none' | 'password' | '2fa' | 'questions' | 'blocked' | 'sessions';

interface CategoryListItem {
  key: Exclude<CategoryKey, 'all'>;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
  badgeText?: string;
}

const CATEGORIES_LIST: CategoryListItem[] = [
  {
    key: 'profile',
    title: 'Profile',
    subtitle: 'Profile picture, username handle, and personal information',
    icon: User,
    badgeText: 'Avatar & Details',
  },
  {
    key: 'preferences',
    title: 'Preferences',
    subtitle: 'Trading preferences, default fiat currency, language, timezone, & alerts',
    icon: Sliders,
    badgeText: 'Trading & Alerts',
  },
  {
    key: 'security',
    title: 'Security',
    subtitle: 'Password, 2FA authenticator, security questions, blocked users, & sessions',
    icon: Lock,
    badgeText: 'Account Protection',
  },
  {
    key: 'identity',
    title: 'Identity Verification',
    subtitle: 'Tier 1 ($1,000 USD limit) vs Tier 2 (No Limit) & permanent document KYC',
    icon: ShieldCheck,
    badgeText: 'KYC & Limits',
  },
  {
    key: 'merchants',
    title: 'Merchant Program',
    subtitle: 'Apply for Verified Merchant tier, lock USDT escrow deposit, & unlock VIP perks',
    icon: Award,
    badgeText: 'VIP & Tiers',
  },
];

// Use the same supported locale registry as the app-wide i18n provider so
// Settings cannot persist a language code that the application cannot load.

const KYC_DOC_TYPES = [
  { id: 'PASSPORT', label: 'Passport' },
  { id: 'NATIONAL_ID', label: 'National ID Card' },
  { id: 'DRIVERS_LICENSE', label: "Driver's License" },
  { id: 'RESIDENCE_PERMIT', label: 'Residence Permit' },
  { id: 'GOVERNMENT_ID', label: 'Government-Issued Photo ID' },
];

const SECURITY_QUESTIONS = [
  'What was the name of your first pet?',
  'What city or town were you born in?',
  "What is your mother's maiden name?",
  'What was the make and model of your first vehicle?',
  'What was the name of your elementary school?',
  'What was the name of your childhood best friend?',
];

export default function SettingsPage() {
  const supabase = createClient();
  const { refreshProfile } = useAuth();
  const { language: activeAppLanguage, setLanguage: setAppLanguage, t } = useI18n();
  const categorySuffix: Record<Exclude<CategoryKey, 'all'>, string> = {
    profile: 'Profile', preferences: 'Preferences', security: 'Security', identity: 'Identity', merchants: 'Merchants',
  };
  const getCategoryText = (key: Exclude<CategoryKey, 'all'>, part: 'title' | 'Description' | 'Badge') =>
    t(`settings.category${categorySuffix[key]}${part === 'title' ? '' : part}`);

  // Navigation State: 'all' = simple list of categories; clicking one opens that category
  const [activeCategory, setActiveCategory] = useState<CategoryKey>('all');

  // Loading & Session State
  const [loading, setLoading] = useState(true);
  const [userId, setUserId] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [profile, setProfile] = useState<any>(null);

  // Status & Feedback Toast
  const [toastMsg, setToastMsg] = useState<{ id: number; type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [savingField, setSavingField] = useState<string | null>(null);

  // ----------------------------------------------------
  // 1. PROFILE STATE
  // ----------------------------------------------------
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const [username, setUsername] = useState('');
  const [isCheckingUsername, setIsCheckingUsername] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [usernameReason, setUsernameReason] = useState('');
  const [usernameTimer, setUsernameTimer] = useState<NodeJS.Timeout | null>(null);

  const [fullName, setFullName] = useState('');
  const [dob, setDob] = useState('');
  const [nameVisibility, setNameVisibility] = useState<'FULL' | 'PARTIAL' | 'HIDE'>('FULL');

  // ----------------------------------------------------
  // 2. IDENTITY VERIFICATION STATE
  // ----------------------------------------------------
  const frontDocInputRef = useRef<HTMLInputElement>(null);
  const backDocInputRef = useRef<HTMLInputElement>(null);
  const [kycCountry, setKycCountry] = useState('IN');
  const [kycRegulatoryDeclarationRecorded, setKycRegulatoryDeclarationRecorded] = useState(false);
  const [kycRegulatoryDeclarationLoading, setKycRegulatoryDeclarationLoading] = useState(true);
  const [kycNonUsResident, setKycNonUsResident] = useState(false);
  const [kycNotPoliticallyExposed, setKycNotPoliticallyExposed] = useState(false);
  const [isCountryModalOpen, setIsCountryModalOpen] = useState(false);
  const [countrySearchQuery, setCountrySearchQuery] = useState('');

  const [kycDocType, setKycDocType] = useState('PASSPORT');
  const [kycDocNumber, setKycDocNumber] = useState('');
  const [kycStreet, setKycStreet] = useState('');
  const [kycCity, setKycCity] = useState('');
  const [kycPostalCode, setKycPostalCode] = useState('');
  const [frontDocFile, setFrontDocFile] = useState<File | null>(null);
  const [frontDocName, setFrontDocName] = useState('');
  const [frontDocPreview, setFrontDocPreview] = useState<string | null>(null);
  const [backDocFile, setBackDocFile] = useState<File | null>(null);
  const [backDocName, setBackDocName] = useState('');
  const [backDocPreview, setBackDocPreview] = useState<string | null>(null);

  const [isKycSubmitted, setIsKycSubmitted] = useState(false);
  const [kycStatus, setKycStatus] = useState<'NOT_SUBMITTED' | 'NOT_STARTED' | 'PENDING' | 'VERIFIED' | 'REJECTED'>('NOT_SUBMITTED');
  const [kycRetryCount, setKycRetryCount] = useState<number>(0);
  const [kycCooldownHours, setKycCooldownHours] = useState<number>(0);
  const [kycIsPermanentlyRejected, setKycIsPermanentlyRejected] = useState(false);
  const [submittingKyc, setSubmittingKyc] = useState(false);

  // ----------------------------------------------------
  // 3. PREFERENCES STATE
  // ----------------------------------------------------
  const [currency, setCurrency] = useState('USD');
  const [isCurrencyModalOpen, setIsCurrencyModalOpen] = useState(false);
  const [currencySearchQuery, setCurrencySearchQuery] = useState('');

  const [language, setSelectedLanguage] = useState(activeAppLanguage);

  const [timezone, setTimezone] = useState('UTC±00:00');
  const [isTimezoneModalOpen, setIsTimezoneModalOpen] = useState(false);
  const [timezoneSearchQuery, setTimezoneSearchQuery] = useState('');

  const [autoReplyMessage, setAutoReplyMessage] = useState('');
  const [notifications, setNotifications] = useState({
    email_trade_requests: true,
    email_escrow_deposit: true,
    email_payment_sent: true,
    email_release_confirmation: true,
    chat_messages: true,
    sound_alerts: true,
    marketing_updates: false,
  });

  useEffect(() => {
    setSelectedLanguage(activeAppLanguage);
  }, [activeAppLanguage]);

  // ----------------------------------------------------
  // 5. MERCHANT PROGRAM STATE
  // ----------------------------------------------------
  const [applyingMerchantTier, setApplyingMerchantTier] = useState<string | null>(null);

  const handleApplyMerchant = async (tierKey: string) => {
    if (!userId) {
      notify('error', 'Please sign in to apply for Verified Merchant status.');
      return;
    }
    setApplyingMerchantTier(tierKey);
    try {
      const res = await fetch('/api/user/merchant-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetTier: tierKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to submit merchant application');

      notify('success', data.message || 'Merchant application submitted successfully!');
      setProfile((prev: any) => ({
        ...prev,
        merchant_tier: data.tier || tierKey,
        merchant_applied_tier: tierKey,
        merchant_status: 'ACTIVE',
        merchant_deposit_usdt: data.depositLocked || (MERCHANT_TIERS[tierKey as MerchantTier]?.requiredDepositUsdt || 0),
      }));
      await broadcastProfileUpdate({
        merchant_tier: data.tier || tierKey,
        merchant_status: 'ACTIVE',
      });
    } catch (err: any) {
      notify('error', err.message || 'Error applying for merchant tier');
    } finally {
      setApplyingMerchantTier(null);
    }
  };

  // ----------------------------------------------------
  // 4. SECURITY STATE (Clean sub-sub categories)
  // ----------------------------------------------------
  const [activeSecSub, setActiveSecSub] = useState<SecuritySubCategory>('none');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [is2faEnabled, setIs2faEnabled] = useState(false);
  const [twoFaStep, setTwoFaStep] = useState<'setup' | 'otp'>('setup');
  const [twoFaRecoveryCodes, setTwoFaRecoveryCodes] = useState<string[]>([]);
  const [twoFactorSecret, setTwoFactorSecret] = useState('');
  const [qrCodeSvg, setQrCodeSvg] = useState('');
  const [manualSecret, setManualSecret] = useState('');
  const [factorId, setFactorId] = useState('');
  const [totpUri, setTotpUri] = useState('');
  const [mfaLoading, setMfaLoading] = useState(false);
  const [mfaError, setMfaError] = useState('');
  const [twoFaOtpCode, setTwoFaOtpCode] = useState('');
  const [verifying2fa, setVerifying2fa] = useState(false);

  const [secQuestion, setSecQuestion] = useState(SECURITY_QUESTIONS[0]);
  const [secAnswer, setSecAnswer] = useState('');
  const [blockedUsers, setBlockedUsers] = useState<any[]>([]);
  const [unblockingId, setUnblockingId] = useState<string | null>(null);
  const [isMinorModalOpen, setIsMinorModalOpen] = useState(false);
  const [calculatedAge, setCalculatedAge] = useState<number>(0);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [isDisable2faModalOpen, setIsDisable2faModalOpen] = useState(false);
  const [disable2faOtp, setDisable2faOtp] = useState('');
  const [password2faOtp, setPassword2faOtp] = useState('');
  const [secQuestionOtp, setSecQuestionOtp] = useState('');

  const [sessions, setSessions] = useState<any[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadSessions = async () => {
      setSessionsLoading(true);
      setSessionsError(null);
      try {
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || !session?.access_token) throw new Error('Your sign-in session could not be verified.');
        const response = await fetch('/api/user/sessions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'enforce' }),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok || !Array.isArray(payload?.sessions)) {
          throw new Error(payload?.error || 'Device sessions are temporarily unavailable.');
        }
        const formatted = payload.sessions.slice(0, 3).map((item: any) => {
          const ua = String(item.user_agent || 'Unknown device');
          const browser = /Edg\//i.test(ua) ? 'Microsoft Edge' : /Firefox\//i.test(ua) ? 'Mozilla Firefox' : /Chrome\//i.test(ua) ? 'Google Chrome' : /Safari\//i.test(ua) ? 'Apple Safari' : 'Web Browser';
          const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS|Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'Desktop';
          const lastActiveAt = item.refreshed_at || item.updated_at || item.created_at;
          return {
            id: String(item.id),
            device: browser + ' on ' + os,
            userAgent: ua,
            ip: item.ip || null,
            lastLogin: item.created_at ? new Date(item.created_at).toLocaleString(activeAppLanguage) : 'Unknown',
            lastActive: item.is_current ? 'Active now' : lastActiveAt ? new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(String(lastActiveAt)) ? String(lastActiveAt) : String(lastActiveAt) + 'Z').toLocaleString(activeAppLanguage) : 'Unknown',
            isCurrent: item.is_current === true,
          };
        });
        if (active) setSessions(formatted);
      } catch (error) {
        if (active) {
          setSessions([]);
          setSessionsError(error instanceof Error ? error.message : 'Device sessions are temporarily unavailable.');
        }
      } finally {
        if (active) setSessionsLoading(false);
      }
    };
    void loadSessions();
    return () => { active = false; };
  }, [profile?.country, activeAppLanguage, supabase.auth]);

  // Is KYC locked (verified, approved, or pending verification)
  const isKycLocked =
    isKycSubmitted ||
    kycStatus?.toUpperCase() === 'VERIFIED' ||
    kycStatus?.toUpperCase() === 'APPROVED' ||
    kycStatus?.toUpperCase() === 'PENDING' ||
    profile?.kyc_status?.toLowerCase() === 'approved' ||
    Boolean(profile?.is_kyc_locked);

  // Filtered lists for search selectors
  const filteredCountries = useMemo(() => {
    const q = countrySearchQuery.trim().toLowerCase();
    if (!q) return ALL_COUNTRIES;
    return ALL_COUNTRIES.filter(
      (c) => c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q)
    );
  }, [countrySearchQuery]);

  const filteredCurrencies = useMemo(() => {
    const q = currencySearchQuery.trim().toLowerCase();
    if (!q) return ALL_CURRENCIES;
    return ALL_CURRENCIES.filter(
      (c) =>
        c.code.toLowerCase().includes(q) ||
        c.name.toLowerCase().includes(q) ||
        c.symbol.toLowerCase().includes(q)
    );
  }, [currencySearchQuery]);

  const filteredTimezones = useMemo(() => {
    const q = timezoneSearchQuery.trim().toLowerCase();
    if (!q) return ALL_UTC_TIMEZONES;
    return ALL_UTC_TIMEZONES.filter(
      (t) =>
        t.offset.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        t.cities.toLowerCase().includes(q)
    );
  }, [timezoneSearchQuery]);

  // Toast Helper
  const notify = (type: 'success' | 'error' | 'info', text: string) => {
    setToastMsg({ id: Date.now(), type, text });
    setTimeout(() => {
      setToastMsg((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

  // Broadcast updates across entire application
  const broadcastProfileUpdate = async (updatedData: Record<string, any>) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('profile-updated', { detail: updatedData }));
    }
    try {
      await supabase.auth.updateUser({ data: updatedData });
    } catch (e) {
      console.warn('Metadata update error:', e);
    }
    try {
      await refreshProfile();
    } catch (e) {
      console.warn('Profile refresh error:', e);
    }
  };

  // Load Settings on Mount
  useEffect(() => {
    loadSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadSettings() {
    try {
      setLoading(true);
      const res = await fetch('/api/user/settings');
      if (res.ok) {
        const data = await res.json();
        const p = data.profile || {};
        const u = data.user || {};

        setUserId(u.id || p.id || '');
        setUserEmail(u.email || p.email || '');
        setProfile(p);

        // Profile details
        setAvatarUrl(p.avatar_url || p.photo_url || null);
        setUsername(p.username || '');
        setFullName(p.full_name || '');
        setDob(p.dob || p.date_of_birth || '');
        setNameVisibility(p.name_visibility || 'FULL');

        // KYC status, 3-attempt limit, and 24-hour cooldown logic
        const rawStatus = (p.kyc_status || 'NOT_SUBMITTED').toLowerCase();
        const isApproved = rawStatus === 'approved' || rawStatus === 'verified' || Boolean(p.is_verified) || Boolean(p.id_verified);
        const isReviewStatus = !isApproved && (rawStatus === 'pending' || rawStatus === 'in_review' || rawStatus === 'submitted' || rawStatus === 'pending_review');
        const isDeclinedStatus = !isApproved && (rawStatus === 'declined' || rawStatus === 'rejected' || rawStatus === 'failed' || rawStatus === 'permanently_rejected');

        const attempts = Number(p.kyc_retry_count || p.kyc_attempts || 0);
        setKycRetryCount(attempts);

        const submittedTimestamp = p.kyc_last_attempt_at || p.kyc_submitted_at || p.updated_at;
        const hoursElapsed = submittedTimestamp ? (Date.now() - new Date(submittedTimestamp).getTime()) / (1000 * 60 * 60) : 0;

        if (isApproved) {
          setKycStatus('VERIFIED');
          setIsKycSubmitted(true);
          setKycIsPermanentlyRejected(false);
          setKycCooldownHours(0);
        } else if (attempts >= 3 || rawStatus === 'permanently_rejected') {
          setKycStatus('REJECTED');
          setIsKycSubmitted(false);
          setKycIsPermanentlyRejected(true);
          setKycCooldownHours(0);
        } else if (isReviewStatus) {
          if (hoursElapsed >= 24) {
            // 24 hours have passed without response: reset review and show form again
            setKycStatus('NOT_STARTED');
            setIsKycSubmitted(false);
            setKycIsPermanentlyRejected(false);
            setKycCooldownHours(0);
          } else {
            setKycStatus('PENDING');
            setIsKycSubmitted(true);
            setKycIsPermanentlyRejected(false);
            setKycCooldownHours(0);
          }
        } else if (isDeclinedStatus) {
          if (hoursElapsed < 24) {
            setKycStatus('REJECTED');
            setIsKycSubmitted(false);
            setKycIsPermanentlyRejected(false);
            setKycCooldownHours(Math.max(1, Math.ceil(24 - hoursElapsed)));
          } else {
            // 24 hours cooldown expired, allow retry
            setKycStatus('NOT_STARTED');
            setIsKycSubmitted(false);
            setKycIsPermanentlyRejected(false);
            setKycCooldownHours(0);
          }
        } else {
          setKycStatus(p.kyc_status || 'NOT_SUBMITTED');
          setIsKycSubmitted(false);
          setKycIsPermanentlyRejected(false);
          setKycCooldownHours(0);
        }

        if (p.country) setKycCountry(p.country);
        if (p.address_street) setKycStreet(p.address_street);
        if (p.address_city) setKycCity(p.address_city);
        if (p.address_postal_code) setKycPostalCode(p.address_postal_code);
        if (p.address && !p.address_street) {
          const parts = p.address.split(',');
          if (parts[0]) setKycStreet(parts[0].trim());
          if (parts[1]) setKycCity(parts[1].trim());
        }

        // Preferences
        setCurrency(p.preferred_currency || 'USD');
        setIs2faEnabled(Boolean(p.is_2fa_enabled || p.is_mfa_enabled || p.two_factor_enabled));
        if (p.security_question) setSecQuestion(p.security_question);

        // Read local storage preferences
        if (typeof window !== 'undefined' && u.id) {
          try {
            const stored = localStorage.getItem(`p2p_preferences_${u.id}`);
            if (stored) {
              const pref = JSON.parse(stored);
              // The app-wide provider reconciles browser storage with the signed-in account preference.
              // Do not re-apply a stale device value here.
              if (pref.timezone) setTimezone(pref.timezone);
              if (pref.autoReplyMessage) setAutoReplyMessage(pref.autoReplyMessage);
              if (pref.notifications) setNotifications((prev) => ({ ...prev, ...pref.notifications }));
            }
          } catch (e) {
            console.warn('Preferences load error:', e);
          }
        }
      } else {
        // Fetch owner profile via secure server endpoint
        const res = await fetch('/api/user/profile');
        if (res.ok) {
          const profileRes = await res.json();
          const p = profileRes.profile;
          if (p) {
            setProfile(p);
            setUserId(p.id);
            setUserEmail(p.email || '');
            setAvatarUrl(p.avatar_url || p.photo_url || null);
            setUsername(p.username || '');
            setFullName(p.full_name || p.name || '');
            setDob(p.dob || p.date_of_birth || '');
            setNameVisibility(p.name_visibility || 'FULL');
            setCurrency(p.preferred_currency || 'USD');
            const kStatus = p.kyc_status || 'NOT_SUBMITTED';
            setKycStatus(kStatus);
            if (kStatus === 'PENDING' || kStatus === 'VERIFIED') setIsKycSubmitted(true);
            setIs2faEnabled(Boolean(p.is_2fa_enabled));
            if (p.security_question) setSecQuestion(p.security_question);
          }
        }
      }

      fetchBlockedUsers();
    } catch (err) {
      console.error('Settings load failed:', err);
      notify('error', 'Could not load your settings data.');
    } finally {
      setLoading(false);
    }
  }

  async function fetchBlockedUsers() {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from('user_blocks')
        .select('id, blocked_user_id, created_at, reason')
        .eq('user_id', user.id);
      if (data) setBlockedUsers(data);
    } catch {
      // Optional table
    }
  }

  const saveLocalPreferences = (updates: Record<string, any>) => {
    if (typeof window === 'undefined' || !userId) return;
    try {
      const existing = JSON.parse(localStorage.getItem(`p2p_preferences_${userId}`) || '{}');
      const merged = { ...existing, ...updates };
      localStorage.setItem(`p2p_preferences_${userId}`, JSON.stringify(merged));
    } catch (e) {
      console.warn('Error saving local pref:', e);
    }
  };

  // =========================================================================
  // CATEGORY 1: PROFILE HANDLERS
  // =========================================================================

  // Upload Picture
  const handleAvatarUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      notify('error', 'Please select a valid image file (JPG, PNG, WEBP).');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      notify('error', 'File size exceeds 5MB limit.');
      return;
    }

    setUploadingAvatar(true);
    try {
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch('/api/user/profile/avatar', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to upload photo');

      const newUrl = data.avatarUrl || data.avatar_url;
      setAvatarUrl(newUrl);
      setProfile((prev: any) => ({ ...prev, avatar_url: newUrl, photo_url: newUrl }));
      await broadcastProfileUpdate({ avatar_url: newUrl, photo_url: newUrl });

      notify('success', 'Profile picture updated successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Error updating profile picture.');
    } finally {
      setUploadingAvatar(false);
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };

  // Delete Picture (Reverts to standard monochrome avatar)
  const handleDeleteAvatar = async () => {
    setSavingField('avatar_delete');
    try {
      const res = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field: 'avatar', data: { avatarUrl: null } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete photo');

      setAvatarUrl(null);
      setProfile((prev: any) => ({ ...prev, avatar_url: null, photo_url: null }));
      await broadcastProfileUpdate({ avatar_url: null, photo_url: null });

      notify('success', 'Profile picture deleted. Reverted to default avatar.');
    } catch (err: any) {
      notify('error', err.message || 'Error deleting profile picture.');
    } finally {
      setSavingField(null);
    }
  };

  // Real-time Username Checker
  const handleUsernameChange = (val: string) => {
    const clean = val.toLowerCase().trim();
    setUsername(clean);
    setUsernameAvailable(null);
    setUsernameReason('');

    if (usernameTimer) clearTimeout(usernameTimer);

    if (!clean || clean === profile?.username) {
      setIsCheckingUsername(false);
      return;
    }

    if (!/^[a-z0-9._]{3,25}$/.test(clean)) {
      setIsCheckingUsername(false);
      setUsernameAvailable(false);
      setUsernameReason('Must be 3-25 characters (lowercase letters, numbers, dots, underscores).');
      return;
    }

    setIsCheckingUsername(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/user/check-username', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: clean }),
        });
        const result = await res.json();
        setUsernameAvailable(result.available);
        if (!result.available) {
          setUsernameReason(result.reason || 'This username is already taken.');
        }
      } catch {
        setUsernameAvailable(false);
        setUsernameReason('Unable to verify username availability.');
      } finally {
        setIsCheckingUsername(false);
      }
    }, 400);

    setUsernameTimer(timer);
  };

  // Save Username
  const handleSaveUsername = async () => {
    if (username === profile?.username) {
      notify('info', 'This is already your current username.');
      return;
    }
    if (usernameAvailable === false) {
      notify('error', usernameReason || 'Please choose a valid and available username.');
      return;
    }

    setSavingField('username');
    try {
      const res = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field: 'username', data: { username } }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update username');

      const updatedUname = data.updatedValue || username;
      setProfile((prev: any) => ({
        ...prev,
        username: updatedUname,
        display_name: updatedUname,
        username_changed: true,
        username_changed_count: 1,
        username_changes_remaining: 0,
      }));
      setUsernameAvailable(null);
      await broadcastProfileUpdate({ username: updatedUname, display_name: updatedUname });

      notify('success', 'Username updated and saved successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to save username.');
    } finally {
      setSavingField(null);
    }
  };

  // Save Personal Information
  const handleSavePersonalInfo = async () => {
    // Rule 2: 18+ Date of Birth Validation
    if (!isKycLocked && dob) {
      const birthDate = new Date(dob);
      if (!isNaN(birthDate.getTime())) {
        const today = new Date();
        let age = today.getFullYear() - birthDate.getFullYear();
        const m = today.getMonth() - birthDate.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
          age--;
        }
        if (age < 18) {
          setCalculatedAge(age);
          setIsMinorModalOpen(true);
          return;
        }
      }
    }

    setSavingField('personal_info');
    try {
      const res = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: 'personal_info',
          data: {
            fullName: isKycLocked ? undefined : fullName,
            dob: isKycLocked ? undefined : dob,
            nameVisibility,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.code === 'UNDERAGE_FORBIDDEN' || (data.error && data.error.includes('18'))) {
          setIsMinorModalOpen(true);
          return;
        }
        throw new Error(data.error || 'Failed to update personal details');
      }

      const updatedDisplayName = fullName || profile?.username;
      setProfile((prev: any) => ({
        ...prev,
        full_name: isKycLocked ? prev.full_name : fullName,
        dob: isKycLocked ? prev.dob : dob,
        date_of_birth: isKycLocked ? prev.date_of_birth : dob,
        name_visibility: nameVisibility,
        display_name: updatedDisplayName,
      }));
      await broadcastProfileUpdate({ full_name: fullName, display_name: updatedDisplayName });

      notify('success', data.message || 'Personal information saved successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to save personal info.');
    } finally {
      setSavingField(null);
    }
  };

  const handleDeleteAccountMinor = async () => {
    setIsDeletingAccount(true);
    try {
      const res = await fetch('/api/user/delete-account', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      if (!res.ok) {
        const d = await res.json();
        throw new Error(d.error || 'Failed to delete account');
      }
      notify('success', 'Account deleted due to age restriction.');
      await supabase.auth.signOut();
      window.location.href = '/login';
    } catch (err: any) {
      notify('error', err.message || 'Error deleting account');
    } finally {
      setIsDeletingAccount(false);
    }
  };

  // =========================================================================
  // CATEGORY 2: PREFERENCES HANDLERS
  // =========================================================================

  const handleSavePreferences = async () => {
    setSavingField('preferences');
    try {
      // 1. Currency
      const currencyResponse = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: 'currency',
          data: { currency },
        }),
      });
      if (!currencyResponse.ok) {
        const errorData = await currencyResponse.json().catch(() => ({}));
        throw new Error(errorData.error || 'Could not save your currency preference.');
      }

      // 2. Preferences (Language, Timezone, Auto-Reply Message, Notifications)
      const preferencesResponse = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: 'preferences',
          data: {
            language,
            timezone,
            autoReplyMessage,
            notifications,
          },
        }),
      });
      if (!preferencesResponse.ok) {
        const errorData = await preferencesResponse.json().catch(() => ({}));
        throw new Error(errorData.error || 'Could not save your language and other preferences.');
      }

      // 3. Apply language and timezone preferences after server validation.
      setAppLanguage(language);
      setUserTimezonePreference(timezone);

      // 4. Save local preferences and trigger events
      saveLocalPreferences({
        language,
        timezone,
        autoReplyMessage,
        notifications,
      });

      if (typeof window !== 'undefined') {
        localStorage.setItem('tradeflow-lang', language);
        localStorage.setItem('paxones-language', language);
        window.dispatchEvent(new CustomEvent('language-changed', { detail: language }));
        window.dispatchEvent(new CustomEvent('timezone-changed', { detail: timezone }));
      }

      setProfile((prev: any) => ({
        ...prev,
        preferred_currency: currency,
        preferred_language: language,
        timezone,
        auto_reply_message: autoReplyMessage,
        notifications_preferences: notifications,
      }));
      notify('success', 'Preferences saved successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to save preferences.');
    } finally {
      setSavingField(null);
    }
  };

  // =========================================================================
  // CATEGORY 3: SECURITY HANDLERS (SUB-SUB CATEGORIES)
  // =========================================================================

  const handleUpdatePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      notify('error', 'Please enter your current password.');
      return;
    }
    if (!newPassword || newPassword.length < 8 || newPassword.length > 128) {
      notify('error', 'New password must contain between 8 and 128 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      notify('error', 'New password and confirm password do not match.');
      return;
    }

    if (is2faEnabled) {
      if (!/^\d{6}$/.test(password2faOtp)) {
        notify('error', 'A 6-digit 2FA code is required to change password.');
        return;
      }
      const verifyRes = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: password2faOtp }),
      });
      const verifyData = await verifyRes.json();
      if (!verifyRes.ok || !verifyData.success) {
        notify('error', verifyData.error || 'Invalid 2FA authentication code.');
        return;
      }
    }

    setSavingField('password');
    try {
      await assertPasswordNotCompromised(newPassword);

      // Re-authenticate with the current password instead of treating a
      // non-empty text field as proof of account ownership.
      const { error: reauthError } = await supabase.auth.signInWithPassword({
        email: userEmail,
        password: currentPassword,
      });
      if (reauthError) throw new Error('Current password verification failed. Please check it and try again.');

      // Establish the withdrawal security hold before changing the password.
      const holdResponse = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field: 'password_change_hold', data: {} }),
      });
      const holdData = await holdResponse.json().catch(() => ({}));
      if (!holdResponse.ok || holdData.success !== true) {
        throw new Error(holdData.error || 'Could not establish the required account security hold.');
      }

      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) throw error;

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPassword2faOtp('');
      setActiveSecSub('none');
      notify('success', 'Account password updated successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to update password.');
    } finally {
      setSavingField(null);
    }
  };

  // ----------------------------------------------------
  // Dynamic TOTP Supabase MFA Setup & Verification
  // ----------------------------------------------------
  const setupMfaFactor = async (forceRefresh = false) => {
    if (!forceRefresh && (manualSecret || qrCodeSvg) && manualSecret) {
      return;
    }
    setMfaLoading(true);
    setMfaError('');
    try {
      const res = await fetch('/api/auth/2fa/generate', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.secret) {
        throw new Error(data.error || 'Failed to generate 2FA key');
      }

      setManualSecret(data.secret);
      setTwoFactorSecret(data.secret);
      const uri = data.otpauth_url || `otpauth://totp/Wayones:${encodeURIComponent(username || userEmail || 'User')}?secret=${data.secret}&issuer=Wayones`;
      setTotpUri(uri);
    } catch (err: any) {
      console.error('MFA generate error:', err);
      setMfaError(err.message || 'Failed to generate 2FA key. Please try again.');
    } finally {
      setMfaLoading(false);
    }
  };

  // Fetch dynamic TOTP data on load when MFA is not active or when 2FA subcategory opens
  useEffect(() => {
    if (activeSecSub === '2fa' && !is2faEnabled) {
      setupMfaFactor();
    }
  }, [activeSecSub, is2faEnabled]);

  // Confirm the pending encrypted enrollment through the atomic 2FA endpoint.
  // The server validates the pending secret, commits its hash-only recovery codes,
  // and turns on the profile flags in one transaction.
  const handleVerifyAndEnable2fa = async (e: FormEvent) => {
    e.preventDefault();
    setMfaError('');
    const cleanOtp = twoFaOtpCode.replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      notify('error', 'Please enter the 6-digit verification code from your authenticator app.');
      return;
    }

    setVerifying2fa(true);
    try {
      const verifyRes = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: cleanOtp }),
      });
      const verifyData = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok || verifyData.success !== true || verifyData.is_2fa_enabled !== true) {
        throw new Error(verifyData.error || '2FA enrollment could not be confirmed. Please try again.');
      }

      const recoveryCodes = Array.isArray(verifyData.recoveryCodes)
        ? verifyData.recoveryCodes.filter((value: unknown): value is string => typeof value === 'string' && value.length > 0)
        : [];
      setTwoFaRecoveryCodes(recoveryCodes);
      setIs2faEnabled(true);
      setTwoFaOtpCode('');
      setManualSecret('');
      setTwoFactorSecret('');
      setTotpUri('');
      setTwoFaStep('setup');
      setProfile((prev: any) => ({ ...prev, is_2fa_enabled: true, is_mfa_enabled: true, two_factor_enabled: true }));
      await broadcastProfileUpdate({ is_2fa_enabled: true });
      notify('success', 'Authenticator successfully linked and 2FA enabled!');
    } catch (err: any) {
      setMfaError(err.message || 'Failed to activate 2FA.');
      notify('error', err.message || 'Failed to activate 2FA.');
    } finally {
      setVerifying2fa(false);
    }
  };

  // Disable through the atomic RPC-backed endpoint. Do not unenroll a factor
  // or change local UI state before the server confirms the database commit.
  const handleDisable2fa = async (codeToUse?: string) => {
    const otp = (codeToUse || disable2faOtp).replace(/\s+/g, '').trim();
    if (!/^\d{6}$/.test(otp)) {
      setIsDisable2faModalOpen(true);
      return;
    }

    setSavingField('2fa');
    try {
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: otp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.success !== true) {
        throw new Error(data.error || 'Failed to disable 2FA.');
      }

      setIs2faEnabled(false);
      setTwoFaRecoveryCodes([]);
      setFactorId('');
      setQrCodeSvg('');
      setManualSecret('');
      setTwoFactorSecret('');
      setTotpUri('');
      setTwoFaOtpCode('');
      setDisable2faOtp('');
      setIsDisable2faModalOpen(false);
      setTwoFaStep('setup');
      setProfile((prev: any) => ({ ...prev, is_2fa_enabled: false, is_mfa_enabled: false, two_factor_enabled: false }));
      await broadcastProfileUpdate({ is_2fa_enabled: false });
      notify('success', 'Two-Factor Authentication disabled.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to disable 2FA.');
    } finally {
      setSavingField(null);
    }
  };

  const handleSaveSecurityQuestion = async () => {
    if (!secAnswer.trim()) {
      notify('error', 'Please enter an answer to your security question.');
      return;
    }

    if (is2faEnabled) {
      if (!/^\d{6}$/.test(secQuestionOtp)) {
        notify('error', 'A 6-digit 2FA code is required to modify security questions.');
        return;
      }
      const verifyRes = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: secQuestionOtp }),
      });
      const verifyData = await verifyRes.json();
      if (!verifyRes.ok || !verifyData.success) {
        notify('error', verifyData.error || 'Invalid 2FA authentication code.');
        return;
      }
    }

    setSavingField('security_question');
    try {
      const res = await fetch('/api/user/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          field: 'security_question',
          data: { question: secQuestion, answer: secAnswer, code: secQuestionOtp },
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save security question');

      setProfile((prev: any) => ({ ...prev, security_question: secQuestion }));
      setSecAnswer('');
      setSecQuestionOtp('');
      setActiveSecSub('none');
      notify('success', 'Security recovery question saved successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to save security question.');
    } finally {
      setSavingField(null);
    }
  };

  const handleUnblockUser = async (blockId: string) => {
    setUnblockingId(blockId);
    try {
      const { error } = await supabase.from('user_blocks').delete().eq('id', blockId);
      if (error) throw error;
      setBlockedUsers((prev) => prev.filter((b) => b.id !== blockId));
      notify('success', 'User unblocked successfully.');
    } catch (err: any) {
      notify('error', err.message || 'Failed to unblock user.');
    } finally {
      setUnblockingId(null);
    }
  };

  // =========================================================================
  // CATEGORY 4: IDENTITY VERIFICATION HANDLERS
  // =========================================================================

  const handleFrontDocSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      notify('error', 'File exceeds 10MB limit.');
      return;
    }
    setFrontDocFile(file);
    setFrontDocName(file.name);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setFrontDocPreview(reader.result as string);
      reader.readAsDataURL(file);
    }
  };

  const handleBackDocSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      notify('error', 'File exceeds 10MB limit.');
      return;
    }
    setBackDocFile(file);
    setBackDocName(file.name);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = () => setBackDocPreview(reader.result as string);
      reader.readAsDataURL(file);
    }
  };

  const handleSubmitKycPermanent = async (e: FormEvent) => {
    e.preventDefault();

    if (!kycCountry) {
      notify('error', 'Please select your regional country.');
      return;
    }
    if (!kycStreet.trim() || !kycCity.trim()) {
      notify('error', 'Please enter your street address and city.');
      return;
    }

    setSubmittingKyc(true);
    try {
      if (!kycRegulatoryDeclarationRecorded) {
        if (!kycNonUsResident || !kycNotPoliticallyExposed) {
          throw new Error('Please confirm both regulatory declarations before continuing.');
        }
        const declarationResponse = await fetch('/api/kyc/regulatory-declaration', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            nonUsResident: true,
            notPoliticallyExposedPerson: true,
          }),
        });
        const declarationResult = await declarationResponse.json().catch(() => null);
        if (!declarationResponse.ok || declarationResult?.success !== true) {
          throw new Error(typeof declarationResult?.error === 'string'
            ? declarationResult.error
            : 'Unable to save regulatory declarations. Please retry.');
        }
        setKycRegulatoryDeclarationRecorded(true);
      }

      const fullAddress = `${kycStreet.trim()}, ${kycCity.trim()} ${kycPostalCode.trim()}`.trim();
      const targetUserId = userId || profile?.id;
      const res = await fetch('/api/kyc/initiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId: targetUserId,
          country: kycCountry,
          address: fullAddress,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        if (res.status === 503 && data.error === 'Verification service is not configured') {
          throw new Error('Identity verification is temporarily unavailable. Your KYC has not been submitted. Please contact support and try again later.');
        }
        throw new Error(data.message || data.error || 'Failed to initiate verification session');
      }

      setIsKycSubmitted(true);
      setKycStatus('PENDING');
      setProfile((prev: any) => ({
        ...prev,
        kyc_status: 'pending',
        country: kycCountry,
        address: fullAddress,
      }));

      notify('success', 'Address saved. Launching biometric identity verification...');

      if (data.url) {
        window.location.href = data.url;
      }
    } catch (err: any) {
      notify('error', err.message || 'Error initiating verification.');
    } finally {
      setSubmittingKyc(false);
    }
  };

  // =========================================================================
  // RENDER DEFAULT AVATAR (EXACT MONOCHROME SILHOUETTE)
  // =========================================================================
  const renderUserAvatar = (sizeClass = 'w-16 h-16 sm:w-20 sm:h-20') => {
    if (avatarUrl) {
      return (
        <img
          src={avatarUrl}
          alt="Avatar"
          className={`${sizeClass} rounded-full object-cover border-2 border-primary/40 shadow-xs shrink-0`}
        />
      );
    }

    // Default Avatar (Standard silhouette matching user uploaded image)
    return (
      <div className={`${sizeClass} rounded-full overflow-hidden border-2 border-primary/40 shadow-xs shrink-0 select-none bg-[#18181b]`}>
        <img
          src="/default-avatar.svg"
          alt="Default Avatar"
          className="w-full h-full object-cover"
        />
      </div>
    );
  };

  // Selected Country Data
  const selectedCountryObj = useMemo(() => {
    return ALL_COUNTRIES.find((c) => c.code === kycCountry) || {
      code: kycCountry,
      name: kycCountry,
      flag: '🌐',
    };
  }, [kycCountry]);

  // Selected Currency Data
  const selectedCurrencyObj = useMemo(() => {
    return ALL_CURRENCIES.find((c) => c.code === currency) || {
      code: currency,
      name: currency,
      symbol: currency,
      flag: '💰',
    };
  }, [currency]);

  // Selected Timezone Data
  const selectedTimezoneObj = useMemo(() => {
    return (
      ALL_UTC_TIMEZONES.find((t) => t.offset === timezone || t.name === timezone) ||
      ALL_UTC_TIMEZONES[14] // UTC±00:00 default
    );
  }, [timezone]);

  // =========================================================================
  // MAIN VIEW: LOADING SKELETON
  // =========================================================================
  if (loading) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
        <Loader2 className="w-8 h-8 text-primary animate-spin mb-4" />
        <p className="text-sm font-medium text-muted-foreground">
          {t('settingsUi.loading')}
        </p>
      </div>
    );
  }

  const activeTierLabel = isKycSubmitted || kycStatus === 'VERIFIED'
    ? 'Tier 2 (No Limit)'
    : 'Tier 1 (1,000 USD Limit)';

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-background text-foreground transition-colors py-4 sm:py-8 px-3 sm:px-6 lg:px-8">
      <div className="max-w-4xl w-full min-w-0 mx-auto space-y-5 sm:space-y-6">

        {/* TOAST ALERT NOTIFICATION */}
        {toastMsg && (
          <div
            className={`fixed top-4 right-4 z-50 flex items-center gap-3 px-4 py-3 rounded-xl shadow-lg border text-xs sm:text-sm font-medium transition-all max-w-[90vw] ${
              toastMsg.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/90 border-emerald-300 dark:border-emerald-800 text-emerald-900 dark:text-emerald-100'
                : toastMsg.type === 'error'
                ? 'bg-rose-50 dark:bg-rose-950/90 border-rose-300 dark:border-rose-800 text-rose-900 dark:text-rose-100'
                : 'bg-primary text-primary-foreground border-primary/20'
            }`}
          >
            {toastMsg.type === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />}
            {toastMsg.type === 'error' && <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />}
            <span className="flex-1 break-words">{toastMsg.text}</span>
            <button
              onClick={() => setToastMsg(null)}
              className="opacity-70 hover:opacity-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* =================================================================== */}
        {/* TOP OF SETTINGS PAGE: PERFECT MOBILE & DESKTOP RESPONSIVE HEADER    */}
        {/* NAME, USERNAME, EMAIL ADDRESS, TIER, AVATAR / DP, VERIFIED BADGE    */}
        {/* =================================================================== */}
        <div className="bg-card border border-border rounded-2xl p-4 sm:p-6 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start sm:items-center gap-3.5 sm:gap-5 min-w-0 flex-1">
              {/* Avatar / DP (default or custom) */}
              <div className="relative group shrink-0">
                {renderUserAvatar('w-16 h-16 sm:w-20 sm:h-20')}
              </div>

              {/* User details */}
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base sm:text-xl font-bold tracking-tight text-foreground truncate max-w-full">
                    {fullName || profile?.full_name || profile?.username || 'User Profile'}
                  </h1>

                  {/* Tier Badge */}
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] sm:text-xs font-semibold bg-primary/10 text-primary border border-primary/25 shrink-0">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {activeTierLabel}
                  </span>
                </div>

                {/* Username */}
                <p className="text-xs sm:text-sm font-semibold text-primary truncate">
                  @{profile?.username || username || 'username'}
                </p>

                {/* Email Address & Verified Badge - wrapped for mobile so it NEVER clips or hides */}
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground pt-0.5">
                  <div className="flex items-center gap-1.5 min-w-0 max-w-full">
                    <Mail className="w-3.5 h-3.5 text-primary shrink-0" />
                    <span className="font-medium text-foreground/90 break-all text-[11px] sm:text-xs">
                      {userEmail || 'No email registered'}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/25 shrink-0">
                    <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                    {t('settingsUi.verified')}
                  </span>
                </div>
              </div>
            </div>

            {/* Back Button for Mobile & Desktop when inside sub-category */}
            {activeCategory !== 'all' && (
              <button
                type="button"
                id="top-back-btn"
                onClick={() => setActiveCategory('all')}
                className="self-start sm:self-center flex items-center justify-center gap-2 text-xs font-bold text-primary bg-primary/10 hover:bg-primary/20 px-3.5 py-2 rounded-xl transition-colors border border-primary/20 w-full sm:w-auto shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>{t('settings.allCategories')}</span>
              </button>
            )}
          </div>
        </div>

        {/* =================================================================== */}
        {/* 1. INITIAL /settings VIEW: NOT LIKE BOX, ONLY SIMPLE LIST           */}
        {/* =================================================================== */}
        {activeCategory === 'all' && (
          <div className="space-y-3 sm:space-y-4 animate-fadeIn">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {t('settings.categoriesHeading')}
              </h2>
              <span className="text-xs text-muted-foreground">
                {t('settings.selectCategoryHint')}
              </span>
            </div>

            {/* Simple List (Not like box, unified list with dividers) */}
            <div className="bg-card border border-border rounded-2xl divide-y divide-border overflow-hidden shadow-xs">
              {CATEGORIES_LIST.map((item) => {
                const ItemIcon = item.icon;
                return (
                  <button
                    key={item.key}
                    id={`settings-list-item-${item.key}`}
                    type="button"
                    onClick={() => setActiveCategory(item.key)}
                    className="w-full min-w-0 flex items-center justify-between p-4 sm:p-5 hover:bg-muted/40 transition-colors text-left group cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5 sm:gap-4 min-w-0 flex-1">
                      {/* Round theme-colored purple-blue icon */}
                      <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground flex items-center justify-center transition-all duration-200 shrink-0">
                        <ItemIcon className="w-5 h-5" />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm sm:text-base font-bold text-foreground group-hover:text-primary transition-colors">
                            {getCategoryText(item.key, 'title')}
                          </span>
                          {item.badgeText && (
                            <span className="hidden sm:inline-flex text-[11px] font-semibold px-2 py-0.5 rounded-md bg-secondary text-secondary-foreground border border-border">
                              {getCategoryText(item.key, 'Badge')}
                            </span>
                          )}
                        </div>
                        <p className="text-xs sm:text-sm text-muted-foreground truncate mt-0.5">
                          {getCategoryText(item.key, 'Description')}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 pl-3 shrink-0">
                      <ChevronRight className="w-5 h-5 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* 2. OPENED CATEGORY VIEW: TABS & SUB-CATEGORY SETTINGS FORMS         */}
        {/* =================================================================== */}
        {activeCategory !== 'all' && (
          <div className="space-y-5 sm:space-y-6 animate-fadeIn">
            {/* Navigation Tabs Pill Bar */}
            <div className="bg-card border border-border rounded-2xl p-2.5 sm:p-3 shadow-xs flex items-center justify-between gap-2 min-w-0 max-w-full overflow-x-auto scrollbar-none">
              <button
                id="back-to-list-pill"
                type="button"
                onClick={() => setActiveCategory('all')}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold text-muted-foreground hover:text-foreground bg-secondary hover:bg-secondary/80 transition-colors whitespace-nowrap cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t('settings.allCategories')}</span>
              </button>

              <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto scrollbar-none">
                {CATEGORIES_LIST.map((item) => {
                  const isSelected = activeCategory === item.key;
                  const TabIcon = item.icon;
                  return (
                    <button
                      key={item.key}
                      id={`tab-pill-${item.key}`}
                      type="button"
                      onClick={() => setActiveCategory(item.key)}
                      className={`flex items-center gap-1.5 px-3 sm:px-3.5 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-primary text-primary-foreground shadow-xs font-bold'
                          : 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                      }`}
                    >
                      <TabIcon className="w-3.5 h-3.5" />
                      <span>{getCategoryText(item.key, 'title')}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* =============================================================== */}
            {/* 1. PROFILE (ALL IN ONE UNIFIED PAGE)                             */}
            {/* =============================================================== */}
            {activeCategory === 'profile' && (
              <div className="space-y-5 sm:space-y-6">
                {/* Profile Picture: Upload, Delete & Default Monochrome Avatar */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pb-3 border-b border-border min-w-0">
                    <div>
                      <h2 className="text-base font-bold text-foreground">{t('settingsUi.profilePicture')}</h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {t('settingsUi.profilePictureDescription')}
                      </p>
                    </div>
                    <span className="inline-flex w-fit max-w-full items-center text-xs font-semibold px-2.5 py-1 rounded-full bg-primary/10 text-primary border border-primary/20 shrink-0 whitespace-nowrap">
                      {avatarUrl ? t('settingsUi.customPictureActive') : t('settingsUi.defaultAvatar')}
                    </span>
                  </div>

                  <div className="flex flex-col sm:flex-row items-center sm:items-start gap-5 pt-1">
                    {/* Visual DP preview */}
                    <div className="relative group shrink-0">
                      {renderUserAvatar('w-20 h-20 sm:w-24 sm:h-24')}
                      {uploadingAvatar && (
                        <div className="absolute inset-0 bg-black/60 rounded-full flex items-center justify-center">
                          <Loader2 className="w-6 h-6 text-white animate-spin" />
                        </div>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="space-y-3 flex-1 text-center sm:text-left">
                      <div>
                        <p className="text-sm font-semibold text-foreground">
                          {profile?.username ? `@${profile.username}` : userEmail}
                        </p>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {t('settingsUi.supportedFormats')}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5">
                        <input
                          type="file"
                          ref={avatarInputRef}
                          onChange={handleAvatarUpload}
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          id="avatar-file-input"
                        />
                        <button
                          type="button"
                          id="upload-avatar-btn"
                          disabled={uploadingAvatar}
                          onClick={() => avatarInputRef.current?.click()}
                          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                        >
                          {uploadingAvatar ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          <span>{t('settingsUi.uploadPicture')}</span>
                        </button>

                        {avatarUrl && (
                          <button
                            type="button"
                            id="delete-avatar-btn"
                            disabled={savingField === 'avatar_delete'}
                            onClick={handleDeleteAvatar}
                            className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {savingField === 'avatar_delete' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                            <span>{t('settingsUi.deletePicture')}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Change Username & Save Username Button */}
                {(() => {
                  const isUsernameLocked = Boolean(
                    profile?.username_changed === true ||
                    (typeof profile?.username_changed_count === 'number' && profile.username_changed_count >= 1) ||
                    (typeof profile?.username_changes_remaining === 'number' && profile.username_changes_remaining <= 0)
                  );
                  const changeAvailable = !isUsernameLocked;

                  return (
                    <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pb-3 border-b border-border min-w-0">
                        <div>
                          <h2 className="text-base font-bold text-foreground">{t('settingsUi.changeUsername')}</h2>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {isUsernameLocked
                              ? t('settingsUi.usernameLockedDescription')
                              : t('settingsUi.usernameChangeDescription')}
                          </p>
                        </div>
                        {isUsernameLocked ? (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-muted-foreground bg-secondary px-2.5 py-1 rounded-full border border-border">
                            <Lock className="w-3.5 h-3.5" /> {<LocalizedText value={"Locked (1/1 Used)"} />}</span>
                        ) : usernameAvailable === true ? (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400">
                            <Check className="w-3.5 h-3.5" /> {<LocalizedText value={"Available"} />}</span>
                        ) : usernameAvailable === false ? (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-rose-600 dark:text-rose-400">
                            <X className="w-3.5 h-3.5" /> {<LocalizedText value={"Taken / Invalid"} />}</span>
                        ) : changeAvailable ? (
                          <span className="inline-flex w-fit max-w-full whitespace-nowrap text-[11px] font-semibold text-primary bg-primary/10 px-2.5 py-1 rounded-full border border-primary/20">
                            {t('settingsUi.oneChangeAvailable')}
                          </span>
                        ) : null}
                      </div>

                      <div className="space-y-3">
                        <label className="block text-xs font-semibold text-foreground">
                          {t('settingsUi.usernameHandle')}
                        </label>
                        <div className="relative max-w-md">
                          <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-primary font-bold text-sm">
                            @
                          </span>
                          <input
                            type="text"
                            id="input-username"
                            disabled={isUsernameLocked}
                            value={username}
                            onChange={(e) => handleUsernameChange(e.target.value)}
                            placeholder={t('settingsUi.usernamePlaceholder')}
                            className="w-full pl-8 pr-10 py-2.5 rounded-xl border border-input bg-background text-sm font-medium focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                          />
                          {isCheckingUsername && (
                            <div className="absolute right-3 top-1/2 -translate-y-1/2">
                              <Loader2 className="w-4 h-4 text-primary animate-spin" />
                            </div>
                          )}
                        </div>

                        {usernameReason && (
                          <p className="text-xs text-rose-500">{usernameReason}</p>
                        )}
                        <p className="text-xs text-muted-foreground">
                          {isUsernameLocked
                            ? 'Your trading handle cannot be modified again in compliance with platform identity rules.'
                            : 'Requirements: 3-25 characters using lowercase letters, numbers, dots, and underscores. You can only change it once.'}
                        </p>

                        {!isUsernameLocked && (
                          <div className="pt-2">
                            <button
                              type="button"
                              id="save-username-btn"
                              disabled={
                                savingField === 'username' ||
                                username === profile?.username ||
                                usernameAvailable === false ||
                                isCheckingUsername
                              }
                              onClick={handleSaveUsername}
                              className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                            >
                              {savingField === 'username' ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Check className="w-3.5 h-3.5" />
                              )}
                              <span>{t('settingsUi.saveUsername')}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {/* Personal Information: Full Name, Date of Birth, Email, Name Visibility & Save Button */}
                {/* Note: Full Name & DOB are disabled when KYC verified according to KYC document */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="pb-3 border-b border-border flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-bold text-foreground">{t('settingsUi.personalInformation')}</h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {t('settingsUi.personalInformationDescription')}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                    {/* Full Name */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-semibold text-foreground">
                          {t('settings.fullName')}
                        </label>
                      </div>
                      <input
                        type="text"
                        id="input-fullname"
                        value={fullName}
                        disabled={isKycLocked}
                        onChange={(e) => setFullName(e.target.value)}
                        placeholder={t('settings.fullName')}
                        className={`w-full px-3.5 py-2.5 rounded-xl border text-sm transition-all ${
                          isKycLocked
                            ? 'bg-muted/50 border-border text-muted-foreground cursor-not-allowed'
                            : 'bg-background border-input focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none'
                        }`}
                      />
                      {isKycLocked && (
                        <p className="text-[10px] text-muted-foreground">
                          {t('settingsUi.legalNameLocked')}
                        </p>
                      )}
                    </div>

                    {/* Date of Birth */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="block text-xs font-semibold text-foreground">
                          {t('settings.dob')}
                        </label>
                      </div>
                      <input
                        type="date"
                        id="input-dob"
                        value={dob}
                        disabled={isKycLocked}
                        onChange={(e) => setDob(e.target.value)}
                        className={`w-full px-3.5 py-2.5 rounded-xl border text-sm transition-all ${
                          isKycLocked
                            ? 'bg-muted/50 border-border text-muted-foreground cursor-not-allowed'
                            : 'bg-background border-input focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none'
                        }`}
                      />
                    </div>

                    {/* My Email (Read-only verified box with full mobile responsive wrap) */}
                    <div className="sm:col-span-2 space-y-1.5">
                      <label className="block text-xs font-semibold text-foreground">
                        {t('settings.email')}
                      </label>
                      <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-border bg-secondary/50">
                        <div className="flex items-center gap-2.5 min-w-0 max-w-full">
                          <Mail className="w-4 h-4 text-primary shrink-0" />
                          <span className="text-xs sm:text-sm font-medium text-foreground break-all">
                            {userEmail || t('settingsUi.noEmailRegistered')}
                          </span>
                        </div>
                        <span className="flex items-center gap-1 text-[10px] font-bold text-emerald-600 dark:text-emerald-400 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 shrink-0">
                          <CheckCircle2 className="w-3 h-3" /> {<LocalizedText value={"Verified"} />}</span>
                      </div>
                    </div>

                    {/* Name Visibility: Show full name, Partial Name, or hide name */}
                    <div className="sm:col-span-2 space-y-3 pt-2">
                      <div>
                        <label className="block text-xs font-semibold text-foreground">
                          {t('settingsUi.tradeNameDisplayPreference')}
                        </label>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {t('settingsUi.tradeNameDisplayDescription')}
                        </p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        <button
                          type="button"
                          id="vis-full-btn"
                          onClick={() => setNameVisibility('FULL')}
                          className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                            nameVisibility === 'FULL'
                              ? 'border-primary bg-primary/10 text-primary font-bold shadow-xs ring-1 ring-primary/30'
                              : 'border-border bg-card hover:bg-muted/50 text-foreground'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-bold">{t('settings.fullName')}</span>
                            {nameVisibility === 'FULL' && <Check className="w-3.5 h-3.5 text-primary" />}
                          </div>
                          <p className="text-[11px] text-muted-foreground font-normal">
                            {t('settingsUi.displayFullName')}
                          </p>
                        </button>

                        <button
                          type="button"
                          id="vis-partial-btn"
                          onClick={() => setNameVisibility('PARTIAL')}
                          className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                            nameVisibility === 'PARTIAL'
                              ? 'border-primary bg-primary/10 text-primary font-bold shadow-xs ring-1 ring-primary/30'
                              : 'border-border bg-card hover:bg-muted/50 text-foreground'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-bold">{t('settingsUi.partialName')}</span>
                            {nameVisibility === 'PARTIAL' && <Check className="w-3.5 h-3.5 text-primary" />}
                          </div>
                          <p className="text-[11px] text-muted-foreground font-normal">
                            {t('settingsUi.partialNameDescription')}
                          </p>
                        </button>

                        <button
                          type="button"
                          id="vis-hide-btn"
                          onClick={() => setNameVisibility('HIDE')}
                          className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                            nameVisibility === 'HIDE'
                              ? 'border-primary bg-primary/10 text-primary font-bold shadow-xs ring-1 ring-primary/30'
                              : 'border-border bg-card hover:bg-muted/50 text-foreground'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="text-xs font-bold">{t('settingsUi.hideName')}</span>
                            {nameVisibility === 'HIDE' && <Check className="w-3.5 h-3.5 text-primary" />}
                          </div>
                          <p className="text-[11px] text-muted-foreground font-normal">
                            {t('settingsUi.hideNameDescription')} @{profile?.username || username || 'username'}.
                          </p>
                        </button>
                      </div>

                      {/* Live Preview Box of what will be shown */}
                      <div className="p-3.5 rounded-xl border border-border bg-secondary/40 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-foreground flex items-center gap-1.5">
                            <Info className="w-3.5 h-3.5 text-primary shrink-0" />
                            {t('settingsUi.livePreview')}
                          </span>
                          <span className="font-mono text-xs font-bold text-primary px-2.5 py-0.5 rounded-full bg-primary/10 border border-primary/20">
                            {nameVisibility === 'FULL' && (fullName?.trim() || profile?.full_name || 'Legal Name')}
                            {nameVisibility === 'PARTIAL' && (
                              formatTradeDisplayName(fullName?.trim() || profile?.full_name || 'Legal Name', 'PARTIAL').formattedName
                            )}
                            {nameVisibility === 'HIDE' && `@${profile?.username || username || 'username'} (Name is Hidden)`}
                          </span>
                        </div>

                        <div className="text-[11px] text-muted-foreground">
                          {nameVisibility === 'FULL' && (
                            <p>
                              {t('settingsUi.currentlyShowing')} <strong>{t('settings.fullName')}</strong> ({fullName?.trim() || profile?.full_name || 'Legal Name'})
                            </p>
                          )}
                          {nameVisibility === 'PARTIAL' && (
                            <p>
                              {t('settingsUi.currentlyShowing')} <strong>{t('settingsUi.partialName')}</strong> {<LocalizedText value={" (&ldquo;"} />}{formatTradeDisplayName(fullName?.trim() || profile?.full_name || 'Legal Name', 'PARTIAL').formattedName}{<LocalizedText value={"&rdquo; - initial and last name)\n                            "} />}</p>
                          )}
                          {nameVisibility === 'HIDE' && (
                            <p>
                              {t('settingsUi.currentlySetTo')} <strong>{t('settingsUi.hideName')}</strong>. {t('settingsUi.hideName')} (@{profile?.username || username || 'username'}).
                            </p>
                          )}
                        </div>

                        {/* Note about username everywhere else */}
                        <div className="pt-2 border-t border-border/60 flex items-start gap-2 text-[11px] text-muted-foreground">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                          <p>
                            <strong className="text-foreground">{t('settingsUi.privacyNote')}</strong> {<LocalizedText value={" In all other pages (Buy/Sell ads, user profile, /users/username, search listings, etc.), "} />}<strong>{<LocalizedText value={"only your @username is displayed"} />}</strong>. {t('settingsUi.privacyDescription')}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-border">
                    <button
                      type="button"
                      id="save-personal-info-btn"
                      disabled={savingField === 'personal_info'}
                      onClick={handleSavePersonalInfo}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                    >
                      {savingField === 'personal_info' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>{t('settingsUi.savePersonalInformation')}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* =============================================================== */}
            {/* 2. PREFERENCES (ALL IN ONE UNIFIED PAGE - NO ESCROW WINDOW)      */}
            {/* =============================================================== */}
            {activeCategory === 'preferences' && (
              <div className="space-y-5 sm:space-y-6">
                {/* Trading Preferences: Currency, Language, All UTC Timezones, Auto-reply */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="pb-3 border-b border-border">
                    <h2 className="text-base font-bold text-foreground">{t('settingsUi.tradingPreferences')}</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('settingsUi.tradingPreferencesDescription')}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                    {/* Default Fiat Currency with searchable modal/dropdown */}
                    <div className="space-y-1.5 relative">
                      <label className="block text-xs font-semibold text-foreground">
                        {t('settingsUi.defaultFiatCurrency')}
                      </label>
                      <button
                        type="button"
                        id="currency-select-trigger"
                        onClick={() => {
                          setIsCurrencyModalOpen(!isCurrencyModalOpen);
                          setCurrencySearchQuery('');
                        }}
                        className="w-full min-w-0 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm text-left hover:border-primary transition-all cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FlagIcon countryCode={getCurrencyCountryCode(selectedCurrencyObj.code)} className="h-4 w-5 shrink-0 rounded-xs" />
                          <span className="font-bold text-foreground">{selectedCurrencyObj.code}</span>
                          <span className="text-xs text-muted-foreground truncate">
                            {selectedCurrencyObj.name} ({selectedCurrencyObj.symbol})
                          </span>
                        </div>
                        <Search className="w-4 h-4 text-muted-foreground shrink-0 ml-2" />
                      </button>

                      {/* Searchable Currencies Popup */}
                      {isCurrencyModalOpen && (
                        <div className="absolute z-40 left-0 right-0 top-full mt-1.5 bg-card border border-border rounded-2xl shadow-xl p-3 space-y-2 max-h-72 flex flex-col">
                          <div className="relative">
                            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              autoFocus
                              placeholder={t('settingsUi.searchCurrencyPlaceholder')}
                              value={currencySearchQuery}
                              onChange={(e) => setCurrencySearchQuery(e.target.value)}
                              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-input bg-background focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>
                          <div className="overflow-y-auto space-y-1 flex-1 pr-1">
                            {filteredCurrencies.map((c) => (
                              <button
                                key={c.code}
                                type="button"
                                onClick={() => {
                                  setCurrency(c.code);
                                  setIsCurrencyModalOpen(false);
                                }}
                                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                                  currency === c.code
                                    ? 'bg-primary/10 text-primary font-bold'
                                    : 'hover:bg-muted/60 text-foreground'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <FlagIcon countryCode={getCurrencyCountryCode(c.code)} className="h-3.5 w-5 shrink-0 rounded-xs" />
                                  <span className="font-bold">{c.code}</span>
                                  <span className="text-muted-foreground truncate">{c.name}</span>
                                </div>
                                <span className="font-mono text-muted-foreground">{c.symbol}</span>
                              </button>
                            ))}
                            {filteredCurrencies.length === 0 && (
                              <p className="text-xs text-muted-foreground text-center py-4">
                                {t('settingsUi.noCurrenciesFound')} {<LocalizedText value={" &quot;"} />}{currencySearchQuery}{<LocalizedText value={"&quot;\n                              "} />}</p>
                            )}
                          </div>
                        </div>
                      )}
                      <p className="text-[11px] text-muted-foreground">{t('settingsUi.currencyFilterDescription')}</p>
                    </div>

                    {/* Platform Language */}
                    <div className="space-y-1.5">
                      <label className="block text-xs font-semibold text-foreground">
                        {t('settings.platformLanguage')}
                      </label>
                      <select
                        id="select-language"
                        aria-label={t('settings.platformLanguage')}
                        value={language}
                        onChange={(e) => {
                          const nextLanguage = e.target.value;
                          setSelectedLanguage(nextLanguage);
                          setAppLanguage(nextLanguage);
                        }}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none cursor-pointer"
                      >
                        {LANGUAGES.map((l) => (
                          <option key={l.code} value={l.code}>
                            {l.nativeName}
                          </option>
                        ))}
                      </select>
                      <p className="text-[11px] text-muted-foreground">{t('settings.languageDescription')}</p>
                    </div>

                    {/* Preferred Time Zone: ALL UTC TIMEZONES WITH SEARCH */}
                    <div className="sm:col-span-2 space-y-1.5 relative">
                      <label className="block text-xs font-semibold text-foreground">
                        {t('settingsUi.preferredTimezone')}
                      </label>
                      <button
                        type="button"
                        id="timezone-select-trigger"
                        onClick={() => {
                          setIsTimezoneModalOpen(!isTimezoneModalOpen);
                          setTimezoneSearchQuery('');
                        }}
                        className="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm text-left hover:border-primary transition-all cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 shrink-0">
                            {selectedTimezoneObj.offset}
                          </span>
                          <span className="font-semibold text-foreground text-xs sm:text-sm truncate">
                            {selectedTimezoneObj.name}
                          </span>
                          <span className="hidden md:inline text-xs text-muted-foreground truncate">
                            ({selectedTimezoneObj.cities})
                          </span>
                        </div>
                        <Search className="w-4 h-4 text-muted-foreground shrink-0 ml-2" />
                      </button>

                      {/* Searchable Timezones Popup */}
                      {isTimezoneModalOpen && (
                        <div className="absolute z-40 left-0 right-0 top-full mt-1.5 bg-card border border-border rounded-2xl shadow-xl p-3 space-y-2 max-h-72 flex flex-col">
                          <div className="relative">
                            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              autoFocus
                              placeholder={t('settingsUi.searchTimezonePlaceholder')}
                              value={timezoneSearchQuery}
                              onChange={(e) => setTimezoneSearchQuery(e.target.value)}
                              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-input bg-background focus:outline-none focus:ring-1 focus:ring-primary"
                            />
                          </div>
                          <div className="overflow-y-auto space-y-1 flex-1 pr-1">
                            {filteredTimezones.map((tz) => (
                              <button
                                key={tz.offset}
                                type="button"
                                onClick={() => {
                                  setTimezone(tz.offset);
                                  setIsTimezoneModalOpen(false);
                                }}
                                className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors text-left cursor-pointer ${
                                  timezone === tz.offset
                                    ? 'bg-primary/10 text-primary font-bold'
                                    : 'hover:bg-muted/60 text-foreground'
                                }`}
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="font-mono font-bold px-1.5 py-0.5 rounded bg-secondary text-[11px] shrink-0">
                                    {tz.offset}
                                  </span>
                                  <span className="truncate">{tz.name}</span>
                                </div>
                                <span className="text-[11px] text-muted-foreground truncate pl-2 shrink-0 max-w-[40%] text-right">
                                  {tz.cities}
                                </span>
                              </button>
                            ))}
                            {filteredTimezones.length === 0 && (
                              <p className="text-xs text-muted-foreground text-center py-4">
                                {t('settingsUi.noTimezoneFound')} {<LocalizedText value={" &quot;"} />}{timezoneSearchQuery}{<LocalizedText value={"&quot;\n                              "} />}</p>
                            )}
                          </div>
                        </div>
                      )}
                      <p className="text-[11px] text-muted-foreground">{t('settingsUi.timezoneDescription')}</p>
                    </div>

                    {/* Auto-Reply Message */}
                    <div className="sm:col-span-2 space-y-1.5">
                      <label className="block text-xs font-semibold text-foreground">
                        {t('settingsUi.autoReplyMessage')}
                      </label>
                      <textarea
                        id="input-auto-reply"
                        rows={3}
                        value={autoReplyMessage}
                        onChange={(e) => setAutoReplyMessage(e.target.value)}
                        placeholder={t('settingsUi.autoReplyPlaceholder')}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                      />
                    </div>
                  </div>
                </div>

                {/* Notification and Alerts */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="pb-3 border-b border-border">
                    <h2 className="text-base font-bold text-foreground">{t('settingsUi.notificationsAlerts')}</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {t('settingsUi.notificationsDescription')}
                    </p>
                  </div>

                  <div className="divide-y divide-border">
                    <label className="flex items-center justify-between py-3 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          {<LocalizedText value={"Trade Requests & New Orders"} />}</p>
                        <p className="text-[11px] text-muted-foreground">{t('settingsUi.tradeRequestsDescription')}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifications.email_trade_requests}
                        onChange={(e) => setNotifications({ ...notifications, email_trade_requests: e.target.checked })}
                        className="w-4 h-4 rounded text-primary focus:ring-primary cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between py-3 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          {<LocalizedText value={"Escrow Deposit & Payment Sent Alerts"} />}</p>
                        <p className="text-[11px] text-muted-foreground">{t('settingsUi.escrowPaymentDescription')}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifications.email_payment_sent}
                        onChange={(e) => setNotifications({ ...notifications, email_payment_sent: e.target.checked })}
                        className="w-4 h-4 rounded text-primary focus:ring-primary cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between py-3 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          {<LocalizedText value={"In-App Chat & Trade Room Messages"} />}</p>
                        <p className="text-[11px] text-muted-foreground">{t('settingsUi.chatMessagesDescription')}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifications.chat_messages}
                        onChange={(e) => setNotifications({ ...notifications, chat_messages: e.target.checked })}
                        className="w-4 h-4 rounded text-primary focus:ring-primary cursor-pointer"
                      />
                    </label>

                    <label className="flex items-center justify-between py-3 cursor-pointer">
                      <div>
                        <p className="text-xs font-semibold text-foreground">
                          {<LocalizedText value={"Sound Alerts"} />}</p>
                        <p className="text-[11px] text-muted-foreground">{t('settingsUi.soundDescription')}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={notifications.sound_alerts}
                        onChange={(e) => setNotifications({ ...notifications, sound_alerts: e.target.checked })}
                        className="w-4 h-4 rounded text-primary focus:ring-primary cursor-pointer"
                      />
                    </label>
                  </div>

                  <div className="pt-3 border-t border-border">
                    <button
                      type="button"
                      id="save-preferences-btn"
                      disabled={savingField === 'preferences'}
                      onClick={handleSavePreferences}
                      className="flex items-center gap-2 px-6 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                    >
                      {savingField === 'preferences' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>{t('common.save')}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* =============================================================== */}
            {/* 3. SECURITY (CLEAN SUB-SUB CATEGORIES ACCORDION)                */}
            {/* Password (Current, New, Confirm), 2FA with 6-digit OTP,        */}
            {/* Security Questions, Blocked Users, Active Sessions              */}
            {/* =============================================================== */}
            {activeCategory === 'security' && (
              <div className="space-y-4">
                <div className="px-1">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                    {<LocalizedText value={"Security Protection Sub-Categories"} />}</h2>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    {t('settingsUi.securitySubcategoriesDescription')}
                  </p>
                </div>

                {/* 1. SUB-SUB CATEGORY: PASSWORD */}
                <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-xs transition-all">
                  <button
                    type="button"
                    onClick={() => setActiveSecSub(activeSecSub === 'password' ? 'none' : 'password')}
                    className="w-full flex items-center justify-between p-4 sm:p-5 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <Key className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-foreground">{<LocalizedText value={"Password"} />}</h3>
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          Update login credentials (current, new, and confirm new password)\n                        "} />}</p>
                      </div>
                    </div>
                    {activeSecSub === 'password' ? (
                      <ChevronUp className="w-5 h-5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-muted-foreground" />
                    )}
                  </button>

                  {/* Expanded Password Form */}
                  {activeSecSub === 'password' && (
                    <div className="p-5 sm:p-6 border-t border-border bg-card/60 space-y-4 animate-fadeIn">
                      <form onSubmit={handleUpdatePassword} className="space-y-4 max-w-md">
                        {/* Current Password */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value="Current Password" after=" " />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="password"
                            id="input-current-password"
                            value={currentPassword}
                            onChange={(e) => setCurrentPassword(e.target.value)}
                            placeholder="Enter current password"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                          />
                        </div>

                        {/* New Password */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value="New Password" after=" " />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="password"
                            id="input-new-password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            placeholder="Minimum 6 characters"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                            minLength={6}
                          />
                        </div>

                        {/* Confirm New Password */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value="Confirm New Password" after=" " />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="password"
                            id="input-confirm-password"
                            value={confirmPassword}
                            onChange={(e) => setConfirmPassword(e.target.value)}
                            placeholder="Re-enter new password"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                            minLength={6}
                          />
                        </div>

                        {/* 2FA Code if 2FA active */}
                        {is2faEnabled && (
                          <div className="space-y-1.5 p-3 rounded-xl bg-primary/5 border border-primary/20">
                            <label className="block text-xs font-bold text-foreground flex items-center gap-1.5">
                              <ShieldCheck className="w-3.5 h-3.5 text-primary" />
                              <span>{<LocalizedText value={"2FA Authenticator Code "} />}<span className="text-rose-500">*</span></span>
                            </label>
                            <LocalizedInput
                              type="text"
                              id="input-password-2fa-otp"
                              value={password2faOtp}
                              onChange={(e) => setPassword2faOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="Enter 6-digit OTP from Authenticator"
                              maxLength={6}
                              className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm font-mono tracking-widest focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                              required
                            />
                            <p className="text-[11px] text-muted-foreground">
                              {<LocalizedText value={"\n                              Mandatory security verification required to update your account password.\n                            "} />}</p>
                          </div>
                        )}

                        <div className="pt-2 flex items-center gap-3">
                          <button
                            type="submit"
                            id="update-password-btn"
                            disabled={savingField === 'password'}
                            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                          >
                            {savingField === 'password' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Lock className="w-3.5 h-3.5" />
                            )}
                            <span>{<LocalizedText value={"Update Password"} />}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setActiveSecSub('none')}
                            className="px-4 py-2.5 rounded-xl text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
                          >
                            {<LocalizedText value={"Cancel"} />}</button>
                        </div>
                      </form>
                    </div>
                  )}
                </div>

                {/* 2. SUB-SUB CATEGORY: TWO-FACTOR AUTHENTICATION (2FA) */}
                <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-xs transition-all">
                  <button
                    type="button"
                    onClick={() => setActiveSecSub(activeSecSub === '2fa' ? 'none' : '2fa')}
                    className="w-full flex items-center justify-between p-4 sm:p-5 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <Smartphone className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-bold text-foreground">{<LocalizedText value={"Two-Factor Authentication (2FA)"} />}</h3>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                              is2faEnabled
                                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                                : 'bg-secondary text-secondary-foreground border-border'
                            }`}
                          >
                            {is2faEnabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          Use authenticator for login and security\n                        "} />}</p>
                      </div>
                    </div>
                    {activeSecSub === '2fa' ? (
                      <ChevronUp className="w-5 h-5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-muted-foreground" />
                    )}
                  </button>

                  {/* Expanded 2FA Setup Form */}
                  {activeSecSub === '2fa' && (
                    <div className="p-5 sm:p-6 border-t border-border bg-card/60 space-y-4 animate-fadeIn">
                      <SupabaseMfaManager />
                      {is2faEnabled ? (
                        <div className="space-y-4">
                          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-start gap-3">
                            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                            <div>
                              <p className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
                                {<LocalizedText value={"\n                                Two-Factor Authentication is Active\n                              "} />}</p>
                              <p className="text-[11px] text-muted-foreground mt-0.5">
                                {<LocalizedText value={"\n                                Your account is protected. A 6-digit authenticator passcode is required for 2FA challenges.\n                              "} />}</p>
                            </div>
                          </div>

                          {twoFaRecoveryCodes.length > 0 && (
                            <div className="p-4 rounded-xl border border-amber-500/40 bg-amber-500/10 space-y-3">
                              <div>
                                <p className="text-xs font-bold text-amber-800 dark:text-amber-300">{<LocalizedText value={"Save your recovery codes now"} />}</p>
                                <p className="text-[11px] text-muted-foreground mt-1">
                                  {<LocalizedText value={"\n                                  Each code can be used once if you lose access to your authenticator. These codes are shown only after enrollment.\n                                "} />}</p>
                              </div>
                              <div className="grid grid-cols-2 gap-2">
                                {twoFaRecoveryCodes.map((code) => (
                                  <code key={code} className="rounded-lg border border-border bg-background px-3 py-2 text-center text-xs font-mono select-all">
                                    {code}
                                  </code>
                                ))}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await navigator.clipboard.writeText(twoFaRecoveryCodes.join('\n'));
                                      notify('success', 'Recovery codes copied. Store them somewhere private.');
                                    } catch {
                                      notify('error', 'Copy is unavailable. Please copy the codes manually.');
                                    }
                                  }}
                                  className="px-3 py-2 rounded-lg border border-border text-xs font-semibold hover:bg-muted"
                                >
                                  {<LocalizedText value={"\n                                  Copy recovery codes\n                                "} />}</button>
                                <button
                                  type="button"
                                  onClick={() => setTwoFaRecoveryCodes([])}
                                  className="px-3 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
                                >
                                  {<LocalizedText value={"\n                                  I saved these codes\n                                "} />}</button>
                              </div>
                            </div>
                          )}

                          <button
                            type="button"
                            id="disable-2fa-btn"
                            disabled={savingField === '2fa'}
                            onClick={() => setIsDisable2faModalOpen(true)}
                            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors shadow-xs cursor-pointer disabled:opacity-50"
                          >
                            {savingField === '2fa' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>{<LocalizedText value={"Disable 2FA Protection"} />}</span>
                          </button>
                        </div>
                      ) : (
                        <div className="space-y-5 max-w-lg">
                          {/* SUB-SECTION STEP 1: SETUP KEY, QR CODE & INSTRUCTIONS */}
                          {twoFaStep === 'setup' && (
                            <div className="space-y-4">
                              <div className="space-y-1">
                                <div className="flex items-center justify-between">
                                  <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
                                    <span className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center text-[11px] font-bold">1</span>
                                    {<LocalizedText value={"\n                                    Authenticator Setup Key &amp; QR Code\n                                  "} />}</h4>
                                  <LocalizedButton
                                    type="button"
                                    onClick={() => setupMfaFactor(true)}
                                    disabled={mfaLoading}
                                    className="text-[11px] text-primary hover:underline flex items-center gap-1 font-medium cursor-pointer"
                                    title="Regenerate dynamic key"
                                  >
                                    <RefreshCw className={`w-3 h-3 ${mfaLoading ? 'animate-spin' : ''}`} />
                                    <span>{<LocalizedText value={"Regenerate Key"} />}</span>
                                  </LocalizedButton>
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {<LocalizedText value={"\n                                  Follow the instructions below to link your authenticator app for login and security:\n                                "} />}</p>
                              </div>

                              {/* Instructions for Authenticator */}
                              <div className="p-3.5 rounded-xl border border-border bg-secondary/40 space-y-2 text-xs text-foreground">
                                <p className="font-semibold text-foreground">{<LocalizedText value={"Instructions for Authenticator:"} />}</p>
                                <ol className="list-decimal list-inside space-y-1 text-muted-foreground text-[11px]">
                                  <li>{<LocalizedText value={"Download and open "} />}<strong>{<LocalizedText value={"Google Authenticator"} />}</strong>, <strong>{<LocalizedText value={"Microsoft Authenticator"} />}</strong>{<LocalizedText value={", or "} />}<strong>{<LocalizedText value={"Authy"} />}</strong> {<LocalizedText value={" on your mobile device."} />}</li>
                                  <li>{<LocalizedText value={"Scan the dynamic QR code below, or manually copy and paste the setup secret key into your authenticator app."} />}</li>
                                  <li>{<LocalizedText value={"Once the account is added, click "} />}<strong>{<LocalizedText value={"Continue"} />}</strong> {<LocalizedText value={" to enter your 6-digit OTP code."} />}</li>
                                </ol>
                              </div>

                              {/* Error alert if any */}
                              {mfaError && (
                                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-600 dark:text-rose-400 flex items-start gap-2">
                                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                                  <span>{mfaError}</span>
                                </div>
                              )}

                              {/* Dynamic QR Code and Setup Key Display */}
                              {mfaLoading ? (
                                <div className="flex flex-col items-center justify-center p-8 rounded-xl border border-border bg-card text-center space-y-3">
                                  <Loader2 className="w-8 h-8 text-primary animate-spin" />
                                  <p className="text-xs font-semibold text-muted-foreground">{<LocalizedText value={"Generating secure authenticator setup..."} />}</p>
                                </div>
                              ) : (
                                <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4 p-4 rounded-xl border border-border bg-card">
                                  <div className="bg-white p-2.5 rounded-xl border border-gray-200 shadow-xs shrink-0 flex items-center justify-center min-w-[150px] min-h-[150px]">
                                    <QRCode
                                      value={
                                        totpUri ||
                                        `otpauth://totp/P2P%20Platform:${encodeURIComponent(
                                          username || userEmail || 'User'
                                        )}?secret=${manualSecret || twoFactorSecret}&issuer=P2P%20Platform`
                                      }
                                      size={140}
                                      level="M"
                                    />
                                  </div>
                                  <div className="space-y-2 w-full min-w-0">
                                    <label className="block text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                      {<LocalizedText value={"\n                                      Manual Setup Secret Key\n                                    "} />}</label>
                                    <div className="flex items-center gap-2 p-2.5 rounded-xl border border-border bg-secondary/60">
                                      <code className="text-xs font-mono font-bold text-primary flex-1 break-all select-all">
                                        {manualSecret || twoFactorSecret || 'Generating key...'}
                                      </code>
                                      <LocalizedButton
                                        type="button"
                                        onClick={() => {
                                          const keyToCopy = manualSecret || twoFactorSecret;
                                          if (keyToCopy) {
                                            navigator.clipboard?.writeText(keyToCopy);
                                            notify('info', 'Setup secret key copied to clipboard.');
                                          }
                                        }}
                                        className="p-1.5 rounded-lg hover:bg-background text-muted-foreground hover:text-foreground transition-colors cursor-pointer shrink-0"
                                        title="Copy Setup Key"
                                      >
                                        <Copy className="w-4 h-4" />
                                      </LocalizedButton>
                                    </div>
                                    <p className="text-[10px] text-muted-foreground">
                                      {<LocalizedText value={"\n                                      If you cannot scan the QR code, manually type this secret key into your authenticator app.\n                                    "} />}</p>
                                  </div>
                                </div>
                              )}

                              {/* Continue Button */}
                              <div className="pt-2 flex justify-end">
                                <button
                                  type="button"
                                  id="continue-to-otp-btn"
                                  disabled={mfaLoading || (!manualSecret && !twoFactorSecret)}
                                  onClick={() => setTwoFaStep('otp')}
                                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-all shadow-xs cursor-pointer disabled:opacity-50"
                                >
                                  <span>{<LocalizedText value={"Continue"} />}</span>
                                  <ArrowRight className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          )}

                          {/* SUB-SECTION STEP 2: OPTION TO ENTER 4 TO 8 DIGIT OTP */}
                          {twoFaStep === 'otp' && (
                            <form onSubmit={handleVerifyAndEnable2fa} className="space-y-4">
                              <div className="space-y-1">
                                <h4 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-2">
                                  <span className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center text-[11px] font-bold">2</span>
                                  {<LocalizedText value={"\n                                  Enter Authenticator OTP Code "} />}<span className="text-rose-500">*</span>
                                </h4>
                                <p className="text-xs text-muted-foreground">
                                  {<LocalizedText value={"\n                                  Enter the 6-digit OTP code generated by your authenticator app. When entered correctly, 2FA will be enabled immediately.\n                                "} />}</p>
                              </div>

                              <div className="space-y-2 max-w-sm">
                                <label className="block text-xs font-semibold text-foreground">
                                  {<LocalizedText value={"\n                                  6-Digit OTP Code\n                                "} />}</label>
                                <LocalizedInput
                                  type="text"
                                  inputMode="numeric"
                                  pattern="[0-9]*"
                                  maxLength={6}
                                  id="input-2fa-otp"
                                  autoFocus
                                  value={twoFaOtpCode}
                                  onChange={(e) => setTwoFaOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                                  placeholder="Enter 6-digit OTP"
                                  className="w-full px-4 py-2.5 rounded-xl border border-input bg-background text-center text-lg font-mono font-bold tracking-widest focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                                  required
                                />
                                <div className="flex items-center justify-between text-[11px] text-muted-foreground px-1">
                                  <span>{<LocalizedText value={"Digits: "} />}{twoFaOtpCode.length} / 6</span>
                                  <span>{twoFaOtpCode.length === 6 ? '✓ Ready to verify' : 'Enter all 6 digits'}</span>
                                </div>
                              </div>

                              <p className="text-[11px] text-muted-foreground">
                                {<LocalizedText value={"\n                                Note: Two-Factor Authentication will only be enabled after the correct 6-digit OTP code is verified.\n                              "} />}</p>

                              <div className="pt-2 flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => setTwoFaStep('setup')}
                                  className="px-4 py-2.5 rounded-xl text-xs font-medium border border-border hover:bg-muted/50 text-foreground transition-colors cursor-pointer"
                                >
                                  {<LocalizedText value={"\n                                  Back to QR &amp; Key\n                                "} />}</button>

                                <button
                                  type="submit"
                                  id="verify-enable-2fa-btn"
                                  disabled={verifying2fa || twoFaOtpCode.trim().length !== 6}
                                  className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                                >
                                  {verifying2fa ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                  )}
                                  <span>{<LocalizedText value={"Verify &amp; Enable 2FA"} />}</span>
                                </button>
                              </div>
                            </form>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 3. SUB-SUB CATEGORY: SECURITY QUESTIONS */}
                <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-xs transition-all">
                  <button
                    type="button"
                    onClick={() => setActiveSecSub(activeSecSub === 'questions' ? 'none' : 'questions')}
                    className="w-full flex items-center justify-between p-4 sm:p-5 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <HelpCircle className="w-5 h-5" />
                      </div>
                      <div>
                        <h3 className="text-sm font-bold text-foreground">{<LocalizedText value={"Security Questions"} />}</h3>
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          Confidential challenge question for account recovery\n                        "} />}</p>
                      </div>
                    </div>
                    {activeSecSub === 'questions' ? (
                      <ChevronUp className="w-5 h-5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-muted-foreground" />
                    )}
                  </button>

                  {/* Expanded Security Question Form */}
                  {activeSecSub === 'questions' && (
                    <div className="p-5 sm:p-6 border-t border-border bg-card/60 space-y-4 animate-fadeIn">
                      <div className="space-y-4 max-w-lg">
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Select Security Question\n                          "} />}</label>
                          <select
                            id="select-sec-question"
                            value={secQuestion}
                            onChange={(e) => setSecQuestion(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none cursor-pointer"
                          >
                            {SECURITY_QUESTIONS.map((q, idx) => (
                              <option key={idx} value={q}>
                                {q}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Your Secret Answer\n                          "} />}</label>
                          <LocalizedInput
                            type="text"
                            id="input-sec-answer"
                            value={secAnswer}
                            onChange={(e) => setSecAnswer(e.target.value)}
                            placeholder="Type confidential answer..."
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                          />
                        </div>

                        {/* 2FA Code if 2FA active */}
                        {is2faEnabled && (
                          <div className="space-y-1.5 p-3 rounded-xl bg-primary/5 border border-primary/20">
                            <label className="block text-xs font-bold text-foreground flex items-center gap-1.5">
                              <ShieldCheck className="w-3.5 h-3.5 text-primary" />
                              <span>{<LocalizedText value={"2FA Authenticator Code "} />}<span className="text-rose-500">*</span></span>
                            </label>
                            <LocalizedInput
                              type="text"
                              id="input-sec-question-2fa-otp"
                              value={secQuestionOtp}
                              onChange={(e) => setSecQuestionOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="Enter 6-digit OTP from Authenticator"
                              maxLength={6}
                              className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm font-mono tracking-widest focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                              required
                            />
                            <p className="text-[11px] text-muted-foreground">
                              {<LocalizedText value={"\n                              Mandatory security verification required to update your secret recovery question.\n                            "} />}</p>
                          </div>
                        )}

                        <button
                          type="button"
                          id="save-sec-question-btn"
                          disabled={savingField === 'security_question' || !secAnswer.trim()}
                          onClick={handleSaveSecurityQuestion}
                          className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                        >
                          {savingField === 'security_question' ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                          <span>{<LocalizedText value={"Save Security Question"} />}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* 4. SUB-SUB CATEGORY: BLOCKED USERS */}
                <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-xs transition-all">
                  <button
                    type="button"
                    onClick={() => setActiveSecSub(activeSecSub === 'blocked' ? 'none' : 'blocked')}
                    className="w-full flex items-center justify-between p-4 sm:p-5 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <Ban className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-bold text-foreground">{<LocalizedText value={"Blocked Users"} />}</h3>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground border border-border">
                            {blockedUsers.length} {<LocalizedText value={" Blocked\n                          "} />}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          Tap to view full list of counterparties restricted from trading\n                        "} />}</p>
                      </div>
                    </div>
                    {activeSecSub === 'blocked' ? (
                      <ChevronUp className="w-5 h-5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-muted-foreground" />
                    )}
                  </button>

                  {/* Expanded Blocked Users List */}
                  {activeSecSub === 'blocked' && (
                    <div className="p-5 sm:p-6 border-t border-border bg-card/60 space-y-3 animate-fadeIn">
                      {blockedUsers.length === 0 ? (
                        <div className="p-6 rounded-xl bg-secondary/40 border border-border text-center space-y-1">
                          <Ban className="w-6 h-6 text-muted-foreground mx-auto" />
                          <p className="text-xs font-semibold text-foreground">{<LocalizedText value={"No Blocked Users"} />}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {<LocalizedText value={"\n                            You have not restricted any counterparties. Any user you block in trade chats will appear here.\n                          "} />}</p>
                        </div>
                      ) : (
                        <div className="divide-y divide-border">
                          {blockedUsers.map((b) => (
                            <div key={b.id} className="flex items-center justify-between py-3">
                              <div>
                                <p className="text-xs font-bold text-foreground">
                                  {<LocalizedText value={"\n                                  User ID: "} />}{b.blocked_user_id?.slice(0, 12)}...
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  {<LocalizedText value={"\n                                  Blocked on "} />}{new Date(b.created_at).toLocaleDateString()}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={unblockingId === b.id}
                                onClick={() => handleUnblockUser(b.id)}
                                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 cursor-pointer"
                              >
                                {unblockingId === b.id ? 'Unblocking...' : 'Unblock'}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 5. SUB-SUB CATEGORY: ACTIVE SESSIONS */}
                <div className="bg-card border border-border rounded-2xl overflow-hidden shadow-xs transition-all">
                  <button
                    type="button"
                    onClick={() => setActiveSecSub(activeSecSub === 'sessions' ? 'none' : 'sessions')}
                    className="w-full flex items-center justify-between p-4 sm:p-5 text-left hover:bg-muted/40 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <Laptop className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-bold text-foreground">{<LocalizedText value={"Active Sessions & Devices"} />}</h3>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground border border-border">
                            {sessions.length} {<LocalizedText value={"Active"} />}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">{t('settings.deviceLimitDescription')}</p>
                      </div>
                    </div>
                    {activeSecSub === 'sessions' ? (
                      <ChevronUp className="w-5 h-5 text-muted-foreground" />
                    ) : (
                      <ChevronDown className="w-5 h-5 text-muted-foreground" />
                    )}
                  </button>

                  {/* Expanded Active Sessions List */}
                  {activeSecSub === 'sessions' && (
                    <div className="p-5 sm:p-6 border-t border-border bg-card/60 space-y-4 animate-fadeIn">
                      {sessionsError && <p role="alert" className="text-sm text-rose-600 dark:text-rose-400">{sessionsError}</p>}
                      {sessionsLoading && <p className="text-sm text-muted-foreground">{t('settings.loadingDevices')}</p>}
                      <div className="space-y-3">
                        {sessions.map((sess) => (
                          <div
                            key={sess.id}
                            className="p-4 rounded-xl border border-border bg-secondary/40 space-y-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex items-start gap-3">
                                <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0 mt-0.5">
                                  <Laptop className="w-5 h-5" />
                                </div>
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <p className="text-xs font-bold text-foreground">{sess.device}</p>
                                    {sess.isCurrent ? (
                                      <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/20">
                                        {<LocalizedText value={"\n                                        Current Device\n                                      "} />}</span>
                                    ) : (
                                      <span className="text-[10px] font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded border border-border">
                                        {<LocalizedText value={"\n                                        Authorized Device\n                                      "} />}</span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground flex-wrap">
                                    <span>{sess.lastActive}</span>
                                    <span>{t('settings.deviceLastLogin')} {sess.lastLogin}</span>
                                  </div>
                                </div>
                              </div>

                              {sess.isCurrent ? (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await supabase.auth.signOut({ scope: 'local' });
                                    window.location.href = '/login';
                                  }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-rose-600 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 cursor-pointer shrink-0"
                                >
                                  {<LocalizedText value={"\n                                  Log Out\n                                "} />}</button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const { data: { session } } = await supabase.auth.getSession();
                                      if (!session?.access_token) throw new Error('Your sign-in session has expired.');
                                      const response = await fetch('/api/user/sessions', {
                                        method: 'POST',
                                        headers: {
                                          Authorization: 'Bearer ' + session.access_token,
                                          'Content-Type': 'application/json',
                                        },
                                        body: JSON.stringify({ sessionId: sess.id }),
                                      });
                                      const result = await response.json().catch(() => null);
                                      if (!response.ok) throw new Error(result?.error || 'Could not revoke this device.');
                                      setSessions((prev) => prev.filter((item) => item.id !== sess.id));
                                      notify('success', 'Session revoked for ' + sess.device + '.');
                                    } catch (error) {
                                      notify('error', error instanceof Error ? error.message : 'Could not revoke this device.');
                                    }
                                  }}
                                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 border border-border cursor-pointer shrink-0 transition-colors"
                                >
                                  {<LocalizedText value={"\n                                  Terminate\n                                "} />}</button>
                              )}
                            </div>

                            {/* User-Agent details */}
                            {sess.userAgent && (
                              <div className="p-2 rounded-lg bg-background/80 border border-border/60">
                                <span className="text-[10px] font-semibold text-muted-foreground block uppercase tracking-wider mb-0.5">{<LocalizedText value={"User-Agent"} />}</span>
                                <code className="text-[10px] font-mono text-muted-foreground break-all select-all block">
                                  {sess.userAgent}
                                </code>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="pt-2">
                        <button
                          type="button"
                          id="sign-out-all-sessions-btn"
                          onClick={async () => {
                            try {
                              const { error } = await supabase.auth.signOut({ scope: 'others' });
                              if (error) throw error;
                              setSessions((prev) => prev.filter((item) => item.isCurrent));
                              notify('success', 'All other devices logged out successfully.');
                            } catch (error) {
                              notify('error', error instanceof Error ? error.message : 'Could not log out other devices.');
                            }
                          }}
                          className="px-4 py-2 rounded-xl text-xs font-bold text-foreground bg-secondary hover:bg-secondary/80 transition-colors cursor-pointer"
                        >
                          {<LocalizedText value={"\n                          Log Out of All Other Devices\n                        "} />}</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* =============================================================== */}
            {/* 4. IDENTITY VERIFICATION (ALL IN ONE UNIFIED PAGE)               */}
            {/* =============================================================== */}
            {activeCategory === 'identity' && (
              <div className="space-y-5 sm:space-y-6">
                {/* Two Tier System Overview */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-foreground">{<LocalizedText value={"Trading Tiers & Limits"} />}</h2>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {<LocalizedText value={"\n                      Simple two-tier system: Tier 1 requires no KYC; Tier 2 unlocks unlimited trading after document submission.\n                    "} />}</p>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                    {/* Tier 1 Card */}
                    <div className="p-5 rounded-2xl border border-border bg-secondary/40 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{<LocalizedText value={"Tier 1"} />}</span>
                        <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                          <CheckCircle2 className="w-3 h-3" /> {<LocalizedText value={" Active by Default\n                        "} />}</span>
                      </div>
                      <div>
                        <div className="text-2xl font-extrabold text-foreground">{<LocalizedText value={"1,000 USD"} />}</div>
                        <p className="text-xs font-semibold text-muted-foreground mt-0.5">{<LocalizedText value={"Trading Volume Limit"} />}</p>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        <strong>{<LocalizedText value={"No KYC needed."} />}</strong> {<LocalizedText value={" Trade up to $1,000 USD total without submitting identification documents.\n                      "} />}</p>
                    </div>

                    {/* Tier 2 Card */}
                    <div className={`p-5 rounded-2xl border transition-all space-y-3 ${
                      isKycSubmitted || kycStatus === 'VERIFIED'
                        ? 'border-primary/40 bg-primary/5'
                        : 'border-border bg-card'
                    }`}>
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold uppercase tracking-wider text-primary">{<LocalizedText value={"Tier 2"} />}</span>
                        {kycStatus === 'VERIFIED' ? (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                            <ShieldCheck className="w-3 h-3" /> {<LocalizedText value={" Tier 2 Verified\n                          "} />}</span>
                        ) : isKycSubmitted ? (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20">
                            <Clock className="w-3 h-3" /> {<LocalizedText value={" Permanent Saved & In Review\n                          "} />}</span>
                        ) : (
                          <span className="flex items-center gap-1 text-[11px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full border border-primary/20">
                            {<LocalizedText value={"\n                            KYC Needed\n                          "} />}</span>
                        )}
                      </div>
                      <div>
                        <div className="text-2xl font-extrabold text-foreground">{<LocalizedText value={"No Limit"} />}</div>
                        <p className="text-xs font-semibold text-muted-foreground mt-0.5">{<LocalizedText value={"Unlimited Trading & Withdrawals"} />}</p>
                      </div>
                      <p className="text-xs text-muted-foreground leading-relaxed">
                        <strong>{<LocalizedText value={"KYC needed."} />}</strong> {<LocalizedText value={" Submit regional identification documents below to upgrade to Tier 2 for unlimited trading.\n                      "} />}</p>
                    </div>
                  </div>
                </div>

                {/* Submit Identification Documents (Regional Country with search + Permanent Save) */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="pb-3 border-b border-border flex items-center justify-between">
                    <div>
                      <h2 className="text-base font-bold text-foreground">
                        {<LocalizedText value={"\n                        Submit Identification Documents\n                      "} />}</h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {<LocalizedText value={"\n                        Select your regional country with flags, enter document details, and upload scans. Once submitted, records are permanently saved and locked.\n                      "} />}</p>
                    </div>
                    {isKycSubmitted && (
                      <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2.5 py-1 rounded-lg border border-emerald-500/20 flex items-center gap-1 shrink-0">
                        <Check className="w-3.5 h-3.5" /> {<LocalizedText value={" Permanently Saved\n                      "} />}</span>
                    )}
                  </div>

                  {kycStatus === 'VERIFIED' ? (
                    <div className="p-5 rounded-xl bg-emerald-500/5 border border-emerald-500/20 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                          <ShieldCheck className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-foreground">
                            {<LocalizedText value={"\n                            Tier 2 Identity Verified &amp; Permanently Locked\n                          "} />}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {<LocalizedText value={"\n                            Your identity verification is approved. You have unlocked unlimited peer-to-peer trading and withdrawals.\n                          "} />}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-border text-xs">
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Issuing Country"} />}</span>
                          <span className="font-bold text-foreground flex items-center gap-1.5 mt-0.5">
                            <span>{selectedCountryObj.flag}</span>
                            <span>{selectedCountryObj.name}</span>
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Verified Name"} />}</span>
                          <span className="font-bold text-foreground block mt-0.5 truncate">
                            {profile?.full_name || fullName || 'Verified User'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block font-semibold">{t('settings.dob')}</span>
                          <span className="font-bold text-foreground block mt-0.5">
                            {profile?.dob || dob || 'Verified on Record'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Trading Limit"} />}</span>
                          <span className="font-bold text-emerald-600 dark:text-emerald-400 block mt-0.5">
                            {<LocalizedText value={"\n                            Unlimited (Tier 2)\n                          "} />}</span>
                        </div>
                      </div>
                    </div>
                  ) : kycIsPermanentlyRejected ? (
                    <div className="p-5 rounded-xl bg-destructive/10 border border-destructive/20 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-destructive/15 text-destructive flex items-center justify-center shrink-0">
                          <AlertTriangle className="w-5 h-5" />
                        </div>
                        <div>
                          <p className="text-sm font-bold text-destructive">
                            {<LocalizedText value={"Identity Verification Locked (3 Failed Attempts)"} />}</p>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {<LocalizedText value={"\n                            You have exceeded the maximum limit of 3 identity verification attempts in 24 hours. For account security, online verification is permanently locked.\n                          "} />}</p>
                        </div>
                      </div>
                      <div className="pt-3 border-t border-destructive/20 flex items-center justify-between">
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          Please contact our Compliance Support team to request a manual identity review.\n                        "} />}</p>
                        <a
                          href="mailto:support@wayones.com?subject=KYC%20Verification%20Appeal"
                          className="px-3.5 py-1.5 rounded-xl bg-destructive text-destructive-foreground text-xs font-bold hover:opacity-90 transition-opacity"
                        >
                          {<LocalizedText value={"Contact Support"} />}</a>
                      </div>
                    </div>
                  ) : kycCooldownHours > 0 ? (
                    <div className="p-5 rounded-xl bg-amber-500/10 border border-amber-500/20 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                          <Clock className="w-5 h-5" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-amber-600 dark:text-amber-400">
                              {<LocalizedText value={"\n                              Verification Rejected (Attempt "} />}{kycRetryCount} {<LocalizedText value={" of 3)\n                            "} />}</p>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300">
                              {kycCooldownHours}{<LocalizedText value={"h Cooldown Active\n                            "} />}</span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {<LocalizedText value={"\n                            Your previous verification attempt was rejected. A mandatory 24-hour cool-off period is in effect. You have "} />}{3 - kycRetryCount} {<LocalizedText value={" attempt(s) remaining before automated verification is locked.\n                          "} />}</p>
                        </div>
                      </div>
                      <div className="pt-3 border-t border-amber-500/20 flex items-center justify-between">
                        <p className="text-xs text-muted-foreground">
                          {<LocalizedText value={"\n                          You can retry your submission after "} />}{kycCooldownHours} {<LocalizedText value={" hour"} />}{kycCooldownHours > 1 ? 's' : ''}.
                        </p>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              notify('info', 'Synchronizing verification status...');
                              const targetUserId = userId || profile?.id;
                              const syncRes = await fetch(`/api/kyc/sync?userId=${targetUserId}`);
                              const syncData = await syncRes.json();
                              if (syncData.is_verified === true && syncData.status === 'approved') {
                                notify('success', 'Verification approved! Limits unlocked.');
                              } else if (syncData.awaiting_webhook) {
                                notify('info', `The external KYC provider is disabled. No provider result is being queried. Current status: ${syncData.status || 'Pending'}.`);
                              } else {
                                notify('info', `Status: ${syncData.status || 'Cooldown active'}`);
                              }
                              await loadSettings();
                            } catch {
                              notify('error', 'Status check failed.');
                            }
                          }}
                          className="text-xs font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" /> {<LocalizedText value={" Check Status\n                        "} />}</button>
                      </div>
                    </div>
                  ) : isKycSubmitted ? (
                    <div className="p-5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                          <Clock className="w-5 h-5 animate-pulse" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-bold text-foreground">
                              {<LocalizedText value={"\n                              Verification Under Review\n                            "} />}</p>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                              {<LocalizedText value={"\n                              Provider disabled\n                            "} />}</span>
                          </div>
                          <p className="text-xs text-muted-foreground mt-0.5">
                            {<LocalizedText value={"\n                            This profile has a pending KYC status, but the external provider is disabled and no verification is being processed. Existing account restrictions remain in place.\n                          "} />}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-3 border-t border-border text-xs">
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Submitted Country"} />}</span>
                          <span className="font-bold text-foreground flex items-center gap-1.5 mt-0.5">
                            <span>{selectedCountryObj.flag}</span>
                            <span>{selectedCountryObj.name} ({selectedCountryObj.code})</span>
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Submitted Address"} />}</span>
                          <span className="font-bold text-foreground block mt-0.5 truncate">
                            {kycStreet ? `${kycStreet}, ${kycCity}` : 'Address recorded'}
                          </span>
                        </div>
                        <div>
                          <span className="text-muted-foreground block font-semibold">{<LocalizedText value={"Status Sync"} />}</span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                notify('info', 'Synchronizing verification status...');
                                const targetUserId = userId || profile?.id;
                                const syncRes = await fetch(`/api/kyc/sync?userId=${targetUserId}`);
                                const syncData = await syncRes.json();
                                if (syncData.is_verified === true && syncData.status === 'approved') {
                                  notify('success', 'Verification approved! Limits unlocked.');
                                } else if (syncData.awaiting_webhook) {
                                  notify('info', `The external KYC provider is disabled. No provider result is being queried. Current status: ${syncData.status || 'Pending'}.`);
                                } else {
                                  notify('info', `Status: ${syncData.status || 'Under review'}`);
                                }
                                await loadSettings();
                              } catch {
                                notify('error', 'Status check failed.');
                              }
                            }}
                            className="mt-0.5 text-xs font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                          >
                            <RefreshCw className="w-3 h-3" /> {<LocalizedText value={"Check Status Now"} />}</button>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground pt-1">
                        {<LocalizedText value={"\n                        Note: The external KYC provider is disabled. Pending records will not automatically complete; contact Support for account-specific guidance. Account verification changes only after a trusted, validated verification service is connected.\n                      "} />}</p>
                    </div>
                  ) : (
                    <form onSubmit={handleSubmitKycPermanent} className="space-y-4 sm:space-y-5">
                      {!kycRegulatoryDeclarationRecorded && (
                        <fieldset className="space-y-3 rounded-xl border border-border bg-muted/20 p-3 sm:p-4">
                          <legend className="px-1 text-sm font-semibold text-foreground">
                            <LocalizedText value="Regulatory declarations" />
                          </legend>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            <LocalizedText value="Confirm both statements truthfully before starting identity verification." />
                          </p>
                          <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted/60">
                            <input
                              type="checkbox"
                              checked={kycNonUsResident}
                              onChange={(event) => setKycNonUsResident(event.target.checked)}
                              disabled={kycRegulatoryDeclarationLoading || submittingKyc}
                              className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                            <span className="min-w-0 text-sm leading-relaxed text-foreground">
                              <LocalizedText value="I confirm that I am not a United States resident." />
                            </span>
                          </label>
                          <label className="flex min-w-0 cursor-pointer items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted/60">
                            <input
                              type="checkbox"
                              checked={kycNotPoliticallyExposed}
                              onChange={(event) => setKycNotPoliticallyExposed(event.target.checked)}
                              disabled={kycRegulatoryDeclarationLoading || submittingKyc}
                              className="mt-0.5 h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                            <span className="min-w-0 text-sm leading-relaxed text-foreground">
                              <LocalizedText value="I confirm that I am not a politically exposed person (PEP)." />
                            </span>
                          </label>
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            <LocalizedText value="Do not make a declaration that is not accurate. Contact support if you are unsure how these statements apply to you." />
                          </p>
                        </fieldset>
                      )}
                      {kycRegulatoryDeclarationRecorded && (
                        <p className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300" role="status">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <LocalizedText value="Regulatory declarations recorded." />
                        </p>
                      )}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5">
                        {/* Regional Country Selection with Search & Flags */}
                        <div className="space-y-1.5 relative">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Regional Country "} />}<span className="text-rose-500">*</span>
                          </label>
                          <button
                            type="button"
                            id="country-select-trigger"
                            onClick={() => {
                              setIsCountryModalOpen(!isCountryModalOpen);
                              setCountrySearchQuery('');
                            }}
                            className="w-full min-w-0 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm text-left hover:border-primary transition-all cursor-pointer"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
                              <FlagIcon countryCode={selectedCountryObj.code} className="h-4 w-5 shrink-0 rounded-xs" />
                              <span className="min-w-0 truncate whitespace-nowrap font-bold text-foreground">{selectedCountryObj.name}</span>
                              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">({selectedCountryObj.code})</span>
                            </div>
                            <Search className="w-4 h-4 text-muted-foreground shrink-0 ml-2" />
                          </button>

                          {/* Searchable Countries Popup */}
                          {isCountryModalOpen && (
                            <div className="absolute z-40 left-0 right-0 top-full mt-1.5 bg-card border border-border rounded-2xl shadow-xl p-3 space-y-2 max-h-72 flex flex-col">
                              <div className="relative">
                                <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                                <LocalizedInput
                                  type="text"
                                  autoFocus
                                  placeholder="Search country by name or code..."
                                  value={countrySearchQuery}
                                  onChange={(e) => setCountrySearchQuery(e.target.value)}
                                  className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-input bg-background focus:outline-none focus:ring-1 focus:ring-primary"
                                />
                              </div>
                              <div className="overflow-y-auto space-y-1 flex-1 pr-1">
                                {filteredCountries.map((c) => (
                                  <button
                                    key={c.code}
                                    type="button"
                                    onClick={() => {
                                      setKycCountry(c.code);
                                      setIsCountryModalOpen(false);
                                    }}
                                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors cursor-pointer ${
                                      kycCountry === c.code
                                        ? 'bg-primary/10 text-primary font-bold'
                                        : 'hover:bg-muted/60 text-foreground'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <FlagIcon countryCode={c.code} className="h-3.5 w-5 shrink-0 rounded-xs" />
                                      <span className="font-medium truncate">{c.name}</span>
                                    </div>
                                    <span className="font-mono text-muted-foreground shrink-0">{c.code}</span>
                                  </button>
                                ))}
                                {filteredCountries.length === 0 && (
                                  <p className="text-xs text-muted-foreground text-center py-4">
                                    {<LocalizedText value={"\n                                    No countries found matching &quot;"} />}{countrySearchQuery}{<LocalizedText value={"&quot;\n                                  "} />}</p>
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Document Type */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Document Type "} />}<span className="text-rose-500">*</span>
                          </label>
                          <select
                            id="select-kyc-doctype"
                            value={kycDocType}
                            onChange={(e) => setKycDocType(e.target.value)}
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none cursor-pointer"
                          >
                            {KYC_DOC_TYPES.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                        </div>

                        {/* Document ID Number */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Document ID Number "} />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="text"
                            id="input-kyc-docnum"
                            value={kycDocNumber}
                            onChange={(e) => setKycDocNumber(e.target.value)}
                            placeholder="e.g. A12345678"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                          />
                        </div>

                        {/* Residential Street Address */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Residential Street Address "} />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="text"
                            id="input-kyc-street"
                            value={kycStreet}
                            onChange={(e) => setKycStreet(e.target.value)}
                            placeholder="Street address"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                          />
                        </div>

                        {/* City */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            City "} />}<span className="text-rose-500">*</span>
                          </label>
                          <LocalizedInput
                            type="text"
                            id="input-kyc-city"
                            value={kycCity}
                            onChange={(e) => setKycCity(e.target.value)}
                            placeholder="City"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                            required
                          />
                        </div>

                        {/* Postal / ZIP Code */}
                        <div className="space-y-1.5">
                          <label className="block text-xs font-semibold text-foreground">
                            {<LocalizedText value={"\n                            Postal / ZIP Code\n                          "} />}</label>
                          <LocalizedInput
                            type="text"
                            id="input-kyc-zip"
                            value={kycPostalCode}
                            onChange={(e) => setKycPostalCode(e.target.value)}
                            placeholder="Postal code"
                            className="w-full px-3.5 py-2.5 rounded-xl border border-input bg-background text-sm focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Biometric & Identity Verification Flow (No file upload on Wayones) */}
                      <div className="p-4 rounded-xl border border-primary/20 bg-primary/5 space-y-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                          <ShieldCheck className="w-4 h-4 text-primary" />
                          <span>{<LocalizedText value={"Automated Biometric & ID Verification"} />}</span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {<LocalizedText value={"\n                          For bank-grade security and fraud prevention, Wayones does not store or process raw document file uploads on our servers. Your government-issued ID, 3D biometric liveness, and face match are verified live in an encrypted verification session.\n                        "} />}</p>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                          <div className="p-2.5 rounded-lg border border-border bg-background flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span className="text-[11px] font-medium text-foreground">{<LocalizedText value={"1. ID Document Scan"} />}</span>
                          </div>
                          <div className="p-2.5 rounded-lg border border-border bg-background flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span className="text-[11px] font-medium text-foreground">{<LocalizedText value={"2. 3D Liveness Detection"} />}</span>
                          </div>
                          <div className="p-2.5 rounded-lg border border-border bg-background flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                            <span className="text-[11px] font-medium text-foreground">{<LocalizedText value={"3. Biometric Face Match"} />}</span>
                          </div>
                        </div>
                      </div>

                      {/* Permanent Save Notice */}
                      <div className="p-3.5 rounded-xl bg-secondary/60 border border-border flex items-start gap-2.5 text-xs text-foreground">
                        <Info className="w-4 h-4 shrink-0 text-primary mt-0.5" />
                        <span>
                          <strong>{<LocalizedText value={"Verification Policy:"} />}</strong> {<LocalizedText value={" Submitting your residential address initiates your biometric verification. Once approved, your legal name and date of birth are permanently saved and locked for regulatory compliance.\n                        "} />}</span>
                      </div>

                      <div className="pt-2">
                        <button
                          type="submit"
                          id="submit-kyc-btn"
                          disabled={submittingKyc}
                          className="w-full sm:w-auto flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
                        >
                          {submittingKyc ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <ShieldCheck className="w-4 h-4" />
                          )}
                          <span>{<LocalizedText value={"Save Address & Start Verification"} />}</span>
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </div>
            )}

            {/* =============================================================== */}
            {/* 5. MERCHANT PROGRAM (VIP TIERS & USDT ESCROW DEPOSIT)            */}
            {/* =============================================================== */}
            {activeCategory === 'merchants' && (
              <div className="space-y-6 animate-fadeIn">
                {/* Header Banner */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
                    <div className="space-y-1">
                      <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/20 text-amber-600 dark:text-amber-400 text-xs font-bold">
                        <Award className="w-3.5 h-3.5" />
                        <span>{<LocalizedText value={"Wayones Verified Merchant Program"} />}</span>
                      </div>
                      <h2 className="text-xl sm:text-2xl font-black text-foreground tracking-tight pt-1">
                        {<LocalizedText value={"Accelerate Your P2P Volume with Verified Trust"} />}</h2>
                      <p className="text-xs text-muted-foreground max-w-2xl leading-relaxed">
                        {<LocalizedText value={"\n                        Lock in exclusive verified merchant badges, top marketplace ad placement, enhanced listing limits and merchant profile recognition.\n                      "} />}</p>
                    </div>

                    {profile?.merchant_tier && (
                      <div className="flex items-center gap-2.5 p-3 rounded-xl bg-secondary/60 border border-border shrink-0">
                        <span className="text-xs font-semibold text-muted-foreground">{<LocalizedText value={"Your Status:"} />}</span>
                        <MerchantBadge tier={profile.merchant_tier} size="md" />
                      </div>
                    )}
                  </div>

                  {/* Volume Eligibility Status Overview */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                    <div className="p-4 rounded-xl border border-border bg-secondary/40 space-y-1">
                      <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                        {<LocalizedText value={"\n                        Your 30-Day Completed Trading Volume\n                      "} />}</span>
                      <p className="text-xl font-bold font-mono text-primary">
                        ${Number(profile?.total_volume_usd || 0).toLocaleString()} <span className="text-xs text-muted-foreground font-sans">{<LocalizedText value={"USD"} />}</span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {<LocalizedText value={"\n                        Volume is calculated automatically from all completed buy and sell trades.\n                      "} />}</p>
                    </div>

                    <div className="p-4 rounded-xl border border-border bg-secondary/40 space-y-1">
                      <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                        {<LocalizedText value={"\n                        Locked Security Deposit Bond\n                      "} />}</span>
                      <p className="text-xl font-bold font-mono text-amber-500">
                        {Number(profile?.merchant_deposit_usdt || 0).toLocaleString()} <span className="text-xs text-muted-foreground font-sans">{<LocalizedText value={"USDT"} />}</span>
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {<LocalizedText value={"\n                        Held securely in segregated cold escrow to maintain marketplace trust.\n                      "} />}</p>
                    </div>
                  </div>
                </div>

                {/* Tier Selection Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                  {Object.entries(MERCHANT_TIERS)
                    .filter(([key]) => key !== 'NONE')
                    .map(([key, info]) => {
                      const isCurrentTier = profile?.merchant_tier === key;
                      const isPending = profile?.merchant_applied_tier === key && profile?.merchant_status === 'PENDING';
                      const userVol = Number(profile?.total_volume_usd || 0);
                      const isVolumeEligible = userVol >= (info.requiredVolumeUsd || 0);

                      return (
                        <div
                          key={key}
                          className={`rounded-2xl border transition-all duration-200 p-5 sm:p-6 flex flex-col justify-between relative bg-card ${
                            key === 'DIAMOND'
                              ? 'border-primary/50 shadow-md ring-1 ring-primary/20'
                              : 'border-border shadow-xs'
                          }`}
                        >
                          {key === 'DIAMOND' && (
                            <div className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-0.5 rounded-full bg-primary text-primary-foreground font-black text-[10px] uppercase tracking-wider shadow-xs">
                              {<LocalizedText value={"Most Popular"} />}</div>
                          )}

                          <div className="space-y-4">
                            <div className="flex items-center justify-between">
                              <MerchantBadge tier={key as MerchantTier} size="md" />
                              <span className="text-[11px] font-bold text-muted-foreground uppercase tracking-wider">
                                {key === 'ELITE' ? 'Elite tier' : key === 'DIAMOND' ? 'Enhanced visibility' : 'Merchant tier'}
                              </span>
                            </div>

                            <div>
                              <h3 className="text-lg font-bold text-foreground">
                                {info.label}
                              </h3>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {<LocalizedText value={"\n                                Ideal for "} />}{key === 'GOLD' ? 'growing volume traders' : key === 'DIAMOND' ? 'active liquidity desks' : 'institutional market makers'}.
                              </p>
                            </div>

                            <div className="pt-3 border-t border-border">
                              <span className="text-[11px] font-semibold text-muted-foreground">{<LocalizedText value={"Security Deposit Bond:"} />}</span>
                              <p className="text-2xl font-black text-primary font-mono mt-0.5">
                                {(info.requiredDepositUsdt || 0).toLocaleString()} <span className="text-sm text-muted-foreground font-sans">{<LocalizedText value={"USDT"} />}</span>
                              </p>
                            </div>

                            <div className="space-y-2 pt-2 text-xs border-t border-border">
                              <div className="flex items-center gap-2 text-foreground">
                                <CheckCircle2 className={`w-4 h-4 shrink-0 ${isVolumeEligible ? 'text-emerald-500' : 'text-muted-foreground'}`} />
                                <span className={isVolumeEligible ? 'font-semibold text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground'}>
                                  <strong>${(info.requiredVolumeUsd || 0).toLocaleString()}</strong> {<LocalizedText value={"30-day volume target"} />}</span>
                              </div>

                              {info.perks?.map((perk, idx) => (
                                <div key={idx} className="flex items-center gap-2 text-muted-foreground">
                                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                                  <span className="text-foreground">{perk}</span>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="pt-5 mt-4 border-t border-border">
                            {isCurrentTier ? (
                              <button
                                disabled
                                className="w-full py-2.5 px-4 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-bold text-xs border border-emerald-500/30 flex items-center justify-center gap-2 cursor-default"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>{<LocalizedText value={"Active Tier"} />}</span>
                              </button>
                            ) : isPending ? (
                              <button
                                disabled
                                className="w-full py-2.5 px-4 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 font-bold text-xs border border-amber-500/30 flex items-center justify-center gap-2 cursor-default"
                              >
                                <Loader2 className="w-4 h-4 animate-spin" />
                                <span>{<LocalizedText value={"Application Under Review"} />}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                id={`apply-merchant-tier-${key.toLowerCase()}`}
                                disabled={applyingMerchantTier === key}
                                onClick={() => handleApplyMerchant(key)}
                                className="w-full py-2.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold text-xs transition-colors shadow-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                              >
                                {applyingMerchantTier === key ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>{<LocalizedText value={"Locking Deposit & Applying..."} />}</span>
                                  </>
                                ) : (
                                  <>
                                    <span>{<LocalizedText value={"Lock "} />}{info.requiredDepositUsdt} {<LocalizedText value={" USDT & Activate"} />}</span>
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </>
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>

                {/* Terms & Escrow Custody Disclosure */}
                <div className="bg-card border border-border rounded-2xl p-5 sm:p-6 shadow-xs space-y-4">
                  <div className="flex items-center gap-2 text-foreground">
                    <ShieldCheck className="w-5 h-5 text-primary" />
                    <h3 className="text-sm font-bold">{<LocalizedText value={"Merchant Security Deposit & Escrow Custody Terms"} />}</h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs text-muted-foreground">
                    <div className="p-3.5 rounded-xl bg-secondary/40 border border-border space-y-1.5">
                      <div className="flex items-center gap-1.5 font-bold text-foreground">
                        <Lock className="w-3.5 h-3.5 text-primary" />
                        <span>{<LocalizedText value={"Deposit Custody & Full Refundability"} />}</span>
                      </div>
                      <p className="leading-relaxed text-[11px]">
                        {<LocalizedText value={"\n                        Security deposit bonds are held safely in segregated cold escrow. Merchants may withdraw their deposit after a 14-day cooling period following the closure of active marketplace ads and open trade disputes.\n                      "} />}</p>
                    </div>

                    <div className="p-3.5 rounded-xl bg-secondary/40 border border-border space-y-1.5">
                      <div className="flex items-center gap-1.5 font-bold text-foreground">
                        <Scale className="w-3.5 h-3.5 text-blue-500" />
                        <span>{<LocalizedText value={"Dispute Integrity & Anti-Fraud Standards"} />}</span>
                      </div>
                      <p className="leading-relaxed text-[11px]">
                        {<LocalizedText value={"\n                        Coin locking, payment chargebacks, or off-platform communication violations result in immediate badge revocation and potential deposit forfeiture to protect counterparties.\n                      "} />}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 18+ MINOR AGE RESTRICTION MODAL */}
      <Dialog open={isMinorModalOpen} onOpenChange={setIsMinorModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="w-12 h-12 rounded-full bg-rose-500/10 text-rose-600 dark:text-rose-400 flex items-center justify-center mb-2">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <DialogTitle className="text-base font-bold text-foreground">
              {<LocalizedText value={"\n              Age Restriction: 18+ Required\n            "} />}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground leading-relaxed pt-1">
              {<LocalizedText value={"\n              Wayones strictly prohibits minors under 18 years of age from creating accounts, holding balances, or trading digital assets. The date of birth you selected indicates you are "} />}{calculatedAge > 0 ? `${calculatedAge} years old` : 'under 18'}.
            </DialogDescription>
          </DialogHeader>

          <div className="p-3.5 rounded-xl bg-secondary/50 border border-border text-xs text-foreground space-y-1 my-2">
            <p className="font-semibold text-rose-600 dark:text-rose-400">
              {<LocalizedText value={"\n              Action Required:\n            "} />}</p>
            <p className="text-[11px] text-muted-foreground">
              {<LocalizedText value={"\n              If this was a typo, please choose "} />}<strong>{<LocalizedText value={"Change Date of Birth"} />}</strong> {<LocalizedText value={" to correct it. Otherwise, you must "} />}<strong>{<LocalizedText value={"Delete Account"} />}</strong> {<LocalizedText value={" as no minors are permitted on this platform.\n            "} />}</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsMinorModalOpen(false)}
              className="flex-1 text-xs font-bold"
            >
              {<LocalizedText value={"\n              Change Date of Birth\n            "} />}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={isDeletingAccount}
              onClick={handleDeleteAccountMinor}
              className="flex-1 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white"
            >
              {isDeletingAccount ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  <span>{<LocalizedText value={"Deleting..."} />}</span>
                </>
              ) : (
                <span>{<LocalizedText value={"Delete Account"} />}</span>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* DISABLE 2FA MANDATORY OTP MODAL */}
      <Dialog open={isDisable2faModalOpen} onOpenChange={setIsDisable2faModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="w-12 h-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-2">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <DialogTitle className="text-base font-bold text-foreground">
              {<LocalizedText value={"\n              Security Verification Required\n            "} />}</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground leading-relaxed pt-1">
              {<LocalizedText value={"\n              To disable Two-Factor Authentication, enter the current 6-digit verification code from your authenticator app to verify ownership.\n            "} />}</DialogDescription>
          </DialogHeader>

          <div className="space-y-3 my-2">
            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-foreground">
                {<LocalizedText value={"\n                Authenticator OTP Code "} />}<span className="text-rose-500">*</span>
              </label>
              <LocalizedInput
                type="text"
                id="input-modal-disable-2fa-otp"
                value={disable2faOtp}
                onChange={(e) => setDisable2faOtp(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="000000"
                maxLength={8}
                autoFocus
                className="w-full px-4 py-3 rounded-xl border border-input bg-background text-center text-lg font-mono tracking-widest font-bold focus:ring-2 focus:ring-primary focus:border-primary focus:outline-none"
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {<LocalizedText value={"\n              Disabling 2FA will remove mandatory OTP safeguards from your logins, coin transfers, and security updates.\n            "} />}</p>
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsDisable2faModalOpen(false);
                setDisable2faOtp('');
              }}
              className="flex-1 text-xs font-semibold"
            >
              {<LocalizedText value={"Cancel"} />}</Button>
            <Button
              type="button"
              variant="destructive"
              disabled={savingField === '2fa' || disable2faOtp.trim().length !== 6}
              onClick={() => handleDisable2fa(disable2faOtp)}
              className="flex-1 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white"
            >
              {savingField === '2fa' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" />
                  <span>{<LocalizedText value={"Verifying..."} />}</span>
                </>
              ) : (
                <span>{<LocalizedText value={"Confirm &amp; Disable 2FA"} />}</span>
              )}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
