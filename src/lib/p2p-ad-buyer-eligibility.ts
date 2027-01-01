import { getAuthoritativeAdminClient } from '@/lib/supabaseAdmin';
import { isTier2User } from '@/lib/kyc';

export interface P2PAdBuyerRequirements {
  type?: string | null;
  user_id?: string | null;
  require_verified_users?: boolean | null;
  require_full_name_verified?: boolean | null;
}

export interface BuyerKycProfile {
  full_name?: string | null;
  kyc_status?: string | null;
  is_verified?: boolean | null;
  id_verified?: boolean | null;
}

export type BuyerAdEligibility =
  | { allowed: true; buyerId: string }
  | {
      allowed: false;
      statusCode: 403 | 503;
      code: 'BUYER_PROFILE_UNAVAILABLE' | 'VERIFIED_FULL_NAME_REQUIRED' | 'KYC_VERIFICATION_REQUIRED';
      message: string;
    };

/** Mirrors initiate_trade_with_escrow: on BUY ads, the ad owner is the buyer. */
export function resolveP2PAdBuyerId(ad: P2PAdBuyerRequirements, callerId: string): string {
  const adType = String(ad.type || 'SELL').trim().toUpperCase();
  return adType === 'BUY' ? String(ad.user_id || '').trim() : callerId;
}

export function evaluateP2PAdBuyerEligibility(
  ad: P2PAdBuyerRequirements,
  profile: BuyerKycProfile | null,
): BuyerAdEligibility {
  const requiresVerified = ad.require_verified_users === true;
  const requiresVerifiedFullName = ad.require_full_name_verified === true;
  const buyerId = String(ad.user_id || '').trim();

  if (!requiresVerified && !requiresVerifiedFullName) {
    return { allowed: true, buyerId };
  }

  if (!profile) {
    return {
      allowed: false,
      statusCode: 403,
      code: requiresVerifiedFullName ? 'VERIFIED_FULL_NAME_REQUIRED' : 'KYC_VERIFICATION_REQUIRED',
      message: requiresVerifiedFullName
        ? 'This trade requires a verified full legal name on the buyer profile.'
        : 'This trade requires the buyer to complete identity (KYC) verification.',
    };
  }

  const tier2Verified = isTier2User(profile);

  if (requiresVerified && !tier2Verified) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'KYC_VERIFICATION_REQUIRED',
      message: 'This trade requires the buyer to complete identity (KYC) verification.',
    };
  }

  // A display name or unverified Auth metadata is not proof of a verified legal name.
  if (requiresVerifiedFullName && (!tier2Verified || !profile.full_name?.trim())) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'VERIFIED_FULL_NAME_REQUIRED',
      message: 'This trade requires a verified full legal name on the buyer profile.',
    };
  }

  return { allowed: true, buyerId };
}

export async function checkP2PAdBuyerEligibility(
  callerId: string,
  ad: P2PAdBuyerRequirements,
): Promise<BuyerAdEligibility> {
  if (ad.require_verified_users !== true && ad.require_full_name_verified !== true) {
    return { allowed: true, buyerId: resolveP2PAdBuyerId(ad, callerId) };
  }

  const buyerId = resolveP2PAdBuyerId(ad, callerId);
  if (!buyerId) {
    console.error('[P2P ad eligibility] Ad has no resolvable buyer identity.');
    return {
      allowed: false,
      statusCode: 503,
      code: 'BUYER_PROFILE_UNAVAILABLE',
      message: 'Unable to verify the buyer profile requirements. Please try again.',
    };
  }

  let profile: BuyerKycProfile | null = null;
  try {
    // A BUY ad's buyer is its owner, not the authenticated caller. The normal
    // caller-scoped RLS policy intentionally prevents reading another user's
    // profile, so this narrowly-scoped server-only lookup uses the authoritative
    // service-role client. Only eligibility is returned; no PII leaves this helper.
    const { data, error } = await getAuthoritativeAdminClient()
      .from('profiles')
      .select('full_name, kyc_status, is_verified, id_verified')
      .eq('id', buyerId)
      .maybeSingle();

    if (error) {
      console.error('[P2P ad eligibility] Buyer verification lookup failed:', error.code || 'UNKNOWN');
      return {
        allowed: false,
        statusCode: 503,
        code: 'BUYER_PROFILE_UNAVAILABLE',
        message: 'Unable to verify the buyer profile requirements. Please try again.',
      };
    }
    profile = data;
  } catch (error) {
    console.error('[P2P ad eligibility] Privileged buyer lookup unavailable:', error instanceof Error ? error.name : 'UNKNOWN');
    return {
      allowed: false,
      statusCode: 503,
      code: 'BUYER_PROFILE_UNAVAILABLE',
      message: 'Unable to verify the buyer profile requirements. Please try again.',
    };
  }

  const result = evaluateP2PAdBuyerEligibility(ad, profile);
  return result.allowed ? { allowed: true, buyerId } : result;
}
