import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const service = read('src/jobs/walletLedgerReconciliation.ts');
const route = read('src/app/api/admin/reconciliation/wallet-ledger/route.ts');
const sql = read('supabase/migrations/20261129021252_wallet_ledger_reconciliation_report.sql');

test('wallet reconciliation service preserves exact decimal strings and reports SQL exceptions', () => {
  assert.match(service, /get_wallet_ledger_reconciliation/);
  assert.match(service, /isCanonicalDecimalText/);
  assert.match(service, /wallet_balance:\s*exactDecimalText/);
  assert.match(service, /ledger_delta_sum:\s*exactDecimalText/);
  assert.match(service, /exceptions\s*=\s*rows\.filter/);
  assert.match(service, /no_wallets_to_reconcile/);
  assert.match(service, /checkedWallets === 0/);
  assert.doesNotMatch(service, /Number\([^)]*(wallet_balance|ledger_delta_sum|discrepancy)/);
});

test('wallet reconciliation endpoint is GET-only and requires a full administrator', () => {
  assert.match(route, /verifyServerAdmin\(req\)/);
  assert.match(route, /auth\.supportAdmin === true \|\| auth\.supportReadOnly === true/);
  assert.match(route, /runWalletLedgerReconciliation\(asset\)/);
  assert.doesNotMatch(route, /export async function POST/);
  assert.doesNotMatch(route, /\.from\(['"]wallet_assets['"]\)\.(insert|update|upsert|delete)/);
});

test('reconciliation SQL is read-only and has no wallet mutation or automatic freeze', () => {
  assert.match(sql, /LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(sql, /Service role required for wallet ledger reconciliation/);
  assert.match(sql, /RETURNS TABLE/);
  assert.doesNotMatch(sql, /INSERT INTO public\.wallet_assets|UPDATE public\.wallet_assets|DELETE FROM public\.wallet_assets/);
  assert.doesNotMatch(sql, /is_banned\s*=|is_frozen\s*=|freeze_wallet/);
});
