import { supabaseService as supabaseAdmin } from '@/lib/supabase/service-role';
import { ethers } from 'ethers';
import {
  SUPPORTED_EVM_CHAINS,
  getEvmProvider,
  normalizeNetworkCode,
  getEvmHotWalletProviderAndAddress,
  ERC20_ABI,
} from '@/lib/blockchain/providers';
import { getConfiguredTronHotWalletAddress, getTronWeb, TRON_CONFIG, isValidTronAddress } from '@/lib/blockchain/tron';
import { safeErrorLabel } from '@/lib/security/safe-log';


export interface DiscrepancyAlert {
  walletId: string;
  userId: string;
  assetSymbol: string;
  walletBalance: number;
  ledgerSum: number;
  discrepancy: number;
  anomalyType: 'BALANCE_DRIFT' | 'NEGATIVE_BALANCE' | 'UNAUTHORIZED_CREDIT' | 'UNDER_COLLATERALIZED';
  details: string;
}

export interface HotWalletReserveStatus {
  network: string;
  assetSymbol: string;
  hotWalletAddress: string;
  onchainBalance: number;
  status: 'ONLINE' | 'OFFLINE' | 'UNCONFIGURED';
  error?: string;
}

export interface ReconciliationReport {
  timestamp: string;
  totalUsersAudited: number;
  balancedWallets: number;
  anomalousWallets: number;
  totalLiability: number;
  hotWalletReserves: HotWalletReserveStatus[];
  discrepancies: DiscrepancyAlert[];
  isBalanced: boolean;
}

/**
 * Queries the on-chain hot wallet balance for a given chain and asset
 * Gracefully falls back or disables networks if RPC is not configured
 */
export async function getHotWalletOnchainBalance(
  network: string,
  assetSymbol: string = 'USDT'
): Promise<HotWalletReserveStatus> {
  const normNet = normalizeNetworkCode(network);

  // 1. TRON
  if (normNet === 'TRC20') {
    let tronAddress = '';
    try {
      tronAddress = await getConfiguredTronHotWalletAddress();
    } catch {
      tronAddress = '';
    }
    if (!tronAddress || !isValidTronAddress(tronAddress)) {
      return {
        network: 'TRC20',
        assetSymbol,
        hotWalletAddress: tronAddress || '',
        onchainBalance: 0,
        status: 'UNCONFIGURED',
      };
    }

    try {
      const tronWeb = await getTronWeb(false);
      const contract = await tronWeb.contract().at(TRON_CONFIG.usdtContract);
      const rawBalance = await contract.methods.balanceOf(tronAddress).call();
      const balance = Number(rawBalance) / 1e6;

      return {
        network: 'TRC20',
        assetSymbol,
        hotWalletAddress: tronAddress,
        onchainBalance: balance,
        status: 'ONLINE',
      };
    } catch (err: any) {
      return {
        network: 'TRC20',
        assetSymbol,
        hotWalletAddress: tronAddress,
        onchainBalance: 0,
        status: 'OFFLINE',
        error: safeErrorLabel(err),
      };
    }
  }

  // 2. EVM Chains (BSC, ERC20)
  const chainConfig = SUPPORTED_EVM_CHAINS[normNet];
  if (!chainConfig) {
    return {
      network: normNet,
      assetSymbol,
      hotWalletAddress: '',
      onchainBalance: 0,
      status: 'UNCONFIGURED',
    };
  }

  const { address: hotAddress } = await getEvmHotWalletProviderAndAddress(normNet);

  if (!hotAddress) {
    return {
      network: normNet,
      assetSymbol,
      hotWalletAddress: '',
      onchainBalance: 0,
      status: 'UNCONFIGURED',
    };
  }

  try {
    const provider = getEvmProvider(normNet);

    if (assetSymbol === 'USDT' && chainConfig.usdtContractAddress) {
      const contract = new ethers.Contract(chainConfig.usdtContractAddress, ERC20_ABI, provider);
      const rawBalance = await contract.balanceOf(hotAddress);
      const decimals = chainConfig.usdtDecimals ?? 6;
      const formatted = ethers.formatUnits(rawBalance, decimals);

      return {
        network: normNet,
        assetSymbol,
        hotWalletAddress: hotAddress,
        onchainBalance: parseFloat(formatted),
        status: 'ONLINE',
      };
    } else {
      // Native balance
      const rawBalance = await provider.getBalance(hotAddress);
      const formatted = ethers.formatEther(rawBalance);

      return {
        network: normNet,
        assetSymbol: chainConfig.nativeSymbol,
        hotWalletAddress: hotAddress,
        onchainBalance: parseFloat(formatted),
        status: 'ONLINE',
      };
    }
  } catch (err: any) {
    return {
      network: normNet,
      assetSymbol,
      hotWalletAddress: hotAddress,
      onchainBalance: 0,
      status: 'OFFLINE',
      error: safeErrorLabel(err),
    };
  }
}

/**
 * Audits all user wallets by comparing wallet_assets (available + locked)
 * against the aggregated sum of ledger_entries.
 */
/**
 * @deprecated The former routine queried removed wallet_assets and
 * ledger_entries columns and summed lifecycle records as balance deltas.
 * Use runWalletLedgerReconciliation from jobs/walletLedgerReconciliation
 * through the full-admin read-only endpoint instead.
 */
export async function runFinancialReconciliation(): Promise<ReconciliationReport> {
  throw new Error(
    'Legacy financial reconciliation is disabled. Use the schema-current wallet ledger reconciliation report.',
  );
}