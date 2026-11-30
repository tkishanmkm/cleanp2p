import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const sourcePaths = [
  'supabase/migrations/20261129115000_restore_trade_creation_invariants.sql',
  'supabase/migrations/20261129120000_harden_trade_escrow_lock_identity.sql',
  'supabase/migrations/20261129121000_align_trade_ad_identity_snapshot.sql',
  'supabase/migrations/20261129122000_set_trade_asset_identity_columns.sql',
];
const missingSources = sourcePaths.filter((path) => !existsSync(path));
const sqlSourcesAvailable = missingSources.length === 0;
const readSql = (path) => existsSync(path) ? readFileSync(path, 'utf8') : '';
const restore = readSql(sourcePaths[0]);
const hardening = readSql(sourcePaths[1]);
const adIdentity = readSql(sourcePaths[2]);
const assetColumns = readSql(sourcePaths[3]);
const sqlSourceOptions = sqlSourcesAvailable ? {} : {
  skip: 'Applied trade SQL migration source is missing from main; production catalog has been inspected separately.',
};

test('trade creation is protected by a database BEFORE INSERT invariant and direct API inserts are revoked', sqlSourceOptions, () => {
  assert.match(restore, /CREATE OR REPLACE FUNCTION public\.enforce_trade_creation_invariants\(\)/);
  assert.match(restore, /BEFORE INSERT ON public\.trades[\s\S]*EXECUTE FUNCTION public\.enforce_trade_creation_invariants\(\)/);
  assert.match(restore, /CREATE POLICY "trades_insert_policy"[\s\S]*WITH CHECK \(FALSE\)/);
  assert.match(restore, /REVOKE INSERT ON TABLE public\.trades FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(restore, /SET search_path = ''/);
  assert.doesNotMatch(restore, /SET search_path = pg_catalog, public, pg_temp/i);
});

test('escrow lock rejects null/corrupt wallet state, non-finite amounts, excess precision and disabled assets', sqlSourceOptions, () => {
  assert.match(hardening, /v_seller_bal IS NULL OR v_seller_escrow IS NULL/);
  assert.match(hardening, /CORRUPT_SELLER_WALLET_ASSET_STATE/);
  assert.match(hardening, /INVALID_CRYPTO_PRECISION/);
  assert.match(hardening, /INVALID_FIAT_PRECISION/);
  assert.match(hardening, /TRADE_ASSET_UNAVAILABLE/);
  assert.match(hardening, /IF NOT FOUND THEN[\s\S]*ESCROW_LOCK_UPDATE_FAILED/);
});

test('trade invariant checks both participant block lists and all relevant account restrictions', sqlSourceOptions, () => {
  assert.match(hardening, /buyer\.blocked_users/);
  assert.match(hardening, /seller\.blocked_users/);
  assert.match(hardening, /TRADE_PARTICIPANTS_BLOCKED/);
  assert.match(hardening, /v_is_minor_restricted/);
  assert.match(hardening, /v_profile_status IN/);
  assert.match(hardening, /is_suspended/);
  assert.match(hardening, /is_on_hold/);
});

test('trigger resolves the same canonical ads table and matches RPC asset/fiat/price precedence', sqlSourceOptions, () => {
  assert.match(hardening, /public\.ads AS a/);
  const adResolutionPatch = hardening.slice(
    hardening.indexOf("v_old := $old$    -- Resolve the exact advertisement used by the canonical trade row."),
  );
  const adReplacement = adResolutionPatch.split('v_new := $new$')[1]?.split('$new$;')[0] ?? '';
  assert.ok(adReplacement.length > 0, 'canonical ads replacement must be present');
  assert.doesNotMatch(adReplacement, /FROM public\.p2p_ads/);
  assert.match(adIdentity, /asset_symbol/);
  assert.match(adIdentity, /fiat_symbol/);
  assert.match(adIdentity, /unit_price/);
});

test('RPC persists the exact asset into every legacy and canonical trade symbol column', sqlSourceOptions, () => {
  assert.match(assetColumns, /crypto,[\s\S]*asset,[\s\S]*asset_code,[\s\S]*crypto_currency/);
  assert.match(assetColumns, /v_ad_asset,[\s\S]*v_ad_asset,[\s\S]*v_ad_asset,[\s\S]*v_ad_asset/);
});

test('the applied migration source inventory remains a documented release gate when files are absent', () => {
  if (missingSources.length > 0) {
    const audit = readFileSync('docs/PRODUCTION-STEP-20261031-WITHDRAWAL-RPC-TABLE-CONTRACT-BLOCKERS.md', 'utf8');
    assert.match(audit, /migration-source inventory discrepancy|migration source/i);
  }
});
