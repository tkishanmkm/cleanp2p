import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const worker = readFileSync(resolve(process.cwd(), 'src/jobs/reconciliationWorker.ts'), 'utf8');
const aggregateMigration = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261129021245_withdrawal_reconciliation_canonical_aggregation.sql'),
  'utf8',
);
const walletMigration = readFileSync(
  resolve(process.cwd(), 'supabase/migrations/20261129021252_wallet_ledger_reconciliation_report.sql'),
  'utf8',
);

test('reserve reconciliation includes each canonical liability bucket once', () => {
  assert.match(worker, /rpc\([\s\S]*?get_withdrawal_reconciliation_totals/);
  assert.match(worker, /const totalDbLiability = totalDbUserBalance;/);
  assert.doesNotMatch(worker, /const totalDbLiability = totalDbUserBalance\s*\+\s*totalPendingWithdrawals;/);
  assert.match(aggregateMigration, /total_user_liability text[\s\S]*?total_pending_withdrawals text/);
  assert.match(aggregateMigration, /coalesce\(wa\.balance, 0\)[\s\S]*?coalesce\(wa\.locked_balance, 0\)[\s\S]*?coalesce\(wa\.in_escrow, 0\)[\s\S]*?coalesce\(wa\.in_withdrawal, 0\)/);
  assert.match(aggregateMigration, /coalesce\(w\.fee, 0\)[\s\S]*?AND upper\(w\.status\) IN \([\s\S]*?'BROADCASTED'/);
  assert.match(aggregateMigration, /locked_balance, 0\)\s+IS DISTINCT FROM coalesce\(wa\.reserved_balance/);
});

test('per-wallet reconciliation compares canonical snapshots to signed ledger deltas', () => {
  assert.match(walletMigration, /FROM public\.wallet_assets wa/);
  assert.match(walletMigration, /FROM public\.ledger_entries le/);
  assert.match(walletMigration, /sum\([\s\S]*?ELSE le\.amount/);
  assert.match(walletMigration, /withdrawal_completed/);
  assert.match(walletMigration, /BALANCE_LEDGER_DRIFT/);
  assert.match(walletMigration, /WALLET_WITHOUT_LEDGER/);
  assert.match(walletMigration, /LEDGER_WITHOUT_WALLET/);
  assert.match(walletMigration, /LEDGER_ASSET_MISSING/);
  assert.doesNotMatch(walletMigration, /wa\.available|wa\.locked_escrow|le\.delta_available|le\.delta_locked/);
  assert.match(walletMigration, /REVOKE ALL ON FUNCTION[\s\S]*FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(walletMigration, /GRANT EXECUTE ON FUNCTION[\s\S]*TO service_role, postgres/);
});
