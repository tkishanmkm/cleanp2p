import { ethers } from 'ethers';
import { getSupabaseAdminClient } from '@/lib/supabase/server';
import {
  getEvmHotWalletAddress,
  getTronHotWalletAddress,
  getUtxoHotWalletAddress,
} from '@/lib/security/custody-vault';
import {
  getEvmProvider,
  getTokenContractAddress,
  getTokenDecimals,
  SUPPORTED_EVM_CHAINS,
} from '@/lib/blockchain/providers';
import { getTronWeb, TRON_CONFIG } from '@/lib/blockchain/tron';

const ERC20_ABI = [
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
];

const SUPPORTED_MONITOR_ASSETS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  ERC20: ['ETH', 'USDT'],
  BEP20: ['BNB', 'USDT'],
  TRC20: ['TRX', 'USDT'],
  BTC: ['BTC'],
  LTC: ['LTC'],
});

interface HotWalletConfigRow {
  id: string;
  asset_symbol: string;
  network: string;
  min_refill_threshold: number | string;
  target_operational_balance: number | string;
  is_active: boolean;
}

interface UtxoAddressStats {
  funded_txo_sum: number;
  spent_txo_sum: number;
}

interface UtxoAddressResponse {
  chain_stats: UtxoAddressStats;
  mempool_stats: UtxoAddressStats;
}

function normalizeNetwork(value: string): string {
  return String(value || '').trim().toUpperCase();
}

function normalizeAsset(value: string): string {
  return String(value || '').trim().toUpperCase();
}

export function isSupportedHotWalletMonitorAsset(network: string, assetSymbol: string): boolean {
  const networkCode = normalizeNetwork(network);
  const asset = normalizeAsset(assetSymbol);
  return Object.entries(SUPPORTED_MONITOR_ASSETS).some(
    ([configuredNetwork, assets]) => configuredNetwork === networkCode && assets.includes(asset),
  );
}

function parseConfiguredThreshold(value: number | string, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`HOT_WALLET_CONFIG_INVALID:${field}`);
  }
  return parsed;
}

function formatAtomicAmount(value: bigint, decimals: number): number {
  const formatted = Number(ethers.formatUnits(value, decimals));
  if (!Number.isFinite(formatted) || formatted < 0) {
    throw new Error('HOT_WALLET_MONITOR_BALANCE_INVALID');
  }
  return formatted;
}

async function readEvmBalance(network: string, assetSymbol: string): Promise<number> {
  const chain = Object.values(SUPPORTED_EVM_CHAINS).find(
    (configuredChain) => configuredChain.networkCode === network,
  );
  if (!chain) throw new Error('HOT_WALLET_MONITOR_UNSUPPORTED_EVM_NETWORK');

  const provider = getEvmProvider(network);
  const actualNetwork = await provider.getNetwork();
  if (actualNetwork.chainId !== BigInt(chain.chainId)) {
    throw new Error('HOT_WALLET_MONITOR_EVM_CHAIN_ID_MISMATCH');
  }

  const address = await getEvmHotWalletAddress();
  if (assetSymbol === chain.nativeSymbol) {
    const balance = await provider.getBalance(address);
    return formatAtomicAmount(balance, chain.nativeDecimals);
  }

  const tokenAddress = getTokenContractAddress(network, assetSymbol);
  if (!tokenAddress) throw new Error('HOT_WALLET_MONITOR_TOKEN_NOT_CONFIGURED');

  const token = new ethers.Contract(tokenAddress, ERC20_ABI, provider);
  const [rawDecimals, rawBalance] = await Promise.all([
    token.decimals(),
    token.balanceOf(address),
  ]);
  const decimals = Number(rawDecimals);
  const expectedDecimals = getTokenDecimals(network, assetSymbol);
  if (!Number.isSafeInteger(decimals) || decimals !== expectedDecimals) {
    throw new Error('HOT_WALLET_MONITOR_TOKEN_DECIMALS_MISMATCH');
  }
  return formatAtomicAmount(BigInt(rawBalance.toString()), decimals);
}

function assertTronMainnet(): void {
  let hostname: string;
  try {
    const url = new URL(TRON_CONFIG.fullHost);
    if (url.protocol !== 'https:') throw new Error('invalid_protocol');
    hostname = url.hostname.toLowerCase();
  } catch {
    throw new Error('HOT_WALLET_MONITOR_TRON_PROVIDER_INVALID');
  }
  if (/(^|[.-])(testnet|nile|shasta)([.-]|$)/i.test(hostname)) {
    throw new Error('HOT_WALLET_MONITOR_TRON_TESTNET_DISABLED');
  }
}

async function readTronBalance(assetSymbol: string): Promise<number> {
  assertTronMainnet();
  const [tronWeb, address] = await Promise.all([
    getTronWeb(false),
    getTronHotWalletAddress(),
  ]);

  if (assetSymbol === 'TRX') {
    const rawBalance = await tronWeb.trx.getBalance(address);
    return formatAtomicAmount(BigInt(rawBalance), 6);
  }

  if (assetSymbol !== 'USDT') {
    throw new Error('HOT_WALLET_MONITOR_TOKEN_NOT_CONFIGURED');
  }

  const contract = await tronWeb.contract().at(TRON_CONFIG.usdtContract);
  const [rawBalance, rawDecimals] = await Promise.all([
    contract.balanceOf(address).call(),
    contract.decimals().call(),
  ]);
  const decimals = Number(rawDecimals);
  if (!Number.isSafeInteger(decimals) || decimals !== TRON_CONFIG.usdtDecimals) {
    throw new Error('HOT_WALLET_MONITOR_TOKEN_DECIMALS_MISMATCH');
  }
  return formatAtomicAmount(BigInt(rawBalance.toString()), decimals);
}

function toSafeAtomicInteger(value: unknown): bigint {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error('HOT_WALLET_MONITOR_EXPLORER_AMOUNT_INVALID');
    }
    return BigInt(value);
  }
  if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) {
    return BigInt(value);
  }
  throw new Error('HOT_WALLET_MONITOR_EXPLORER_AMOUNT_INVALID');
}

function resolveUtxoExplorerBase(network: 'BTC' | 'LTC'): string {
  const raw = network === 'BTC'
    ? process.env.BTC_MEMPOOL_API || 'https://mempool.space/api'
    : process.env.LTC_MEMPOOL_API || 'https://litecoinspace.org/api';

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('HOT_WALLET_MONITOR_EXPLORER_URL_INVALID');
  }

  const allowedHosts = network === 'BTC'
    ? new Set(['mempool.space', 'blockstream.info'])
    : new Set(['litecoinspace.org']);

  if (
    parsed.protocol !== 'https:' ||
    !allowedHosts.has(parsed.hostname.toLowerCase()) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('HOT_WALLET_MONITOR_EXPLORER_HOST_NOT_ALLOWED');
  }

  return parsed.toString().replace(/\/+$/, '');
}

async function readUtxoBalance(network: 'BTC' | 'LTC'): Promise<number> {
  const address = await getUtxoHotWalletAddress(network);
  const base = resolveUtxoExplorerBase(network);
  const response = await fetch(`${base}/address/${encodeURIComponent(address)}`, {
    method: 'GET',
    headers: { accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });

  if (!response.ok) {
    throw new Error('HOT_WALLET_MONITOR_EXPLORER_UNAVAILABLE');
  }

  const payload = await response.json() as Partial<UtxoAddressResponse>;
  const chain = payload.chain_stats;
  const mempool = payload.mempool_stats;
  if (!chain || !mempool) {
    throw new Error('HOT_WALLET_MONITOR_EXPLORER_RESPONSE_INVALID');
  }

  const confirmed = toSafeAtomicInteger(chain.funded_txo_sum)
    - toSafeAtomicInteger(chain.spent_txo_sum);
  const pending = toSafeAtomicInteger(mempool.funded_txo_sum)
    - toSafeAtomicInteger(mempool.spent_txo_sum);
  const total = confirmed + pending;
  if (confirmed < 0n || total < 0n) {
    throw new Error('HOT_WALLET_MONITOR_EXPLORER_BALANCE_INCONSISTENT');
  }

  return formatAtomicAmount(total, 8);
}

async function readOnChainBalance(network: string, assetSymbol: string): Promise<number> {
  if (network === 'ERC20' || network === 'BEP20') {
    return readEvmBalance(network, assetSymbol);
  }
  if (network === 'TRC20') {
    return readTronBalance(assetSymbol);
  }
  if (network === 'BTC' || network === 'LTC') {
    return readUtxoBalance(network);
  }
  throw new Error('HOT_WALLET_MONITOR_NETWORK_UNSUPPORTED');
}

async function inspectConfig(config: HotWalletConfigRow): Promise<void> {
  const network = normalizeNetwork(config.network);
  const assetSymbol = normalizeAsset(config.asset_symbol);
  if (!isSupportedHotWalletMonitorAsset(network, assetSymbol)) {
    throw new Error('HOT_WALLET_CONFIG_UNSUPPORTED_NETWORK_ASSET_PAIR');
  }

  const threshold = parseConfiguredThreshold(config.min_refill_threshold, 'min_refill_threshold');
  const target = parseConfiguredThreshold(config.target_operational_balance, 'target_operational_balance');
  if (target < threshold) {
    throw new Error('HOT_WALLET_CONFIG_TARGET_BELOW_REFILL_THRESHOLD');
  }

  const balance = await readOnChainBalance(network, assetSymbol);
  if (balance < threshold) {
    console.warn(
      `[Hot Wallet Monitor] Low balance threshold reached for ${network}/${assetSymbol}; manual review is required.`,
    );
    return;
  }

  console.info(`[Hot Wallet Monitor] Read-only balance check passed for ${network}/${assetSymbol}.`);
}

async function readActiveConfigs(assetSymbol?: string, network?: string): Promise<HotWalletConfigRow[]> {
  const supabase = getSupabaseAdminClient();
  let query = supabase
    .from('hot_wallet_config')
    .select('id, asset_symbol, network, min_refill_threshold, target_operational_balance, is_active')
    .eq('is_active', true);

  if (assetSymbol) query = query.eq('asset_symbol', normalizeAsset(assetSymbol));
  if (network) query = query.eq('network', normalizeNetwork(network));

  const { data, error } = await query.order('network').order('asset_symbol');
  if (error) {
    throw new Error('HOT_WALLET_MONITOR_CONFIG_READ_FAILED');
  }
  return (data || []) as HotWalletConfigRow[];
}

/**
 * Inspects every active chain/asset configuration. This monitor is read-only:
 * it never refills gas, signs, broadcasts, changes a database row, or moves funds.
 */
export async function runHotWalletMonitor(): Promise<void> {
  const configs = await readActiveConfigs();
  if (configs.length === 0) {
    console.info('[Hot Wallet Monitor] No active chain/asset configurations; nothing to inspect.');
    return;
  }

  const failures: string[] = [];
  for (const config of configs) {
    try {
      await inspectConfig(config);
    } catch (error) {
      const label = error instanceof Error ? error.message : 'UNKNOWN_ERROR';
      failures.push(`${normalizeNetwork(config.network)}/${normalizeAsset(config.asset_symbol)}:${label}`);
      console.error(
        `[Hot Wallet Monitor] Read-only inspection unavailable for ${normalizeNetwork(config.network)}/${normalizeAsset(config.asset_symbol)}: ${label}`,
      );
    }
  }

  if (failures.length > 0) {
    throw new Error(`HOT_WALLET_MONITOR_INCOMPLETE:${failures.length}`);
  }
}

/**
 * Backward-compatible asset-scoped entry point. When network is omitted,
 * every active configuration for that asset is inspected across chains.
 */
export async function checkHotWalletBalance(assetSymbol: string, network?: string): Promise<void> {
  const configs = await readActiveConfigs(assetSymbol, network);
  for (const config of configs) {
    await inspectConfig(config);
  }
}
