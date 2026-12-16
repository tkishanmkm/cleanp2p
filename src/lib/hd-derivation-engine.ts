import 'server-only';

import crypto from 'crypto';
import { HDKey } from '@scure/bip32';
import * as bip39 from '@scure/bip39';
import { requireDepositMnemonic, validateWalletDerivationIndex } from '@/lib/crypto/mnemonic-validation';
import {
  deriveAllDepositAddressesFromXpubs,
  fingerprintDepositAccountXpubs,
  type DepositAccountXpubFingerprints,
  type DepositAccountXpubs,
} from '@/lib/crypto/hd-derivation';
export { isValidDepositMnemonic, validateWalletDerivationIndex } from '@/lib/crypto/mnemonic-validation';
import { bech32 } from 'bech32';
import { ethers } from 'ethers';
import bs58 from 'bs58';
import { networks } from 'bitcoinjs-lib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServiceClient } from '@/lib/supabase/service-role';
import { resolvePublicXpubDerivationMode } from '@/lib/crypto/public-xpub-mode';
import { isProductionFundsMovementReleased } from '@/lib/security/production-funds-readiness';

// ============================================================================
// Network Definitions (Mainnet)
// ============================================================================

export const BTC_NETWORK = networks.bitcoin; // NOT networks.testnet
export const LTC_NETWORK = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc', // Mainnet prefix: ltc1q (Testnet uses tltc)
  bip32: {
    public: 0x0488b21e,
    private: 0x0488ade4,
  },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wsdl: 0x80,
};

// ============================================================================
// Types & Derivation Paths
// Database enum chain_network: 'ethereum' | 'arbitrum' | 'base' | 'polygon' | 'bitcoin' | 'ERC20' | 'BEP20' | 'TRC20'
// ============================================================================

export type ChainNetwork =
  | 'ETH'
  | 'BTC'
  | 'LTC'
  | 'ERC20'
  | 'BEP20'
  | 'TRC20'
  | 'ethereum'
  | 'arbitrum'
  | 'base'
  | 'polygon'
  | 'bitcoin';

export type SupportedAssetSymbol = 'BTC' | 'ETH' | 'LTC' | 'USDT';
export type SupportedChain = 'ETH' | 'BTC' | 'LTC' | 'ERC20' | 'BEP20' | 'TRC20' | 'ethereum' | 'bitcoin';
export type SupportedNetwork = 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'TRC20' | 'ethereum' | 'bitcoin';

export function normalizeDepositNetwork(network: string): string {
  const norm = (network || '').toUpperCase().trim();
  switch (norm) {
    case 'BTC':
    case 'BITCOIN':
      return 'BTC';
    case 'LTC':
    case 'LITECOIN':
      return 'LTC';
    case 'ETH':
    case 'ETHEREUM':
    case 'MAINNET':
      return 'ETH';
    case 'ERC20':
    case 'USDT_ERC20':
      return 'ERC20';
    case 'BEP20':
    case 'BSC':
    case 'BINANCE':
    case 'USDT_BEP20':
      return 'BEP20';
    case 'TRC20':
    case 'TRON':
    case 'USDT_TRC20':
      return 'TRC20';
    default:
      return norm;
  }
}

export interface CryptoDepositAddresses {
  BTC: string;
  ETH: string;
  LTC: string;
  USDT_ERC20: string;
  USDT_BEP20: string;
  USDT_TRC20: string;
}

export interface UserDepositAddressesRecord {
  user_id: string;
  asset_symbol: SupportedAssetSymbol;
  chain: SupportedChain;
  network: SupportedNetwork;
  asset_code: string;
  network_code: string;
  address: string;
  derivation_path: string;
}

export interface UserProfileRecord {
  id: string;
  username?: string;
  display_name?: string;
  wallet_index?: number;
  evm_deposit_address?: string | null;
  tron_deposit_address?: string | null;
  btc_deposit_address?: string | null;
  ltc_deposit_address?: string | null;
  [key: string]: any;
}

export interface UserDepositAddressesResult {
  userId: string;
  walletIndex: number;
  addresses: CryptoDepositAddresses;
  records: UserDepositAddressesRecord[];
  profile?: UserProfileRecord | null;
  metadata: {
    btcDerivationPath: string;
    ethDerivationPath: string;
    ltcDerivationPath: string;
    tronDerivationPath: string;
    evmAddressReusedFor: string[];
    allowedChainNetworks: string[];
    derivedAt: string;
  };
}

export function getChainEnum(network: string): SupportedChain {
  const norm = normalizeDepositNetwork(network);
  switch (norm) {
    case 'TRC20':
      return 'TRC20';
    case 'BTC':
      return 'BTC';
    case 'LTC':
      return 'LTC';
    case 'BEP20':
      return 'BEP20';
    case 'ERC20':
      return 'ERC20';
    case 'ETH':
    default:
      return 'ETH';
  }
}

export function buildDepositAddressRow(
  userId: string,
  assetSymbol: SupportedAssetSymbol,
  network: SupportedNetwork,
  address: string,
  derivationPath: string
): UserDepositAddressesRecord {
  const normNet = normalizeDepositNetwork(network) as SupportedNetwork;
  return {
    user_id: userId,
    asset_symbol: assetSymbol,
    chain: getChainEnum(normNet),
    network: normNet,
    asset_code: assetSymbol,
    network_code: normNet,
    address: address,
    derivation_path: derivationPath,
  };
}

export const BIP_PATHS = {
  BTC: "m/84'/0'/0'/0",     // Native SegWit Mainnet (BIP84)
  ETH: "m/44'/60'/0'/0",     // EVM (ETH, USDT ERC-20, USDT BEP-20)
  LTC: "m/84'/2'/0'/0",      // Native SegWit Litecoin (BIP84)
  TRON: "m/44'/195'/0'/0",   // TRON / USDT TRC-20 (BIP44)
};

// ============================================================================
// Supabase Admin Client
// ============================================================================

export function getAdminClient(): SupabaseClient {
  return getSupabaseServiceClient();
}

// ============================================================================
// HD Derivation Core
// ============================================================================

/**
 * Public xpub mode is opt-in and remains disabled by default. Enable only after
 * all four account xpubs are verified against existing customer address records
 * at multiple known wallet indices. The xpub mode never reads the master mnemonic.
 */
function isPublicXpubDerivationEnabled(): boolean {
  // Production web/API runtimes must never derive deposit addresses from the
  // master mnemonic. The dedicated sweep worker has its own isolated signing
  // path; this module provisions public deposit addresses only.
  return resolvePublicXpubDerivationMode(
    process.env.NODE_ENV,
    process.env.PUBLIC_XPUB_DERIVATION_ENABLED,
  );
}

function getConfiguredDepositAccountXpubs(): DepositAccountXpubs {
  return {
    evm: process.env.EVM_XPUB?.trim() || '',
    btc: process.env.BTC_XPUB?.trim() || '',
    tron: process.env.TRON_XPUB?.trim() || '',
    ltc: process.env.LTC_XPUB?.trim() || '',
  };
}

/** Provisioning is an independent, default-off production control. */
export function isDepositAddressProvisioningEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    isProductionFundsMovementReleased(env) &&
    env.WAYONES_ENABLE_DEPOSIT_ADDRESS_PROVISIONING?.trim().toLowerCase() === 'true'
  );
}

function fingerprintAccountNode(account: HDKey): string {
  const fingerprint = account.fingerprint;
  if (!Number.isInteger(fingerprint) || fingerprint < 0 || fingerprint > 0xffffffff) {
    throw new Error('Account xpub fingerprint is invalid');
  }
  return (fingerprint >>> 0).toString(16).padStart(8, '0');
}

async function getDepositAccountXpubFingerprints(): Promise<DepositAccountXpubFingerprints> {
  if (isPublicXpubDerivationEnabled()) {
    return fingerprintDepositAccountXpubs(getConfiguredDepositAccountXpubs());
  }

  const master = await getMasterHDKey();
  try {
    const fingerprintAtPath = (path: string): string => {
      const account = master.derive(path);
      try {
        return fingerprintAccountNode(account);
      } finally {
        account.wipePrivateData();
      }
    };

    return {
      evm: fingerprintAtPath("m/44'/60'/0'"),
      btc: fingerprintAtPath("m/84'/0'/0'"),
      tron: fingerprintAtPath("m/44'/195'/0'"),
      ltc: fingerprintAtPath("m/84'/2'/0'"),
    };
  } finally {
    master.wipePrivateData?.();
  }
}

/**
 * Derives master HDKey root from a checksum-validated Vault mnemonic.
 * The mnemonic path is unavailable when public-only derivation mode is enabled.
 * Private keys/mnemonics are never cached across runs when using Vault retrieval.
 */
export async function getMasterHDKey(): Promise<HDKey> {
  if (isPublicXpubDerivationEnabled()) {
    throw new Error('Master mnemonic derivation is disabled while PUBLIC_XPUB_DERIVATION_ENABLED is true');
  }

  const mnemonic = await requireDepositMnemonic();
  const seed: Uint8Array = await bip39.mnemonicToSeed(mnemonic);
  try {
    return HDKey.fromMasterSeed(seed);
  } finally {
    // HDKey derives and retains its own key material; clear the temporary BIP-39 seed buffer.
    seed.fill(0);
  }
}

/**
 * Derives Bitcoin Native SegWit address (BIP84: m/84'/0'/0'/0/i -> bc1q... for Mainnet).
 */
export function deriveBitcoinNativeSegwitAddress(
  masterKey: HDKey,
  index: number
): string {
  validateWalletDerivationIndex(index);
  const child = masterKey.derive(`${BIP_PATHS.BTC}/${index}`);
  try {
    if (!child.publicKey) throw new Error('No public key generated for BTC child');

    const sha256 = crypto.createHash('sha256').update(child.publicKey).digest();
    const hash160 = crypto.createHash('ripemd160').update(sha256).digest();
    const words = bech32.toWords(hash160);
    words.unshift(0x00);
    return bech32.encode(BTC_NETWORK.bech32, words);
  } finally {
    child.wipePrivateData();
  }
}

/**
 * Derives EVM address (BIP44: m/44'/60'/0'/0/i -> 0x...).
 * Reused for ETH, USDT ERC-20, and USDT BEP-20.
 */
export function deriveEvmAddress(masterKey: HDKey, index: number): string {
  validateWalletDerivationIndex(index);
  const child = masterKey.derive(`${BIP_PATHS.ETH}/${index}`);
  try {
    if (!child.publicKey) throw new Error('No public key generated for EVM child');

    const uncompressedHex = ethers.SigningKey.computePublicKey(child.publicKey, false);
    const pubBytes = Buffer.from(uncompressedHex.slice(4), 'hex');
    const addressHash = ethers.keccak256(pubBytes);
    return ethers.getAddress(`0x${addressHash.slice(-40)}`);
  } finally {
    child.wipePrivateData();
  }
}

/**
 * Derives Litecoin Native SegWit address (BIP84: m/84'/2'/0'/0/i -> ltc1q...).
 */
export function deriveLitecoinNativeSegwitAddress(masterKey: HDKey, index: number): string {
  validateWalletDerivationIndex(index);
  const child = masterKey.derive(`${BIP_PATHS.LTC}/${index}`);
  try {
    if (!child.publicKey) throw new Error('No public key generated for LTC child');

    const sha256 = crypto.createHash('sha256').update(child.publicKey).digest();
    const hash160 = crypto.createHash('ripemd160').update(sha256).digest();
    const words = bech32.toWords(hash160);
    words.unshift(0x00);
    return bech32.encode(LTC_NETWORK.bech32, words);
  } finally {
    child.wipePrivateData();
  }
}

/**
 * Derives TRON address (BIP44: m/44'/195'/0'/0/i -> Base58 T...).
 * Used for TRX and USDT TRC-20.
 */
export function deriveTronAddress(masterKey: HDKey, index: number): string {
  validateWalletDerivationIndex(index);
  const child = masterKey.derive(`${BIP_PATHS.TRON}/${index}`);
  try {
    if (!child.publicKey) throw new Error('No public key generated for TRON child');

    const uncompressedHex = ethers.SigningKey.computePublicKey(child.publicKey, false);
    const pubBytes = Buffer.from(uncompressedHex.slice(4), 'hex');
    const addressHash = ethers.keccak256(pubBytes);
    const tronRawAddress = Buffer.concat([
      Buffer.from([0x41]),
      Buffer.from(addressHash.slice(-40), 'hex'),
    ]);

    const hash1 = crypto.createHash('sha256').update(tronRawAddress).digest();
    const hash2 = crypto.createHash('sha256').update(hash1).digest();
    return bs58.encode(Buffer.concat([tronRawAddress, hash2.subarray(0, 4)]));
  } finally {
    child.wipePrivateData();
  }
}

/**
 * Derives all 6 crypto deposit addresses for a specific integer index.
 */
export async function deriveAllAddressesAsync(walletIndex: number): Promise<CryptoDepositAddresses> {
  validateWalletDerivationIndex(walletIndex);

  if (isPublicXpubDerivationEnabled()) {
    return deriveAllDepositAddressesFromXpubs(
      getConfiguredDepositAccountXpubs(),
      walletIndex,
    );
  }

  const masterKey = await getMasterHDKey();
  try {
    const btc = deriveBitcoinNativeSegwitAddress(masterKey, walletIndex);
    const evm = deriveEvmAddress(masterKey, walletIndex);
    const ltc = deriveLitecoinNativeSegwitAddress(masterKey, walletIndex);
    const tron = deriveTronAddress(masterKey, walletIndex);

    return {
      BTC: btc,
      ETH: evm,
      LTC: ltc,
      USDT_ERC20: evm,
      USDT_BEP20: evm,
      USDT_TRC20: tron,
    };
  } finally {
    masterKey.wipePrivateData?.();
  }
}

/**
 * Asynchronous address derivation helper (Vault-backed when xpub mode is disabled).
 */
export async function deriveAllAddresses(walletIndex: number): Promise<CryptoDepositAddresses> {
  return deriveAllAddressesAsync(walletIndex);
}

// ============================================================================
// Supabase Sync & Persistence Engine
// ============================================================================

/**
 * Derives six asset/network views from four physical HD addresses and invokes the
 * idempotent database provisioning RPC. The current database contract persists
 * four chain-specific wallet rows, three canonical address rows (BTC, ETH/EVM,
 * TRON), four legacy address rows (BTC, ETH, USDT/TRC20, LTC), and profile mirrors.
 * ETH, USDT/ERC20, and USDT/BEP20 intentionally share one EVM address; the returned
 * `records` are UI/network views, not a one-to-one dump of canonical DB rows.
 */
export async function getOrDeriveUserDepositAddresses(
  userId: string
): Promise<UserDepositAddressesResult> {
  if (!isDepositAddressProvisioningEnabled()) {
    throw new Error('DEPOSIT_ADDRESS_PROVISIONING_DISABLED');
  }

  const supabase = getAdminClient();

  // 1. Fetch user profile
  const { data: profileData, error: profileErr } = await supabase
    .from('profiles')
    .select('id, username, display_name, wallet_index')
    .eq('id', userId)
    .maybeSingle();

  if (profileErr || !profileData) {
    throw new Error(`User profile not found for user ${userId}`);
  }

  const profile: UserProfileRecord = profileData;

  // 2. Resolve wallet_index (Fail-closed if missing or invalid)
  const walletIndex = profile.wallet_index;
  if (
    typeof walletIndex !== 'number' ||
    !Number.isSafeInteger(walletIndex) ||
    walletIndex <= 0 ||
    walletIndex > 0x7fffffff
  ) {
    throw new Error(`Fail-closed: User profile ${userId} has no valid positive BIP-32 wallet_index. Address derivation cannot proceed.`);
  }

  // 3. Derive authoritative addresses for this walletIndex
  const addresses = await deriveAllAddressesAsync(walletIndex);

  // 4. Bind each persisted address to the standard BIP-32 fingerprint of
  // its account-level public key. Production uses public xpubs only.
  const xpubFingerprints = await getDepositAccountXpubFingerprints();

  // 5. Execute canonical atomic provisioning via the fingerprint-aware RPC.
  const { data: rpcData, error: rpcError } = await supabase.rpc('provision_user_wallets_atomic', {
    p_user_id: userId,
    p_wallet_index: walletIndex,
    p_evm_address: addresses.ETH,
    p_tron_address: addresses.USDT_TRC20,
    p_btc_address: addresses.BTC,
    p_ltc_address: addresses.LTC,
    p_evm_xpub_fingerprint: xpubFingerprints.evm,
    p_tron_xpub_fingerprint: xpubFingerprints.tron,
    p_btc_xpub_fingerprint: xpubFingerprints.btc,
    p_ltc_xpub_fingerprint: xpubFingerprints.ltc,
  });

  if (rpcError) {
    throw new Error(`Atomic provisioning RPC failed: ${rpcError.message}`);
  }

  let rpcResult: unknown = rpcData;
  if (typeof rpcResult === 'string') {
    try {
      rpcResult = JSON.parse(rpcResult);
    } catch {
      throw new Error('Atomic provisioning RPC returned invalid JSON.');
    }
  }

  if (!rpcResult || typeof rpcResult !== 'object' || Array.isArray(rpcResult)) {
    throw new Error('Atomic provisioning RPC returned no verifiable result.');
  }

  const provisioned = rpcResult as Record<string, unknown>;
  const persistedAddresses = provisioned.addresses as Record<string, unknown> | null;
  const persistedWallets = provisioned.wallets as Record<string, unknown> | null;
  const requiredWalletIds = ['evm_wallet_id', 'tron_wallet_id', 'btc_wallet_id', 'ltc_wallet_id'];

  if (
    provisioned.success !== true ||
    provisioned.user_id !== userId ||
    Number(provisioned.wallet_index) !== walletIndex ||
    !persistedAddresses ||
    persistedAddresses.evm !== addresses.ETH ||
    persistedAddresses.tron !== addresses.USDT_TRC20 ||
    persistedAddresses.btc !== addresses.BTC ||
    persistedAddresses.ltc !== addresses.LTC ||
    !persistedWallets ||
    !requiredWalletIds.every((key) => typeof persistedWallets[key] === 'string' && (persistedWallets[key] as string).trim().length > 0)
  ) {
    throw new Error('Atomic provisioning RPC result did not match the requested user, index, wallet IDs, and derived addresses.');
  }

  // 5. Build raw asset records for caller response
  const rawAssets: Array<{
    symbol: SupportedAssetSymbol;
    network: SupportedNetwork;
    address: string;
    path: string;
  }> = [
    {
      symbol: 'BTC',
      network: 'BTC',
      address: addresses.BTC,
      path: `${BIP_PATHS.BTC}/${walletIndex}`,
    },
    {
      symbol: 'ETH',
      network: 'ETH',
      address: addresses.ETH,
      path: `${BIP_PATHS.ETH}/${walletIndex}`,
    },
    {
      symbol: 'LTC',
      network: 'LTC',
      address: addresses.LTC,
      path: `${BIP_PATHS.LTC}/${walletIndex}`,
    },
    {
      symbol: 'USDT',
      network: 'ERC20',
      address: addresses.USDT_ERC20,
      path: `${BIP_PATHS.ETH}/${walletIndex}`,
    },
    {
      symbol: 'USDT',
      network: 'BEP20',
      address: addresses.USDT_BEP20,
      path: `${BIP_PATHS.ETH}/${walletIndex}`,
    },
    {
      symbol: 'USDT',
      network: 'TRC20',
      address: addresses.USDT_TRC20,
      path: `${BIP_PATHS.TRON}/${walletIndex}`,
    },
  ];

  const records: UserDepositAddressesRecord[] = rawAssets.map((asset) => ({
    user_id: userId,
    asset_symbol: asset.symbol,
    chain: getChainEnum(asset.network),
    network: asset.network,
    asset_code: asset.symbol,
    network_code: asset.network,
    address: asset.address,
    derivation_path: asset.path,
  }));

  return {
    userId,
    walletIndex,
    addresses,
    records,
    profile,
    metadata: {
      btcDerivationPath: `${BIP_PATHS.BTC}/${walletIndex}`,
      ethDerivationPath: `${BIP_PATHS.ETH}/${walletIndex}`,
      ltcDerivationPath: `${BIP_PATHS.LTC}/${walletIndex}`,
      tronDerivationPath: `${BIP_PATHS.TRON}/${walletIndex}`,
      evmAddressReusedFor: ['ETH', 'USDT_ERC20', 'USDT_BEP20'],
      allowedChainNetworks: ['BTC', 'LTC', 'ETH', 'ERC20', 'BEP20', 'TRC20'],
      derivedAt: new Date().toISOString(),
    },
  };
}
