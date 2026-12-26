import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adminRoute = readFileSync('src/app/api/admin/wallets/route.ts', 'utf8');
const walletPage = readFileSync('src/app/(dashboard)/wallets/page.tsx', 'utf8');

test('admin wallet currency aggregation uses Map before JSON serialization', () => {
  assert.match(adminRoute, /const systemBalances = new Map<string, SystemBalance>\(\)/);
  assert.match(adminRoute, /systemBalances: Array\.from\(systemBalances\.values\(\)\)/);
  assert.match(adminRoute, /const depositTotals = new Map<string, number>\(\)/);
  assert.match(adminRoute, /const withdrawalTotals = new Map<string, number>\(\)/);
  assert.match(adminRoute, /const totalDepositsByCurrency = new Map<string, \{ count: number; volume: number \}>\(\)/);
  assert.match(adminRoute, /const totalWithdrawalsByCurrency = new Map<string, \{ count: number; volume: number \}>\(\)/);
  assert.match(adminRoute, /Object\.fromEntries\(depositTotals\)/);
  assert.match(adminRoute, /Object\.fromEntries\(totalDepositsByCurrency\)/);
});

test('wallet page status translation map only reads own data properties', () => {
  assert.match(walletPage, /import \{ getOwnRecordValue \} from '@\/lib\/security\/own-record-value';/);
  assert.match(walletPage, /const translationKey = getOwnRecordValue\(translationKeys, normalized\);/);
  assert.doesNotMatch(walletPage, /\(kind === 'deposit' \? depositStatusTranslationKeys : withdrawalStatusTranslationKeys\)\[normalized\]/);
  assert.match(walletPage, /getOwnRecordValue\(reactiveBalances \?\? \{\}, coin\)/);
  assert.match(walletPage, /supportedWalletNames\.has\(key as CryptoCurrency\)/);
  assert.match(walletPage, /Object\.fromEntries\([\s\S]*?Object\.entries\(reactiveBalances \?\? \{\}\)/);
});
