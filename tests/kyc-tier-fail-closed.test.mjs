import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/lib/kyc.ts', 'utf8');

test('KYC profile lookup failure cannot silently create a Tier-1 allowance', () => {
  assert.match(source, /if \(profileError \|\| !profile\)[\s\S]*?throw new Error\('KYC profile is unavailable/);
  assert.doesNotMatch(source, /catch \(err\)[\s\S]*?profile = data/);
});

test('cumulative BUY history query failure cannot be interpreted as zero volume', () => {
  assert.match(source, /if \(error \|\| !Array\.isArray\(buyTrades\)\)[\s\S]*?throw new Error\('Cumulative BUY history is unavailable/);
  assert.doesNotMatch(source, /if \(error \|\| !buyTrades\)[\s\S]*?return 0/);
});

test('missing trade price cannot silently fall back to a one-dollar price', () => {
  assert.match(source, /Number\(trade\.price \?\? trade\.unit_price\)/);
  assert.doesNotMatch(source, /trade\.unit_price \?\? 1\.0/);
  assert.match(source, /incomplete trade; Tier-1 allowance cannot be calculated safely/);
});

test('Tier-1 allowance is only calculated after both profile and complete trade history are verified', () => {
  const profileCheck = source.indexOf("throw new Error('KYC profile is unavailable");
  const historyCall = source.indexOf('await calculateUserCumulativeBuyVolume(supabase, userId)');
  assert.ok(profileCheck >= 0 && historyCall > profileCheck);
  assert.match(source, /canBuy: remainingBuyAllowanceUsd > 0/);
});
