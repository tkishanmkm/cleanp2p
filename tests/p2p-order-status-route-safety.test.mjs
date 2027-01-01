import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/p2p/orders/[id]/route.ts', 'utf8');

test('legacy order status endpoint is permanently disabled instead of mutating non-canonical financial state', () => {
  assert.match(route, /export async function PATCH\(\)/);
  assert.match(route, /LEGACY_ORDER_STATUS_DISABLED/);
  assert.match(route, /status: 410/);
  assert.match(route, /legacy p2p_orders model has no PAID status/i);
  assert.doesNotMatch(route, /createServerClient|getSupabaseAdminClient|supabase\.rpc|\.update\(|\.insert\(/);
});

test('disabled legacy route cannot mark an order paid or complete settlement', () => {
  assert.match(route, /Use the canonical P2P trade action flow for payment and settlement/);
  assert.doesNotMatch(route, /buyer_id|mark.*paid|credit_user_balance|release_trade_escrow/i);
});
