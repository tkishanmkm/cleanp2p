import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(p, 'utf8');
const walletHook = read('src/hooks/useRealtimeWallets.ts');
const walletComponent = read('src/components/wallets/WalletBalances.tsx');
const chat = read('src/lib/supabase/chat.ts');
const adminAuth = read('src/lib/server-admin-auth.ts');
const adminSecurity = read('src/lib/admin-security.ts');
const user2fa = read('src/app/api/auth/2fa/generate/route.ts');
const withdrawalSecurity = read('src/lib/withdrawal-security.ts');
const sweeper = read('src/jobs/sweeperWorker.ts');
test('wallet realtime handlers never log raw balance rows', () => {
  assert.doesNotMatch(walletHook, /console\.log\([^\n]*payload\.new/);
  assert.doesNotMatch(walletComponent, /console\.log\([^\n]*payload\.new/);
});
test('trade chat and trade status subscriptions never log message or trade rows', () => {
  assert.doesNotMatch(chat, /console\.log\([^\n]*payload\.new/);
});
test('admin authorization and TOTP failures do not log raw exception objects', () => {
  assert.doesNotMatch(adminAuth, /console\.error\([^\n]*,\s*err\s*\)/);
  assert.doesNotMatch(adminSecurity, /console\.error\([^\n]*,\s*err\s*\)/);
});
test('user 2FA enrollment does not log exception objects or echo exception messages', () => {
  assert.doesNotMatch(user2fa, /console\.error\([^\n]*,\s*err\s*\)/);
  assert.doesNotMatch(user2fa, /error:\s*err\.message/);
  assert.match(user2fa, /details: \{\}/);
});
test('withdrawal governance failures return closed state without logging raw exceptions', () => {
  assert.doesNotMatch(withdrawalSecurity, /console\.error\([^\n]*,\s*err\s*\)/);
  assert.match(withdrawalSecurity, /withdrawalsEnabled: false,[\s\S]*globalKillSwitch: true/);
});
test('EVM token sweep broadcast diagnostics avoid deposit addresses and raw provider exceptions', () => {
  assert.match(sweeper, /Token transfer broadcast failed for sweep \$\{sweepId \|\| 'unknown'\}/);
  assert.doesNotMatch(sweeper, /console\.error\(`\[EVM Sweeper Broadcast Exception\] Token transfer \$\{depositAddress\}/);
});
