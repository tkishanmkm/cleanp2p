import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/lib/kyc.ts', 'utf8');
const settings = readFileSync('src/app/api/user/settings/route.ts', 'utf8');
const migration = readFileSync('supabase/migrations/20261201010000_align_kyc_tier_verification_flags.sql', 'utf8');

test('Tier 2 requires approved status and both Didit verification flags', () => {
  assert.match(source, /rawStatus === 'approved' \|\| rawStatus === 'verified'[\s\S]*?profile\?\.is_verified === true[\s\S]*?profile\?\.id_verified === true/);
  assert.match(settings, /prof\.is_verified === true[\s\S]*?prof\.id_verified === true/);
});

test('canonical database KYC tier RPC uses the same strict verification contract', () => {
  assert.match(migration, /SELECT LOWER\(BTRIM\(COALESCE\(kyc_status, 'none'\)\)\), is_verified, id_verified/);
  assert.match(migration, /v_kyc_status IN \('approved', 'verified'\)[\s\S]*?v_is_verified IS TRUE[\s\S]*?v_id_verified IS TRUE/);
  assert.match(migration, /SECURITY DEFINER[\s\S]*?SET search_path TO ''/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.get_user_kyc_tier\(uuid\) FROM PUBLIC, anon, authenticated/);
});

test('missing verification flags never grant Tier 2 privileges', () => {
  assert.match(source, /profile\?\.is_verified === true/);
  assert.match(source, /profile\?\.id_verified === true/);
  assert.doesNotMatch(source, /return rawStatus === 'approved' \|\| rawStatus === 'verified';/);
});
