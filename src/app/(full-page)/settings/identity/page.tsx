"use client";

import React, { useState, useEffect } from 'react';
import { createClient } from '@/utils/supabase/client';
import { ShieldCheck, UserCheck, AlertTriangle, UploadCloud, ExternalLink, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { KYCVerifyButton } from '@/components/KYCVerifyButton';
import { getIdentityVerificationState } from '@/utils/userPrivacy';
import { LocalizedText } from '@/components/i18n/localized-text';

export default function IdentitySettingsPage() {
  const supabase = createClient();
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<any>(null);
  const [uploadingDp, setUploadingDp] = useState(false);
  const [avatarKey, setAvatarKey] = useState<number>(Date.now());
  const [toastMessage, setToastMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const VERIFICATION_URL = "https://verify.didit.me/u/s2rBqin8QnKJOcHRhNBy_Q";

  useEffect(() => {
    loadProfile();
  }, []);

  async function loadProfile() {
    try {
      const res = await fetch('/api/user/profile');
      if (res.ok) {
        const data = await res.json();
        setProfile(data.profile);
      }
    } catch (err) {
      console.error('Error loading profile:', err);
    } finally {
      setLoading(false);
    }
  }

  async function handleDpChange(e: React.ChangeEvent<HTMLInputElement>) {
    if (!e.target.files || e.target.files.length === 0) return;
    setUploadingDp(true);
    setToastMessage(null);
    const file = e.target.files[0];

    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch('/api/user/profile/avatar', {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        setAvatarKey(Date.now());
        await loadProfile();
        setToastMessage({ type: 'success', text: 'Profile picture updated successfully.' });
      } else {
        const data = await res.json().catch(() => ({}));
        setToastMessage({ type: 'error', text: data.error || 'Failed to update Profile Picture.' });
      }
    } catch (err) {
      setToastMessage({ type: 'error', text: 'Error uploading image.' });
    } finally {
      setUploadingDp(false);
    }
  }

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-4">
        <div className="animate-pulse space-y-4">
          <div className="h-8 bg-slate-200 dark:bg-slate-800 rounded w-1/3"></div>
          <div className="h-32 bg-slate-200 dark:bg-slate-800 rounded-xl"></div>
          <div className="h-48 bg-slate-200 dark:bg-slate-800 rounded-xl"></div>
        </div>
      </div>
    );
  }

  const totalTraded = Number(profile?.total_traded_usd || 0.0);
  const verification = getIdentityVerificationState(profile);
  const isVerified = verification.isVerified;

  return (
    <div className="max-w-2xl mx-auto p-4 sm:p-6 space-y-6 sm:space-y-8 text-slate-900 dark:text-slate-100">
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Link href="/settings" className="text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition text-sm flex items-center gap-1 font-medium">
              <ArrowLeft className="w-4 h-4" /> {<LocalizedText value={"Settings"} />}</Link>
          </div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white">{<LocalizedText value={"Identity & Verification"} />}</h1>
        </div>
      </div>

      {toastMessage && (
        <div
          className={`p-3 rounded-lg text-xs flex items-center gap-2 border ${
            toastMessage.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-800 dark:text-rose-300'
          }`}
        >
          {toastMessage.text}
        </div>
      )}

      {/* 1. Profile Picture Section */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 flex flex-col sm:flex-row items-center sm:items-start gap-6 shadow-xs">
        <div className="relative">
          <img
            src={`/api/media/avatar/${profile?.id}?t=${avatarKey}`}
            alt="User DP"
            className="w-20 h-20 rounded-full object-cover border-2 border-emerald-500/30 bg-slate-100 dark:bg-slate-800"
            onError={(e) => {
              // fallback gracefully
              (e.target as HTMLImageElement).src = `https://api.dicebear.com/7.x/identicon/svg?seed=${profile?.id || 'user'}`;
            }}
          />
        </div>
        <div className="flex-1 text-center sm:text-left">
          <h2 className="font-semibold text-lg flex items-center justify-center sm:justify-start gap-2 text-slate-900 dark:text-white">
            <UserCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" /> {<LocalizedText value={" Profile Picture (DP)\r\n          "} />}</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mb-3 mt-1">
            {<LocalizedText value={"\r\n            Publicly visible across ads, trade chats, and your user profile.\r\n          "} />}</p>
          <label className="cursor-pointer inline-flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 text-emerald-700 dark:text-emerald-400 transition shadow-xs">
            <UploadCloud className="w-4 h-4" />
            {uploadingDp ? 'Uploading...' : 'Change DP'}
            <input
              type="file"
              accept="image/*"
              className="hidden"
              onChange={handleDpChange}
              disabled={uploadingDp}
            />
          </label>
        </div>
      </div>

      {/* 2. KYC Verification & Trading Limits Section */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 sm:p-6 space-y-5 shadow-xs">
        <div className="flex justify-between items-center">
          <div>
            <h2 className="font-semibold text-lg flex items-center gap-2 text-slate-900 dark:text-white">
              <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400" /> {<LocalizedText value={" KYC Verification\r\n            "} />}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{<LocalizedText value={"Powered by Secure Identity Verification Service"} />}</p>
          </div>
          <span
            className={`px-3 py-1 text-xs font-bold rounded-full ${
              isVerified
                ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/30'
                : 'bg-amber-50 dark:bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-200 dark:border-amber-500/30'
            }`}
          >
            {isVerified ? '✓ Verified' : profile?.kyc_status || 'Not Verified'}
          </span>
        </div>

        {/* Progress & Limits */}
        <div className="bg-slate-50 dark:bg-slate-950 p-4 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex justify-between text-xs font-medium">
            <span className="text-slate-500 dark:text-slate-400">{<LocalizedText value={"Trading Volume Limit:"} />}</span>
            <span className="text-slate-900 dark:text-slate-100 font-semibold">{isVerified ? 'No platform-imposed limit' : `$${totalTraded.toFixed(2)} / $1,000.00 USD`}</span>
          </div>
          {!isVerified && (
            <div className="w-full bg-slate-200 dark:bg-slate-800 rounded-full h-2">
              <div
                className="bg-emerald-500 dark:bg-emerald-400 h-2 rounded-full transition-all"
                style={{ width: `${Math.min((totalTraded / 1000) * 100, 100)}%` }}
              />
            </div>
          )}
        </div>

        {!isVerified && (
          <div className="pt-2 space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <KYCVerifyButton
                userId={profile?.id || ''}
                initialStatus={profile?.kyc_status || 'NOT_STARTED'}
                initialAttempts={profile?.kyc_attempts ?? profile?.kyc_retry_count ?? 0}
                className="inline-flex items-center justify-center px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-xs rounded-lg transition disabled:opacity-50 cursor-pointer shadow-xs"
                onSuccess={() => {
                  loadProfile();
                  setToastMessage({ type: 'success', text: 'Verification submitted! Processing status...' });
                }}
              />
              <Link
                href="/support?reason=kyc_help"
                className="inline-flex items-center gap-1.5 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-semibold text-xs rounded-lg border border-slate-200 dark:border-slate-700 transition"
              >
                {<LocalizedText value={"Contact Support"} />}</Link>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              {<LocalizedText value={"\r\n              Unverified accounts are limited to $1,000 in total cumulative trades. Verification is processed via automated biometric identity verification. If your KYC is rejected, you have three attempts. After the third unsuccessful attempt, contact Support to request another set of three attempts.\r\n            "} />}</p>
          </div>
        )}
      </div>
    </div>
  );
}
