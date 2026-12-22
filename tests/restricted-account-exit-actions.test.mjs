import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const middleware = read('../src/middleware.ts');
const bannedPage = read('../src/app/dashboard/banned/page.tsx');
const bannedWithdrawal = read('../src/app/api/user/banned-withdrawal/route.ts');
const deleteAccount = read('../src/app/api/user/delete-account/route.ts');
const settings = read('../src/app/settings/page.tsx');

test('restricted accounts can only use the narrowly scoped final withdrawal and account closure POST routes', () => {
  assert.match(middleware, /url\.pathname === '\/api\/user\/banned-withdrawal' && request\.method === 'POST'/);
  assert.match(middleware, /url\.pathname === '\/api\/user\/delete-account' && request\.method === 'POST'/);
  assert.match(middleware, /!isBannedFinalWithdrawalApi/);
  assert.match(middleware, /!isAccountClosureApi/);
});

test('banned final withdrawal reads canonical wallet_assets and maps Litecoin to Litecoin Mainnet', () => {
  assert.match(bannedPage, /\.from\('wallet_assets'\)/);
  assert.match(bannedPage, /\.select\('asset_symbol, balance'\)/);
  assert.doesNotMatch(bannedPage, /\.from\('wallets'\)/);
  assert.match(bannedPage, /cur === 'LTC'\) setNetwork\('Litecoin'\)/);
  assert.match(bannedPage, /selectedCurrency\.toUpperCase\(\) === 'LTC'/);
  assert.doesNotMatch(bannedPage, /<option value="Solana">/);
});

test('final withdrawal is restricted to active banned accounts and refuses closed accounts', () => {
  assert.match(bannedWithdrawal, /isTerminalAccount/);
  assert.match(bannedWithdrawal, /accountStatus === 'DELETION_PENDING' \|\| accountStatus === 'DELETED'/);
  assert.match(bannedWithdrawal, /profile\.is_banned === true/);
  assert.match(bannedWithdrawal, /FINAL_WITHDRAWAL_REVIEW_REQUEST/);
  assert.match(bannedWithdrawal, /from\('support_tickets'\)/);
  assert.match(bannedWithdrawal, /verifyUserTotpForSensitiveAction/);
  assert.match(bannedWithdrawal, /Support admins cannot approve or execute withdrawals/);
  assert.doesNotMatch(bannedWithdrawal, /executeCanonicalWithdrawal/);
});

test('account closure is idempotent and refuses deletion with unresolved or unknown trades', () => {
  assert.match(deleteAccount, /currentProfile/);
  assert.match(deleteAccount, /ACCOUNT_CLOSURE_ALREADY_REQUESTED/);
  assert.match(deleteAccount, /TERMINAL_TRADE_STATUSES/);
  assert.match(deleteAccount, /ACTIVE_TRADES_BLOCK_ACCOUNT_DELETION/);
});

test('regular settings expose account closure through the guarded closure flow', () => {
  assert.match(settings, /Close account and anonymise profile/);
  assert.match(settings, /setIsAccountClosureModalOpen\(true\)/);
  assert.match(settings, /fetch\('\/api\/user\/delete-account'/);
});
