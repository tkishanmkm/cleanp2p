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


test('Tier 2 requires approved status and both Didit verification flags', () => {
  assert.match(source, /rawStatus === 'approved' \|\| rawStatus === 'verified'[\s\S]*?profile\?\.is_verified === true[\s\S]*?profile\?\.id_verified === true/);
});

test('Settings and canonical database KYC tier share the same strict verification contract', () => {
  const settings = readFileSync('src/app/api/user/settings/route.ts', 'utf8');
  const migration = readFileSync('supabase/migrations/20261201010000_align_kyc_tier_verification_flags.sql', 'utf8');
  assert.match(settings, /prof\.is_verified === true[\s\S]*?prof\.id_verified === true/);
  assert.match(migration, /SELECT[\s\S]*LOWER\(BTRIM\(COALESCE\(kyc_status, 'none'\)\)\)[\s\S]*COALESCE\(is_verified, false\)[\s\S]*COALESCE\(id_verified, false\)/);
  assert.match(migration, /v_kyc_status IN \('approved', 'verified'\)[\s\S]*?v_is_verified IS TRUE[\s\S]*?v_id_verified IS TRUE/);
  assert.match(migration, /SECURITY DEFINER[\s\S]*?SET search_path TO ''/);
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.get_user_kyc_tier\(uuid\) TO service_role/);
});

test('missing verification flags never grant Tier 2 privileges', () => {
  assert.match(source, /profile\?\.is_verified === true/);
  assert.match(source, /profile\?\.id_verified === true/);
  assert.doesNotMatch(source, /return rawStatus === 'approved' \|\| rawStatus === 'verified';/);
});
