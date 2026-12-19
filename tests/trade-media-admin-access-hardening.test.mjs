import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const tradeDetail = readFileSync('src/app/api/trades/[tradeId]/route.ts', 'utf8');
const mediaProxy = readFileSync('src/app/api/trade/media/route.ts', 'utf8');
const uploadRoute = readFileSync('src/app/api/upload/trade-media/route.ts', 'utf8');

test('trade-detail reads fail closed for blocked account states and use canonical full-admin verification', () => {
  assert.match(tradeDetail, /is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted/);
  assert.match(tradeDetail, /profileStatus !== 'active'/);
  for (const status of ['frozen', 'blocked', 'closed', 'deletion_pending']) {
    assert.match(tradeDetail, new RegExp(`'${status}'`));
  }
  assert.match(tradeDetail, /adminSupabase\.rpc\([\s\S]{0,120}'verify_admin_login'/);
  assert.match(tradeDetail, /if \(adminVerificationError\)[\s\S]{0,180}status: 503/);
  assert.match(tradeDetail, /if \(accountBlocked\)[\s\S]{0,160}status: 403/);
});

test('private media proxy uses the canonical admin resolver and blocks inactive moderators', () => {
  assert.match(mediaProxy, /is_banned, is_suspended, is_restricted, is_on_hold, is_emergency_frozen, is_minor_restricted/);
  assert.match(mediaProxy, /moderatorStatus !== 'active'/);
  for (const status of ['frozen', 'blocked', 'closed', 'deletion_pending']) {
    assert.match(mediaProxy, new RegExp(`'${status}'`));
  }
  assert.match(mediaProxy, /adminSupabase\.rpc\([\s\S]{0,120}'verify_admin_login'/);
  assert.doesNotMatch(mediaProxy, /profile\.role === 'moderator'/);
  assert.match(mediaProxy, /verifyServerAdmin\(req,\s*\{\s*allowSupportReadOnly:\s*true\s*\}\)/);
  assert.match(mediaProxy, /mediaMessage\.visibility === 'moderator_only'[\s\S]{0,150}!isModerator[\s\S]{0,100}mediaMessage\.sender_id !== user\.id/);
  assert.match(mediaProxy, /Cache-Control': 'private, no-store/);
  assert.match(mediaProxy, /X-Content-Type-Options': 'nosniff'/);
});

test('uploads remain participant-only and moderator-only evidence requires a disputed trade', () => {
  assert.match(uploadRoute, /trade\.buyer_id !== user\.id && trade\.seller_id !== user\.id/);
  assert.match(uploadRoute, /visibility === 'moderator_only'[\s\S]{0,220}!\['disputed', 'dispute'\]\.includes\(String\(trade\.status/);
  assert.match(uploadRoute, /uploadToB2\(key, finalBuffer, finalContentType, finalContentEncoding\)/);
  assert.match(uploadRoute, /\.from\('trade_files'\)/);
  assert.match(uploadRoute, /\.from\('trade_messages'\)/);
});
