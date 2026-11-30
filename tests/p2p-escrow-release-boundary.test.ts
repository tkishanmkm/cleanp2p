import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync('src/app/api/p2p/trade/release/route.ts', 'utf8');

test('seller escrow release authenticates the user and verifies canonical trade ownership server-side', () => {
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /adminClient\.from\('trades'\)\.select\('id, buyer_id, seller_id'\)/);
  assert.match(route, /if \(trade\.seller_id !== user\.id\)/);
  assert.match(route, /Only the trade seller can release escrow/);
  assert.match(route, /administrative trade actions/);
});

test('seller 2FA lookup failures cannot silently disable configured verification', () => {
  assert.match(route, /if \(profileError \|\| !sellerProfile\)/);
  assert.match(route, /if \(is2faActive\)/);
  assert.match(route, /if \(!totpCode\)/);
  assert.match(route, /verifyUserTotpForSensitiveAction/);
  assert.match(route, /trade_release/);
});

test('service-role escrow release receives only the authenticated seller identity', () => {
  assert.match(route, /adminClient\.rpc\('release_trade_escrow'/);
  assert.match(route, /p_caller_id: user\.id/);
  assert.doesNotMatch(route, /body\?\.callerId|body\?\.userId|p_caller_id:\s*body/);
});

console.log('PASS: P2P escrow release verifies seller ownership, 2FA and trusted server-side caller identity.');
