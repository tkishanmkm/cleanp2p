import { ethers } from 'ethers';
import type { CryptoCurrency, SupportedCrypto, Language } from './types';

export const APP_NAME = 'Wayones';

export const SUPPORTED_CRYPTOS: SupportedCrypto[] = [
  { name: 'USDT', chains: ["ERC20", "TRC20", "BEP20"] },
  { name: 'BTC', chains: ["BTC"] },
  { name: 'ETH', chains: ["ETH"] },
  { name: 'LTC', chains: ["LTC"] },
];

export const CHAINS: Record<CryptoCurrency, string[]> = {
  BTC: ['BTC'],
  ETH: ['ETH'],
  LTC: ['LTC'],
  USDT: ['ERC20', 'TRC20', 'BEP20'],
  BNB: [], // Kept for type consistency, but no longer a primary asset
  TRX: [], // Kept for type consistency, but no longer a primary asset
};

export const FIXED_WITHDRAWAL_FEES_USD: { [key: string]: number } = {
  'BTC': 4,
  'LTC': 4,
  'ETH': 4,
  'USDT-ERC20': 4,
  'USDT-TRC20': 2,
  'USDT-BEP20': 2,
};

export const LANGUAGES: Language[] = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'zh-CN', name: 'Simplified Chinese', nativeName: '\u7b80\u4f53\u4e2d\u6587' },
  { code: 'zh-TW', name: 'Traditional Chinese', nativeName: '\u7e41\u9ad4\u4e2d\u6587' },
  { code: 'pt-BR', name: 'Brazilian Portuguese', nativeName: 'Portugu\u00eas brasileiro' },
  { code: 'ko', name: 'Korean', nativeName: '\ud55c\uad6d\uc5b4' },
  { code: 'fr', name: 'French', nativeName: 'Fran\u00e7ais' },
  { code: 'es', name: 'Spanish', nativeName: 'Espa\u00f1ol' },
  { code: 'ru', name: 'Russian', nativeName: '\u0420\u0443\u0441\u0441\u043a\u0438\u0439' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Ti\u1ebfng Vi\u1ec7t' },
  { code: 'ar', name: 'Arabic', nativeName: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629' },
  { code: 'hi', name: 'Hindi', nativeName: '\u0939\u093f\u0928\u094d\u0926\u0940' },
];

// Admin identity and authentication credentials must be managed server-side via Supabase Auth.
// Never place administrator passwords or trusted identity checks in client-bundled constants.

export const SUPPORTED_LANGUAGE_CODES = LANGUAGES.map((language) => language.code);

export const SECURITY_QUESTIONS = [
    "What was your first pet's name?",
    "What is your mother's maiden name?",
    "What was the name of your elementary school?",
    "In what city were you born?",
    "What is your favorite book?",
];

export const BLOCK_LIMIT = 10000;

export const AD_TAGS = [
  "Instant release",
  "No receipt required",
  "No verification",
  "Invoice accepted",
];

export interface TokenConfig {
  contractAddress: string;
  decimals: number;
}

// Custodial payout/reconciliation uses canonical mainnet USDT contracts only.
// Testnet contract overrides from local development env files are intentionally ignored.
export const USDT_CONFIGS: Readonly<Record<string, TokenConfig>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, TokenConfig>, {
  TRC20: {
    contractAddress: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    decimals: 6,
  },
  ERC20: {
    contractAddress: '0xdAC17F958D2ee523a2206206994597C13D831ec7',
    decimals: 6,
  },
  BEP20: {
    contractAddress: '0x55d398326f99059fF775485246999027B3197955',
    decimals: 18,
  },
  }),
);

const USDT_NETWORK_ALIASES: Readonly<Record<string, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, string>, {
    ETH: 'ERC20',
    ETHEREUM: 'ERC20',
    ERC20: 'ERC20',
    BSC: 'BEP20',
    BINANCE: 'BEP20',
    BEP20: 'BEP20',
    TRON: 'TRC20',
    TRC20: 'TRC20',
  }),
);

export function getUsdtConfig(network: string): TokenConfig {
  const norm = network.toUpperCase().trim();
  const resolvedKey = Object.hasOwn(USDT_NETWORK_ALIASES, norm) ? USDT_NETWORK_ALIASES[norm] : norm;
  const config = Object.hasOwn(USDT_CONFIGS, resolvedKey) ? USDT_CONFIGS[resolvedKey] : undefined;
  if (!config) {
    throw new Error(`Unsupported network for USDT: ${network}. Supported networks are ERC20, TRC20, and BEP20.`);
  }

  let contractAddress = config.contractAddress.trim();
  if (contractAddress.startsWith('0x')) {
    try {
      contractAddress = ethers.getAddress(contractAddress.toLowerCase());
    } catch (_) {}
  }

  return {
    ...config,
    contractAddress,
  };
}
