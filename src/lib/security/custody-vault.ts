import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import * as bitcoin from 'bitcoinjs-lib';
import { ECPairFactory } from 'ecpair';
import { ethers } from 'ethers';
import * as ecc from 'tiny-secp256k1';
import { TronWeb } from 'tronweb';
import { normalizeAndValidateDepositMnemonic } from '@/lib/crypto/mnemonic-validation';
import { getSupabaseServiceClient, hasSupabaseServiceConfig } from '@/lib/supabase/service-role';

bitcoin.initEccLib(ecc);
const ECPair = ECPairFactory(ecc);

export const CUSTODY_VAULT_SECRET_NAMES = [
  'wayones_deposit_hd_mnemonic',
  'wayones_evm_hot_wallet_private_key',
  'wayones_tron_hot_wallet_private_key',
  'wayones_btc_hot_wallet_private_key',
  'wayones_ltc_hot_wallet_private_key',
  'wayones_evm_hot_wallet_address',
  'wayones_tron_hot_wallet_address',
  'wayones_btc_hot_wallet_address',
  'wayones_ltc_hot_wallet_address',
  'wayones_tron_api_key',
] as const;

export type CustodyVaultSecretName = (typeof CUSTODY_VAULT_SECRET_NAMES)[number];

const ALLOWED_CUSTODY_SECRET_NAMES = new Set<string>(CUSTODY_VAULT_SECRET_NAMES);

// Supabase Vault encrypts secrets at rest, but this application currently has
// to receive decrypted signing material in process memory. Until a remote
// non-exportable signer is integrated, production must never release these
// seeds/private keys to a Node.js or worker process.
const EXPORTABLE_SIGNER_SECRET_NAMES = new Set<CustodyVaultSecretName>([
  'wayones_deposit_hd_mnemonic',
  'wayones_evm_hot_wallet_private_key',
  'wayones_tron_hot_wallet_private_key',
  'wayones_btc_hot_wallet_private_key',
  'wayones_ltc_hot_wallet_private_key',
]);

function assertProductionRemoteSignerRequired(secretName: CustodyVaultSecretName): void {
  // Never allow decrypted mnemonic/private-key material into a production process.
  // This remains true even after the remote signer capability is released: the
  // legacy Vault secrets are not a supported production fallback.
  if (process.env.NODE_ENV === 'production' && EXPORTABLE_SIGNER_SECRET_NAMES.has(secretName)) {
    throw new Error(
      'CUSTODY_REMOTE_SIGNER_REQUIRED:' + secretName + ':NON_EXPORTABLE_SIGNER_NOT_CONFIGURED'
    );
  }
}

const CANONICAL_DEV_ENV_BY_SECRET: Readonly<Record<CustodyVaultSecretName, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<CustodyVaultSecretName, string>, {
    wayones_deposit_hd_mnemonic: 'DEPOSIT_HD_MNEMONIC',
    wayones_evm_hot_wallet_private_key: 'EVM_HOT_WALLET_PRIVATE_KEY',
    wayones_tron_hot_wallet_private_key: 'TRON_HOT_WALLET_PRIVATE_KEY',
    wayones_btc_hot_wallet_private_key: 'BTC_HOT_WALLET_PRIVATE_KEY',
    wayones_ltc_hot_wallet_private_key: 'LTC_HOT_WALLET_PRIVATE_KEY',
    wayones_evm_hot_wallet_address: 'EVM_HOT_WALLET_ADDRESS',
    wayones_tron_hot_wallet_address: 'TRON_HOT_WALLET_ADDRESS',
    wayones_btc_hot_wallet_address: 'BTC_HOT_WALLET_ADDRESS',
    wayones_ltc_hot_wallet_address: 'LTC_HOT_WALLET_ADDRESS',
    wayones_tron_api_key: 'TRON_GRID_API_KEY',
  }),
);

export const LITECOIN_MAINNET_NETWORK: bitcoin.Network = {
  messagePrefix: '\x19Litecoin Signed Message:\n',
  bech32: 'ltc',
  bip32: { public: 0x019da462, private: 0x019d9cfe },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif: 0xb0,
};

export interface CustodyVaultReadOptions {
  client?: Pick<SupabaseClient, 'rpc'>;
}

function assertServerOnlyRuntime(): void {
  if (typeof window !== 'undefined') {
    throw new Error('CUSTODY_VAULT_SERVER_ONLY: Custody secrets cannot be accessed in browser code.');
  }
}

export function assertAllowlistedCustodySecretName(
  secretName: string
): asserts secretName is CustodyVaultSecretName {
  if (typeof secretName !== 'string' || !ALLOWED_CUSTODY_SECRET_NAMES.has(secretName)) {
    throw new Error('CUSTODY_VAULT_ALLOWLIST_DENIED: Requested Vault secret is not permitted.');
  }
}

function isMissingCustodySecretRpcError(error: { code?: string | null; message?: string | null } | null): boolean {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  const message = String(error.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    message.includes('get_wallet_custody_vault_secret') &&
      (message.includes('could not find') || message.includes('does not exist'))
  );
}

async function readSecretFromVaultOrTestEnv(
  secretName: CustodyVaultSecretName,
  options?: CustodyVaultReadOptions
): Promise<string | null> {
  assertServerOnlyRuntime();
  assertAllowlistedCustodySecretName(secretName);
  assertProductionRemoteSignerRequired(secretName);

  const injectedClient = options?.client;
  const useSupabaseVault = Boolean(injectedClient) || hasSupabaseServiceConfig();

  if (useSupabaseVault) {
    const rpcClient = injectedClient || getSupabaseServiceClient();
    const { data, error } = await rpcClient.rpc('get_wallet_custody_vault_secret', {
      p_secret_name: secretName,
    });

    if (error) {
      // Production already deploys public.get_wallet_tron_provider_api_key(); use it
      // only for wayones_tron_api_key if the newer allowlisted custody RPC is absent.
      if (secretName === 'wayones_tron_api_key' && isMissingCustodySecretRpcError(error)) {
        const legacyTronKey = await rpcClient.rpc('get_wallet_tron_provider_api_key', {});
        if (legacyTronKey.error) {
          throw new Error(
            `CUSTODY_VAULT_RPC_ERROR:${secretName}:${String(legacyTronKey.error.code || 'UNAVAILABLE')}`
          );
        }
        if (typeof legacyTronKey.data === 'string' && legacyTronKey.data.trim().length > 0) {
          return legacyTronKey.data.trim();
        }
        return null;
      }

      throw new Error(
        `CUSTODY_VAULT_RPC_ERROR:${secretName}:${String(error.code || 'UNAVAILABLE')}`
      );
    }

    if (data === null || data === undefined) {
      return null;
    }
    if (typeof data !== 'string') {
      throw new Error(`CUSTODY_VAULT_SECRET_INVALID_TYPE:${secretName}`);
    }
    const trimmed = data.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      `CUSTODY_VAULT_UNCONFIGURED_IN_PRODUCTION:${secretName}:SUPABASE_SERVICE_ROLE_KEY_REQUIRED`
    );
  }

  // Non-production offline tests without Supabase service credentials may bind
  // strictly canonical environment variables; legacy/conflicting aliases are never read.
  const envName = Object.hasOwn(CANONICAL_DEV_ENV_BY_SECRET, secretName)
    ? CANONICAL_DEV_ENV_BY_SECRET[secretName]
    : undefined;
  if (!envName) return null;
  const raw = process.env[envName];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function getOptionalCustodyVaultSecret(
  secretName: CustodyVaultSecretName,
  options?: CustodyVaultReadOptions
): Promise<string | null> {
  return readSecretFromVaultOrTestEnv(secretName, options);
}

export async function requireCustodyVaultSecret(
  secretName: CustodyVaultSecretName,
  options?: CustodyVaultReadOptions
): Promise<string> {
  const value = await readSecretFromVaultOrTestEnv(secretName, options);
  if (!value) {
    throw new Error(`CUSTODY_VAULT_SECRET_MISSING:${secretName}`);
  }
  return value;
}

export async function getDepositHdMnemonic(
  options?: CustodyVaultReadOptions
): Promise<string> {
  const raw = await requireCustodyVaultSecret('wayones_deposit_hd_mnemonic', options);
  try {
    return normalizeAndValidateDepositMnemonic(raw);
  } catch {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_deposit_hd_mnemonic');
  }
}

export async function getEvmHotWalletAddress(
  options?: CustodyVaultReadOptions
): Promise<string> {
  const rawAddress = await requireCustodyVaultSecret('wayones_evm_hot_wallet_address', options);
  if (!ethers.isAddress(rawAddress)) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_evm_hot_wallet_address');
  }
  const checksummed = ethers.getAddress(rawAddress);
  if (checksummed === ethers.ZeroAddress) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_evm_hot_wallet_address');
  }
  return checksummed;
}

export async function getEvmHotWalletCredentials(
  options?: CustodyVaultReadOptions
): Promise<{ address: string; privateKey: string }> {
  const address = await getEvmHotWalletAddress(options);
  const rawKey = await requireCustodyVaultSecret('wayones_evm_hot_wallet_private_key', options);

  const normalizedKey = rawKey.startsWith('0x') ? rawKey : `0x${rawKey}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_evm_hot_wallet_private_key');
  }

  let derivedAddress: string;
  try {
    derivedAddress = new ethers.Wallet(normalizedKey).address;
  } catch {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_evm_hot_wallet_private_key');
  }

  if (derivedAddress.toLowerCase() !== address.toLowerCase()) {
    throw new Error('EVM_HOT_WALLET_KEY_ADDRESS_MISMATCH');
  }

  return { address, privateKey: normalizedKey };
}

export async function getTronHotWalletAddress(
  options?: CustodyVaultReadOptions
): Promise<string> {
  const rawAddress = await requireCustodyVaultSecret('wayones_tron_hot_wallet_address', options);
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(rawAddress) || !TronWeb.isAddress(rawAddress)) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_tron_hot_wallet_address');
  }
  return rawAddress;
}

export async function getTronHotWalletCredentials(
  options?: CustodyVaultReadOptions
): Promise<{ address: string; privateKey: string }> {
  const address = await getTronHotWalletAddress(options);
  const rawKey = await requireCustodyVaultSecret('wayones_tron_hot_wallet_private_key', options);

  const normalizedKey = rawKey.replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{64}$/.test(normalizedKey)) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_tron_hot_wallet_private_key');
  }

  const derivedAddress = TronWeb.address.fromPrivateKey(normalizedKey);
  if (typeof derivedAddress !== 'string' || derivedAddress !== address) {
    throw new Error('TRON_HOT_WALLET_KEY_ADDRESS_MISMATCH');
  }

  return { address, privateKey: normalizedKey };
}

export async function getUtxoHotWalletAddress(
  network: 'BTC' | 'LTC',
  options?: CustodyVaultReadOptions
): Promise<string> {
  const secretName: CustodyVaultSecretName =
    network === 'BTC' ? 'wayones_btc_hot_wallet_address' : 'wayones_ltc_hot_wallet_address';
  const expectedPrefix = network === 'BTC' ? 'bc1' : 'ltc1';
  const chainNetwork = network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_NETWORK;

  const rawAddress = await requireCustodyVaultSecret(secretName, options);
  if (!rawAddress.toLowerCase().startsWith(expectedPrefix)) {
    throw new Error(`CUSTODY_VAULT_SECRET_INVALID:${secretName}`);
  }
  try {
    bitcoin.address.toOutputScript(rawAddress, chainNetwork);
  } catch {
    throw new Error(`CUSTODY_VAULT_SECRET_INVALID:${secretName}`);
  }
  return rawAddress;
}

export async function getUtxoHotWalletCredentials(
  network: 'BTC' | 'LTC',
  options?: CustodyVaultReadOptions
): Promise<{ address: string; wif: string }> {
  const keySecretName: CustodyVaultSecretName =
    network === 'BTC' ? 'wayones_btc_hot_wallet_private_key' : 'wayones_ltc_hot_wallet_private_key';
  const chainNetwork = network === 'BTC' ? bitcoin.networks.bitcoin : LITECOIN_MAINNET_NETWORK;

  const address = await getUtxoHotWalletAddress(network, options);
  const wif = await requireCustodyVaultSecret(keySecretName, options);

  let keyPair: ReturnType<typeof ECPair.fromWIF> | undefined;
  try {
    keyPair = ECPair.fromWIF(wif, chainNetwork);
    if (!keyPair.compressed || !keyPair.publicKey) {
      throw new Error(`CUSTODY_VAULT_SECRET_INVALID:${keySecretName}`);
    }
    const payment = bitcoin.payments.p2wpkh({
      pubkey: Buffer.from(keyPair.publicKey),
      network: chainNetwork,
    });
    if (!payment.address || payment.address !== address || !payment.output) {
      throw new Error(`${network}_HOT_WALLET_KEY_ADDRESS_MISMATCH`);
    }
    return { address: payment.address, wif };
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.startsWith('CUSTODY_VAULT_SECRET_INVALID:') ||
        err.message === `${network}_HOT_WALLET_KEY_ADDRESS_MISMATCH`)
    ) {
      throw err;
    }
    throw new Error(`CUSTODY_VAULT_SECRET_INVALID:${keySecretName}`);
  } finally {
    keyPair?.privateKey?.fill(0);
  }
}

export async function getTronProviderApiKey(
  options?: CustodyVaultReadOptions
): Promise<string | undefined> {
  const key = await getOptionalCustodyVaultSecret('wayones_tron_api_key', options);
  if (!key) return undefined;
  if (/[\r\n\u0000]/.test(key) || /\s/.test(key)) {
    throw new Error('CUSTODY_VAULT_SECRET_INVALID:wayones_tron_api_key');
  }
  return key;
}
