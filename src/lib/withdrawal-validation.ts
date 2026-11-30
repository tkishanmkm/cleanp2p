import { ethers } from 'ethers';
import * as bitcoin from 'bitcoinjs-lib';
import { isValidTronAddress } from '@/lib/blockchain/tron';

// A deposit-enabled coin is not automatically eligible for custodial withdrawal.
export const SUPPORTED_WITHDRAWAL_ASSETS = ['USDT', 'ETH', 'BTC', 'LTC'] as const;

export type WithdrawalEligibilityResult =
  | { eligible: true }
  | { eligible: false; code: 'ACCOUNT_STATUS_UNAVAILABLE' | 'ACCOUNT_RESTRICTED' | 'KYC_REQUIRED'; statusCode: 403 | 503 };

export function normalizeWithdrawalNetwork(network: string): string {
  const norm = (network || '').toUpperCase().trim();
  switch (norm) {
    case 'TRON': return 'TRC20';
    case 'ETH':
    case 'ETHEREUM': return 'ERC20';
    case 'BSC':
    case 'BINANCE': return 'BEP20';
    case 'BITCOIN':
    case 'BITCOIN_MAINNET':
    case 'BTC_MAINNET': return 'BTC';
    case 'LITECOIN':
    case 'LTC_MAINNET': return 'LTC';
    default: return norm;
  }
}

export function getSupportedWithdrawalNetworks(asset: string): readonly string[] {
  switch ((asset || '').toUpperCase().trim()) {
    case 'USDT': return ['TRC20', 'ERC20', 'BEP20'];
    case 'ETH': return ['ERC20'];
    case 'BTC': return ['BTC'];
    case 'LTC': return ['LTC'];
    default: return [];
  }
}

export function isSupportedWithdrawalPair(asset: string, network: string): boolean {
  return getSupportedWithdrawalNetworks(asset).includes(normalizeWithdrawalNetwork(network));
}

export function getWithdrawalAmountDecimals(asset: string, network: string): number | null {
  const normalizedAsset = (asset || '').toUpperCase().trim();
  const normalizedNetwork = normalizeWithdrawalNetwork(network);
  if (!isSupportedWithdrawalPair(normalizedAsset, normalizedNetwork)) return null;
  if (normalizedAsset === 'BTC' || normalizedAsset === 'LTC') return 8;
  if (normalizedAsset === 'ETH' || (normalizedAsset === 'USDT' && normalizedNetwork === 'BEP20')) return 18;
  return 6;
}

export function validateWithdrawalDestination(
  address: string,
  network: string,
): { valid: boolean; formatted: string; error?: string } {
  const clean = (typeof address === 'string' ? address : '').trim();
  const normNet = normalizeWithdrawalNetwork(network);

  if (!clean || clean.length < 10 || clean.length > 180) {
    return { valid: false, formatted: clean, error: 'Destination address length is invalid' };
  }

  if (normNet === 'TRC20') {
    if (!isValidTronAddress(clean)) {
      return { valid: false, formatted: clean, error: 'Invalid TRON TRC-20 destination address format' };
    }
    return { valid: true, formatted: clean };
  }

  if (normNet === 'ERC20' || normNet === 'BEP20') {
    if (!ethers.isAddress(clean)) {
      return { valid: false, formatted: clean, error: 'Invalid EVM destination address format' };
    }
    try {
      return { valid: true, formatted: ethers.getAddress(clean) };
    } catch {
      return { valid: false, formatted: clean, error: 'Invalid EVM address checksum' };
    }
  }

  if (normNet === 'BTC' || normNet === 'LTC') {
    const selectedNetwork: bitcoin.Network = normNet === 'BTC'
      ? bitcoin.networks.bitcoin
      : {
          messagePrefix: '\\x19Litecoin Signed Message:\\n',
          bech32: 'ltc',
          bip32: { public: 0x019da462, private: 0x019d9cfe },
          pubKeyHash: 0x30,
          scriptHash: 0x32,
          wif: 0xb0,
        };
    try {
      bitcoin.address.toOutputScript(clean, selectedNetwork);
      return { valid: true, formatted: clean };
    } catch {
      return { valid: false, formatted: clean, error: 'Invalid Bitcoin/Litecoin destination address format' };
    }
  }

  return { valid: false, formatted: clean, error: `Unsupported network for destination validation: ${network}` };
}

export function compareExactDecimalStrings(left: string, right: string, scale = 18): -1 | 0 | 1 | null {
  if (!Number.isSafeInteger(scale) || scale < 0 || scale > 18) return null;

  const toScaled = (value: string): bigint | null => {
    if (typeof value !== 'string' || value !== value.trim() || value.length === 0) return null;
    const parts = value.split('.');
    if (parts.length > 2) return null;
    const whole = parts[0];
    const fraction = parts.length === 2 ? parts[1] : '';
    if (!whole || (whole.length > 1 && whole[0] === '0') || fraction.length > scale) return null;

    const digitsOnly = (part: string) => {
      for (let index = 0; index < part.length; index += 1) {
        const code = part.charCodeAt(index);
        if (code < 48 || code > 57) return false;
      }
      return part.length > 0;
    };

    if (!digitsOnly(whole) || (parts.length === 2 && !digitsOnly(fraction))) return null;
    try {
      return BigInt(whole + fraction.padEnd(scale, '0'));
    } catch {
      return null;
    }
  };

  const a = toScaled(left);
  const b = toScaled(right);
  if (a === null || b === null) return null;
  return a < b ? -1 : a > b ? 1 : 0;
}

const BLOCKED_PROFILE_STATUSES = new Set([
  'banned', 'restricted', 'suspended', 'on_hold', 'hold', 'frozen',
  'deleted', 'deletion_pending', 'blocked', 'inactive', 'closed',
]);
const BLOCKED_ACCOUNT_STATUSES = new Set([
  'BANNED', 'RESTRICTED', 'SUSPENDED', 'ON_HOLD', 'HOLD', 'FROZEN',
  'BLOCKED', 'DELETION_PENDING', 'DELETED', 'CLOSED', 'INACTIVE',
]);

/** Authoritative policy shared by the withdrawal service and its contract tests. */
export function evaluateWithdrawalAccountEligibility(profile: Record<string, unknown> | null | undefined): WithdrawalEligibilityResult {
  if (!profile || typeof profile !== 'object') {
    return { eligible: false, code: 'ACCOUNT_STATUS_UNAVAILABLE', statusCode: 503 };
  }

  const profileStatus = String(profile.status || '').trim().toLowerCase();
  const accountStatus = String(profile.account_status || '').trim().toUpperCase();
  if (!profileStatus && !accountStatus) {
    return { eligible: false, code: 'ACCOUNT_STATUS_UNAVAILABLE', statusCode: 503 };
  }

  const blocked =
    profile.is_banned === true ||
    profile.is_restricted === true ||
    profile.is_suspended === true ||
    profile.is_on_hold === true ||
    profile.is_withdrawal_locked === true ||
    profile.is_emergency_frozen === true ||
    profile.is_minor_restricted === true ||
    profile.withdrawals_disabled === true ||
    BLOCKED_PROFILE_STATUSES.has(profileStatus) ||
    BLOCKED_ACCOUNT_STATUSES.has(accountStatus) ||
    (profileStatus !== '' && profileStatus !== 'active') ||
    (accountStatus !== '' && accountStatus !== 'ACTIVE');

  if (blocked) {
    return { eligible: false, code: 'ACCOUNT_RESTRICTED', statusCode: 403 };
  }

  if (profile.is_kyc_locked === true) {
    return { eligible: false, code: 'KYC_REQUIRED', statusCode: 403 };
  }

  const kycStatus = String(profile.kyc_status || '').trim().toLowerCase();
  if (kycStatus !== 'approved' && kycStatus !== 'verified') {
    return { eligible: false, code: 'KYC_REQUIRED', statusCode: 403 };
  }

  return { eligible: true };
}
