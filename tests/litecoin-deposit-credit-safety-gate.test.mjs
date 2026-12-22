import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261222062441_disable_ltc_onchain_deposit_credit.sql'), 'utf8');
test('LTC on-chain deposits remain database-blocked until Didit KYT is live-verified and release is approved', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.reject_ltc_onchain_deposits_disabled/i);
  assert.match(migration, /LANGUAGE plpgsql/i);
  assert.doesNotMatch(migration, /SECURITY DEFINER/i);
  assert.match(migration, /SET search_path\s*(?:TO|=)\s*''/i);
  assert.match(migration, /BEFORE INSERT OR UPDATE OF\s+network, asset_symbol, asset, asset_code, network_code, status\s+ON public\.onchain_deposits/i);
  assert.match(migration, /LTC/i);
  assert.match(migration, /RAISE EXCEPTION/i);
  assert.match(migration, /USING ERRCODE = '23514'/i);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.reject_ltc_onchain_deposits_disabled\(\)\s+FROM PUBLIC, anon, authenticated, service_role/i);
  assert.doesNotMatch(migration, /GRANT EXECUTE ON FUNCTION public\.reject_ltc_onchain_deposits_disabled/i);
});
