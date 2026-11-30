import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const processor = readFileSync('src/lib/withdrawal-processor.ts', 'utf8');
const directEvm = readFileSync('src/lib/wallets/evmWithdrawal.ts', 'utf8');
const escrow = readFileSync('src/lib/p2p/escrowService.ts', 'utf8');
const systemConfig = readFileSync('src/lib/config/env.ts', 'utf8');
const provisioning = readFileSync('src/app/api/auth/provision-wallets/route.ts', 'utf8');
const retiredRoute = readFileSync('src/app/api/internal/withdrawals/process/route.ts', 'utf8');
const canonicalRoute = readFileSync('src/app/api/cron/withdrawals/dispatch/route.ts', 'utf8');

test('every exported legacy withdrawal signer/router is disabled at function entry', () => {
  const names = [
    'processTronWithdrawalOnChain',
    'processBtcWithdrawalOnChain',
    'processLtcWithdrawalOnChain',
    'processEvmWithdrawalOnChain',
    'signAndBroadcast',
    'processPendingWithdrawals',
  ];
  assert.match(processor, /function legacyPayoutDisabled\(\): Error/);
  for (const name of names) {
    const start = processor.indexOf('export async function ' + name + '(');
    assert.ok(start >= 0, name + ' export exists');
    const bodyStart = processor.indexOf('{', start);
    const firstStatement = processor.slice(bodyStart + 1, bodyStart + 160);
    assert.match(firstStatement, /throw legacyPayoutDisabled\(\);/, name + ' must reject before doing work');
  }
});

test('direct EVM helper and P2P escrow payout helper are fail-closed', () => {
  assert.match(directEvm, /DIRECT_HOT_WALLET_TRANSFER_DISABLED/);
  assert.doesNotMatch(directEvm, /new ethers\.Wallet|broadcastTransaction|sendTransaction/);
  const releaseStart = escrow.indexOf('static async releaseTradeEscrow');
  assert.ok(releaseStart >= 0);
  const releaseBody = escrow.slice(releaseStart, releaseStart + 260);
  assert.match(releaseBody, /DIRECT_P2P_HOT_WALLET_RELEASE_DISABLED/);
  assert.doesNotMatch(releaseBody, /executeHotWalletWithdrawal/);
});

test('public system config does not contain signer private keys or the HD mnemonic', () => {
  assert.doesNotMatch(systemConfig, /privateKey:\s*getEnv/);
  assert.doesNotMatch(systemConfig, /mnemonic:\s*getEnv/);
});

test('user wallet provisioning returns addresses only and binds normal sessions to their own user', () => {
  assert.match(provisioning, /bodyUserId !== authenticatedUserId/);
  assert.match(provisioning, /addresses:\s*\{/);
  assert.doesNotMatch(provisioning, /privateKey|private_key|mnemonic|seedPhrase/);
});

test('old unleased endpoint remains retired and canonical route is worker-secret protected', () => {
  assert.match(retiredRoute, /LEGACY_WITHDRAWAL_PROCESSOR_DISABLED/);
  assert.match(retiredRoute, /status:\s*410/);
  assert.match(canonicalRoute, /verifyWorkerAuth/);
  assert.match(canonicalRoute, /processPendingWithdrawals\(\)/);
});
