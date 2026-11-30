type WalletAssetBalanceRow = Record<string, unknown>;

function finiteNonNegative(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : null;
}

/**
 * Canonical wallet_assets accounting contract:
 * - balance is already spendable (escrow/withdrawal RPCs debit it when reserving);
 * - in_escrow is the live trade-escrow liability;
 * - in_withdrawal is the live withdrawal-reservation liability.
 *
 * locked_balance/reserved_balance are legacy aliases, not additional canonical
 * buckets. They are intentionally ignored so stale alias values cannot inflate
 * escrow or be counted twice alongside in_escrow.
 */
export function normalizePrimaryWalletAssetBalance(
  row: WalletAssetBalanceRow,
): { available: number; inEscrow: number; inWithdrawal: number; total: number } {
  const available = finiteNonNegative(row.balance) ?? 0;
  const inEscrow = finiteNonNegative(row.in_escrow) ?? 0;
  const inWithdrawal = finiteNonNegative(row.in_withdrawal) ?? 0;

  return {
    available,
    inEscrow,
    inWithdrawal,
    total: available + inEscrow + inWithdrawal,
  };
}
