import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261211034246_fingerprint_bound_wallet_provisioning_20261211130000.sql',
  'utf8',
);

test('wallet provisioning requires all four account-level BIP-32 fingerprints', () => {
  for (const name of ['evm', 'tron', 'btc', 'ltc']) {
    assert.match(migration, new RegExp('p_' + name + '_xpub_fingerprint'));
  }
  assert.match(migration, /\[0-9a-f\]\{8\}/);
  assert.match(migration, /xpub_fingerprint IS DISTINCT FROM p_btc_xpub_fingerprint/);
  assert.match(migration, /xpub_fingerprint IS DISTINCT FROM p_evm_xpub_fingerprint/);
  assert.match(migration, /xpub_fingerprint IS DISTINCT FROM p_tron_xpub_fingerprint/);
  assert.match(migration, /xpub_fingerprint IS DISTINCT FROM p_ltc_xpub_fingerprint/);
});

test('provisioning creates only zero-balance canonical wallet_assets rows', () => {
  assert.match(migration, /INSERT INTO public\.wallet_assets/);
  assert.match(migration, /\(p_user_id, 'BTC', 0, 0, 0, 0, 0, 0, NOW\(\), NOW\(\)\)/);
  assert.match(migration, /\(p_user_id, 'ETH', 0, 0, 0, 0, 0, 0, NOW\(\), NOW\(\)\)/);
  assert.match(migration, /\(p_user_id, 'LTC', 0, 0, 0, 0, 0, 0, NOW\(\), NOW\(\)\)/);
  assert.match(migration, /\(p_user_id, 'USDT', 0, 0, 0, 0, 0, 0, NOW\(\), NOW\(\)\)/);
  assert.match(migration, /ON CONFLICT \(user_id, asset_symbol\) DO NOTHING/);
  assert.doesNotMatch(migration, /UPDATE public\.wallet_assets[\s\S]*?SET balance\s*=/);
});

test('legacy six-argument provisioning cannot be called by service_role', () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.provision_user_wallets_atomic\(uuid,integer,text,text,text,text\)[\s\S]*FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.provision_user_wallets_atomic\(uuid,integer,text,text,text,text,text,text,text,text\)[\s\S]*TO service_role, postgres/);
});

test('readiness uses canonical wallet_assets instead of legacy user_wallets as a blocker', () => {
  assert.match(migration, /v_old TEXT := 'IF v_wallets = 0 OR v_wallet_assets = 0 OR v_user_wallets = 0 THEN'/);
  assert.match(migration, /v_new TEXT := 'IF v_wallets = 0 OR v_wallet_assets = 0 THEN'/);
});
