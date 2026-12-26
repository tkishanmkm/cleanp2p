import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const routes = {
  deposit: read('src/app/api/wallet/deposit/route.ts'),
  depositAddresses: read('src/app/api/wallet/deposit-addresses/route.ts'),
  transferHistory: read('src/app/api/wallet/history/transfers/route.ts'),
  withdrawalHistory: read('src/app/api/wallet/history/withdrawals/route.ts'),
  wallet: read('src/app/api/wallet/route.ts'),
};

test('authenticated deposit registration returns a minimal receipt, never a service-role RPC row', () => {
  assert.match(routes.deposit, /safeErrorLabel/);
  assert.match(routes.deposit, /status:\s*parsedResult\.alreadyCredited \? 'already_processed' : 'pending'/);
  assert.match(routes.deposit, /credited:\s*parsedResult\.credited/);
  assert.match(routes.deposit, /alreadyProcessed:\s*parsedResult\.alreadyCredited/);
  assert.doesNotMatch(routes.deposit, /return NextResponse\.json\(parsedResult\.raw/);
  assert.doesNotMatch(routes.deposit, /result:\s*parsedResult\.raw/);
  assert.doesNotMatch(routes.deposit, /message:\s*parsedResult\.message/);
  assert.doesNotMatch(routes.deposit, /error:\s*parsedResult\.code/);
  assert.doesNotMatch(routes.deposit, /console\.error\([^\n]*,\s*err\s*\)/);
});

test('wallet transfer and withdrawal history reads log only safe labels and return static errors', () => {
  for (const source of [routes.transferHistory, routes.withdrawalHistory]) {
    assert.match(source, /safeErrorLabel/);
    assert.doesNotMatch(source, /console\.(?:error|warn)\([^\n]*,\s*(?:error|err|profErr)\s*\)/);
    assert.doesNotMatch(source, /error:\s*(?:error|err)\.message/);
  }
});

test('canonical wallet balance route does not log raw exceptions or revive legacy balances', () => {
  assert.match(routes.wallet, /safeErrorLabel/);
  assert.doesNotMatch(routes.wallet, /console\.error\([^\n]*,\s*error\s*\)/);
  assert.match(routes.wallet, /from\('wallet_assets'\)/);
  assert.doesNotMatch(routes.wallet, /from\('(wallets|wallet_balances|user_balances)'\)/);
});

test('deposit-address retrieval does not log or return raw exception messages', () => {
  assert.match(routes.depositAddresses, /safeErrorLabel/);
  assert.doesNotMatch(routes.depositAddresses, /err\.message/);
  assert.doesNotMatch(routes.depositAddresses, /String\(err\)/);
  assert.doesNotMatch(routes.depositAddresses, /console\.error\([^\n]*errorMsg/);
});
