import { SupabaseClient } from '@supabase/supabase-js';

export const TIER_1_CUMULATIVE_BUY_LIMIT_USD = 1000.0;

export interface KycTierInfo {
  tier: 1 | 2;
  isTier2: boolean;
  tierLabel: string;
  cumulativeBuyVolumeUsd: number;
  remainingBuyAllowanceUsd: number | null; // null represents unlimited (Tier 2)
  canBuy: boolean;
  canSell: boolean;
  canTransferOut: boolean;
  canWithdraw: boolean;
  canDeposit: boolean;
  canReceiveTransfer: boolean;
}

/**
 * Evaluates whether a user profile has achieved approved/verified Tier 2 KYC status.
 * Strictly checks that status is approved/verified (not pending, in_review, or rejected).
 */
export function isTier2User(profile: any): boolean {
  if (!profile) return false;

  const rawStatus = String(profile?.kyc_status || '').toLowerCase().trim();
  // Tier 2 requires the provider decision and both server-managed verification
  // flags. This matches the Settings API and the canonical database RPC.
  return (rawStatus === 'approved' || rawStatus === 'verified') &&
    profile?.is_verified === true &&
    profile?.id_verified === true;
}

/** Returns the numeric KYC tier (1 or 2). */
export function getUserKycTier(profile: any): 1 | 2 {
  return isTier2User(profile) ? 2 : 1;
}

/**
 * Calculates cumulative BUY volume in USD.
 * A failed/incomplete query or malformed qualifying trade is an error, never zero volume:
 * callers must not interpret an unavailable history as unused Tier-1 allowance.
 */
export async function calculateUserCumulativeBuyVolume(
  supabase: SupabaseClient,
  userId: string
): Promise<number> {
  if (!userId) {
    throw new Error('A user ID is required to calculate cumulative BUY volume.');
  }

  const { data: buyTrades, error } = await supabase
    .from('trades')
    .select('fiat_amount, crypto_amount, price, unit_price, status')
    .eq('buyer_id', userId);

  if (error || !Array.isArray(buyTrades)) {
    console.error('[KYC] Unable to verify cumulative BUY history.', { code: error?.code || null });
    throw new Error('Cumulative BUY history is unavailable; Tier-1 allowance cannot be calculated safely.');
  }

  const NON_QUALIFYING_STATUSES = new Set(['cancelled', 'canceled', 'expired', 'failed', 'rejected']);
  let totalUsd = 0;

  for (const trade of buyTrades) {
    const status = String(trade.status || '').toLowerCase().trim();
    if (NON_QUALIFYING_STATUSES.has(status)) continue;

    const fiatAmount = Number(trade.fiat_amount);
    if (Number.isFinite(fiatAmount) && fiatAmount > 0) {
      totalUsd += fiatAmount;
      continue;
    }

    const cryptoAmount = Number(trade.crypto_amount);
    const unitPrice = Number(trade.price ?? trade.unit_price);
    if (!Number.isFinite(cryptoAmount) || cryptoAmount <= 0 ||
        !Number.isFinite(unitPrice) || unitPrice <= 0) {
      console.error('[KYC] Qualifying BUY trade has incomplete amount/price data; refusing to undercount history.');
      throw new Error('Cumulative BUY history contains an incomplete trade; Tier-1 allowance cannot be calculated safely.');
    }

    totalUsd += cryptoAmount * unitPrice;
    if (!Number.isFinite(totalUsd)) {
      throw new Error('Cumulative BUY volume is outside the supported numeric range.');
    }
  }

  return Number(totalUsd.toFixed(2));
}

/**
 * Fetches comprehensive KYC tier information and real-time remaining BUY allowance.
 * Profile and history lookup failures propagate so API callers can fail closed.
 */
export async function getUserKycTierInfo(
  supabase: SupabaseClient,
  userId: string
): Promise<KycTierInfo> {
  if (!userId) {
    throw new Error('A user ID is required to determine KYC tier.');
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, kyc_status, is_verified, id_verified, verification_tier')
    .eq('id', userId)
    .maybeSingle();

  if (profileError || !profile) {
    console.error('[KYC] Unable to verify profile for tier calculation.', { code: profileError?.code || null });
    throw new Error('KYC profile is unavailable; trading allowance cannot be calculated safely.');
  }

  const isTier2 = isTier2User(profile);

  if (isTier2) {
    return {
      tier: 2,
      isTier2: true,
      tierLabel: 'Tier 2 (Verified — Unlimited)',
      cumulativeBuyVolumeUsd: 0,
      remainingBuyAllowanceUsd: null,
      canBuy: true,
      canSell: true,
      canTransferOut: true,
      canWithdraw: true,
      canDeposit: true,
      canReceiveTransfer: true,
    };
  }

  const cumulativeBuyVolumeUsd = await calculateUserCumulativeBuyVolume(supabase, userId);
  const remainingBuyAllowanceUsd = Math.max(
    0,
    Number((TIER_1_CUMULATIVE_BUY_LIMIT_USD - cumulativeBuyVolumeUsd).toFixed(2))
  );

  return {
    tier: 1,
    isTier2: false,
    tierLabel: `Tier 1 ($${remainingBuyAllowanceUsd.toLocaleString()} remaining of $1,000 USD Limit)`,
    cumulativeBuyVolumeUsd,
    remainingBuyAllowanceUsd,
    canBuy: remainingBuyAllowanceUsd > 0,
    canSell: false,
    canTransferOut: false,
    canWithdraw: false,
    canDeposit: true,
    canReceiveTransfer: true,
  };
}
