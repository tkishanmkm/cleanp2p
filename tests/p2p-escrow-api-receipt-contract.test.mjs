import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const canonical = readFileSync('src/app/api/p2p/orders/create/route.ts', 'utf8');
const retiredAlias = readFileSync('src/app/api/p2p/trade/initiate/route.ts', 'utf8');

test('canonical P2P order route validates the escrow receipt before returning success', () => {
  assert.match(canonical, /validateEscrowTradeReceipt/);
  assert.match(canonical, /success: false[\s\S]*?ESCROW_RESPONSE_INVALID/);
  assert.match(canonical, /callerId: user\.id/);
  assert.match(canonical, /adOwnerId: String\(ad\.user_id \|\| ''\)/);
  assert.match(canonical, /cryptoAmount: calculatedCrypto/);
  assert.match(canonical, /fiatAmount: numericFiat/);
  assert.match(canonical, /tradeId: receipt\.tradeId/);
  assert.match(canonical, /publicId: receipt\.publicId/);
  assert.doesNotMatch(canonical, /data\.success === false/);
});

test('legacy P2P trade-initiation alias is retired and cannot invoke the escrow RPC', () => {
  assert.match(retiredAlias, /export async function POST\(\)/);
  assert.match(retiredAlias, /status: 410/);
  assert.match(retiredAlias, /LEGACY_TRADE_INITIATION_ENDPOINT_RETIRED/);
  assert.doesNotMatch(retiredAlias, /initiate_trade_with_escrow|supabase\.rpc/);
});

console.log('PASS: canonical P2P order creation validates the escrow receipt; legacy alias is retired with HTTP 410.');
