import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const route = readFileSync('src/app/api/admin/wallet-index/assign/route.ts', 'utf8');
const page = readFileSync('src/app/adminnarayan/settings/assign-wallet-set/page.tsx', 'utf8');

test('admin wallet-index endpoint no longer calls the retired batch RPC', () => {
  assert.doesNotMatch(route, /\.rpc\(/);
  assert.match(route, /verifyServerAdmin\(req\)/);
  assert.match(route, /auth\.supportAdmin === true \|\| auth\.supportReadOnly === true/);
});

test('wallet-index endpoint performs read-only null and non-positive checks', () => {
  assert.match(route, /\.is\("wallet_index", null\)/);
  assert.match(route, /\.lte\("wallet_index", 0\)/);
  assert.match(route, /WALLET_INDEX_RECONCILIATION_REQUIRED/);
  assert.match(route, /WALLET_INDEX_BACKFILL_REQUIRED/);
  assert.match(route, /No indexes were changed/);
  assert.match(route, /allocationMode: "automatic_signup_trigger"/);
  assert.doesNotMatch(route, /\.update\(|\.insert\(|\.upsert\(|nextval|claim_next_wallet_index/);
});

test('wallet-index admin page accurately describes verification, not allocation', () => {
  assert.match(page, /Verify Wallet Indexes/);
  assert.match(page, /never rewrites indexes or advances the sequence/);
  assert.match(page, /Run Integrity Check/);
  assert.doesNotMatch(page, /Allocate Missing Wallet Indexes/);
});
