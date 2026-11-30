import {
  hasSupabaseServiceConfig,
  supabaseService,
} from '@/lib/supabase/service-role';

const ASSET_PATTERN = /^[A-Z0-9]{2,20}$/;

function isCanonicalDecimalText(value: string): boolean {
  if (value.length === 0 || value.length > 128) return false;

  let index = value.charCodeAt(0) === 45 ? 1 : 0;
  const wholeStart = index;
  while (index < value.length) {
    const code = value.charCodeAt(index);
    if (code < 48 || code > 57) break;
    index += 1;
  }
  if (index === wholeStart) return false;
  if (index - wholeStart > 1 && value.charCodeAt(wholeStart) === 48) return false;

  if (index < value.length) {
    if (value.charCodeAt(index) !== 46) return false;
    index += 1;
    const fractionStart = index;
    while (index < value.length) {
      const code = value.charCodeAt(index);
      if (code < 48 || code > 57) break;
      index += 1;
    }
    if (index === fractionStart) return false;
  }

  return index === value.length;
}

export interface WalletLedgerReconciliationRow {
  user_id: string;
  asset_symbol: string | null;
  wallet_balance: string | null;
  ledger_delta_sum: string;
  discrepancy: string | null;
  ledger_entry_count: number;
  asset_alias_mismatch_count: number;
  anomaly_code: string | null;
}

export interface WalletLedgerReconciliationReport {
  generatedAt: string;
  assetSymbol: string | null;
  checkedWallets: number;
  balancedWallets: number;
  exceptionCount: number;
  status: 'balanced' | 'exceptions_found' | 'no_wallets_to_reconcile';
  isBalanced: boolean;
  rows: WalletLedgerReconciliationRow[];
  exceptions: WalletLedgerReconciliationRow[];
}

function exactDecimalText(value: unknown, label: string, allowNull = false): string | null {
  if (value === null && allowNull) return null;
  if (typeof value !== 'string' || !isCanonicalDecimalText(value)) {
    throw new Error('Wallet reconciliation returned an invalid exact decimal for ' + label + '.');
  }
  return value;
}

function nonNegativeCount(value: unknown, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('Wallet reconciliation returned an invalid ' + label + '.');
  }
  return parsed;
}

/**
 * Read-only per-user/asset reconciliation.
 *
 * wallet_assets.balance is the available-balance snapshot. ledger_entries.amount
 * is stored as a signed balance delta by active writers, except the
 * withdrawal_completed lifecycle row which acknowledges settlement of a debit
 * already posted at request time. The SQL aggregate excludes that informational
 * row to prevent counting a completed withdrawal twice.
 */
export async function runWalletLedgerReconciliation(
  assetSymbol?: string | null,
): Promise<WalletLedgerReconciliationReport> {
  if (!hasSupabaseServiceConfig()) {
    throw new Error('Wallet reconciliation is unavailable without server service-role configuration.');
  }

  const normalizedAsset = assetSymbol?.trim().toUpperCase() || null;
  if (normalizedAsset && !ASSET_PATTERN.test(normalizedAsset)) {
    throw new Error('Invalid wallet reconciliation asset symbol.');
  }

  const { data, error } = await supabaseService.rpc('get_wallet_ledger_reconciliation', {
    p_asset_symbol: normalizedAsset,
  });

  if (error) {
    throw new Error('Wallet ledger reconciliation failed: ' + error.message);
  }
  if (!Array.isArray(data)) {
    throw new Error('Wallet ledger reconciliation returned an invalid report payload.');
  }

  const rows: WalletLedgerReconciliationRow[] = data.map((raw: any, index: number) => {
    if (!raw || typeof raw !== 'object' || typeof raw.user_id !== 'string' || raw.user_id.length > 64) {
      throw new Error('Wallet reconciliation returned an invalid wallet identity at row ' + index + '.');
    }
    if (
      raw.asset_symbol !== null
      && (typeof raw.asset_symbol !== 'string' || raw.asset_symbol.length > 20)
    ) {
      throw new Error('Wallet reconciliation returned an invalid asset at row ' + index + '.');
    }
    if (raw.anomaly_code !== null && typeof raw.anomaly_code !== 'string') {
      throw new Error('Wallet reconciliation returned an invalid exception code at row ' + index + '.');
    }

    return {
      user_id: raw.user_id,
      asset_symbol: raw.asset_symbol,
      wallet_balance: exactDecimalText(raw.wallet_balance, 'row ' + index + ' wallet balance', true),
      ledger_delta_sum: exactDecimalText(raw.ledger_delta_sum, 'row ' + index + ' ledger sum') as string,
      discrepancy: exactDecimalText(raw.discrepancy, 'row ' + index + ' discrepancy', true),
      ledger_entry_count: nonNegativeCount(raw.ledger_entry_count, 'row ' + index + ' ledger count'),
      asset_alias_mismatch_count: nonNegativeCount(raw.asset_alias_mismatch_count, 'row ' + index + ' asset alias mismatch count'),
      anomaly_code: raw.anomaly_code,
    };
  });

  const exceptions = rows.filter((row) => row.anomaly_code !== null);
  const checkedWallets = rows.filter((row) => row.wallet_balance !== null).length;
  const status = exceptions.length > 0
    ? 'exceptions_found'
    : checkedWallets === 0
      ? 'no_wallets_to_reconcile'
      : 'balanced';

  return {
    generatedAt: new Date().toISOString(),
    assetSymbol: normalizedAsset,
    checkedWallets,
    balancedWallets: checkedWallets - exceptions.filter((row) => row.wallet_balance !== null).length,
    exceptionCount: exceptions.length,
    status,
    isBalanced: status === 'balanced',
    rows,
    exceptions,
  };
}
