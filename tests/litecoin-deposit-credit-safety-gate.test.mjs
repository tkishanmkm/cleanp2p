import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261222062441_disable_ltc_onchain_deposit_credit.sql'), 'utf8');
const releaseMigration = readFileSync(resolve(process.cwd(), 'supabase/migrations/20261222190000_allow_didit_ltc_kyt_behind_flag.sql'), 'utf8');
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


test('Didit Litecoin release remains default-deny and requires complete, fresh provider evidence', () => {
  assert.match(releaseMigration, /INSERT INTO public\\.system_settings[\\s\\S]*'didit_ltc_kyt_enabled'[\\s\\S]*'false'::jsonb/i);
  assert.match(releaseMigration, /ON CONFLICT \\(key\\) DO UPDATE[\\s\\S]*value = 'false'::jsonb/i);
  assert.match(releaseMigration, /setting\\.key = 'didit_ltc_kyt_enabled'/i);
  assert.match(releaseMigration, /screening\\.provider_name = 'didit'/i);
  assert.match(releaseMigration, /screening\\.transaction_decision = 'allow'/i);
  assert.match(releaseMigration, /screening\\.transaction_risk_level = 'low'/i);
  assert.match(releaseMigration, /screening\\.transaction_risk_score >= 10/i);
  assert.match(releaseMigration, /screening\\.transaction_risk_score < 25/i);
  assert.match(releaseMigration, /screening\\.reason_codes @> ARRAY\\['DIDIT_KYT_CLEAR'\\]/i);
  assert.match(releaseMigration, /screening\\.raw_response_sha256 ~ '\\^\\[a-f0-9\\]\\{64\\}\\$'/i);
  assert.match(releaseMigration, /screening\\.expires_at IS NOT NULL/i);
  assert.match(releaseMigration, /screening\\.block_hash IS NOT NULL/i);
  assert.match(releaseMigration, /screening\\.partial_evidence IS FALSE/i);
  assert.match(releaseMigration, /screening\\.deprecated_endpoint_detected IS FALSE/i);
  assert.match(releaseMigration, /screening\\.provider_contract_version = 'didit-managed-crypto-screening-2026-12-17'/i);
  assert.match(releaseMigration, /screening\\.policy_version = 'didit-ltc-kyt-2026-12-22'/i);
  assert.match(releaseMigration, /REVOKE ALL ON FUNCTION public\\.guard_onchain_deposit_credit_requires_kyt\\(\\) FROM PUBLIC, anon, authenticated, service_role/i);
  assert.doesNotMatch(releaseMigration, /UPDATE public\\.system_settings[\\s\\S]*didit_ltc_kyt_enabled[\\s\\S]*'true'::jsonb/i);
});
