import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const userDetailApi = readFileSync('src/app/api/admin/users/[userId]/route.ts', 'utf8');
const userDetailPage = readFileSync('src/app/adminnarayan/users/[userId]/page.tsx', 'utf8');
const usersPage = readFileSync('src/app/adminnarayan/users/page.tsx', 'utf8');
const adminWalletsApi = readFileSync('src/app/api/admin/wallets/route.ts', 'utf8');
const adminUsersApi = readFileSync('src/app/api/admin/users/route.ts', 'utf8');
const adminMetricsApi = readFileSync('src/app/api/admin/metrics/route.ts', 'utf8');

test('admin user-detail API exposes spendable, liabilities and total as distinct canonical values', () => {
  assert.match(userDetailApi, /balance:\s*normalized\.available/);
  assert.match(userDetailApi, /available_balance:\s*normalized\.available/);
  assert.match(userDetailApi, /reserved_balance:\s*normalized\.inEscrow\s*\+\s*normalized\.inWithdrawal/);
  assert.match(userDetailApi, /total_balance:\s*normalized\.total/);
});

test('admin user-detail page never subtracts reservations from already-spendable balance', () => {
  assert.match(userDetailPage, /const available = Math\.max\(0, Number\(w\.available_balance \?\? w\.balance \?\? 0\)\)/);
  assert.match(userDetailPage, /const total = Math\.max\(0, Number\(w\.total_balance \?\? \(available \+ reserved\)\)\)/);
  assert.doesNotMatch(userDetailPage, /balance\s*-\s*reserved/);
  assert.doesNotMatch(userDetailPage, /parseFloat\(w\.reserved_balance\)\s*\|\|\s*0;\s*const available/);
});

test('client-side admin user fallback derives liabilities from canonical escrow/withdrawal fields', () => {
  assert.match(usersPage, /select\("user_id, asset_symbol, balance, in_escrow, in_withdrawal"\)/);
  assert.match(usersPage, /locked_balance:\s*parseFloat\(w\.in_escrow\s*\|\|\s*0\)\s*\+\s*parseFloat\(w\.in_withdrawal\s*\|\|\s*0\)/);
  assert.doesNotMatch(usersPage, /select\("user_id, asset_symbol, balance, locked_balance, reserved_balance/);
});

test('admin wallet and metrics aggregators use only canonical liability columns', () => {
  assert.match(adminWalletsApi, /select\("user_id,asset_symbol,balance,in_escrow,in_withdrawal"/);
  assert.match(adminMetricsApi, /select\('asset_symbol,balance,in_escrow,in_withdrawal'/);
  assert.doesNotMatch(adminWalletsApi, /wallet\.locked_balance|wallet\.reserved_balance/);
  assert.doesNotMatch(adminMetricsApi, /asset\.locked_balance|asset\.reserved_balance/);
  assert.match(adminUsersApi, /select\("user_id,asset_symbol,balance,in_escrow,in_withdrawal"/);
});
