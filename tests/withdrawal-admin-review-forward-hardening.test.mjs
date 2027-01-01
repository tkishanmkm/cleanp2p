import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const migrationsDir = join(process.cwd(), 'supabase/migrations');
const name = '20261215073413_harden_withdrawal_admin_review_paired_identity_totals.sql';
const candidate = readFileSync(join(migrationsDir, name), 'utf8');
const guard = candidate.split('v_guard text := $guard$')[1]?.split('$guard$;')[0] ?? '';

test('forward migration is versioned after the previous source migration', () => {
  const versions = readdirSync(migrationsDir)
    .filter((file) => /^\d{14}_.*\.sql$/.test(file))
    .map((file) => Number(file.slice(0, 14)));
  const version = Number(name.slice(0, 14));
  assert.ok(versions.filter((value) => value < version).length > 0);
  assert.ok(version > Math.max(...versions.filter((value) => value < version)));
  assert.match(candidate, /^-- Forward-only[\s\S]*BEGIN;[\s\S]*COMMIT;\s*$/);
});

test('approval and rejection both receive the same exact destination and broadcast-identity guard', () => {
  for (const field of ['v_legacy.destination_address','v_legacy.to_address','v_onchain.to_address','v_legacy.tx_hash','v_legacy.txid','v_onchain.tx_hash']) {
    assert.ok(guard.includes(field), 'missing guard field ' + field);
  }
  assert.match(guard, /IS DISTINCT FROM pg_catalog\.btrim\(v_onchain\.to_address\)/);
  assert.equal((candidate.match(/v_replacement := v_anchor \|\| v_guard/g) || []).length, 2);
});

test('reservation fee and total use network_fee, not the unrelated legacy fee alias', () => {
  assert.match(guard, /coalesce\(v_legacy\.network_fee, 0\)/);
  assert.match(guard, /v_legacy\.amount\s*\+\s*coalesce\(v_legacy\.network_fee, 0\)/);
  assert.doesNotMatch(guard, /coalesce\(v_legacy\.fee,\s*v_legacy\.network_fee/);
  assert.match(guard, /v_onchain\.amount\s*\+\s*coalesce\(\(v_onchain\.metadata->>'fee'\)::numeric, v_onchain\.fee, 0\)/);
  assert.match(guard, /v_legacy\.total_deducted IS NULL/);
  assert.match(guard, /v_legacy\.total_deducted IS DISTINCT FROM/);
  assert.match(guard, /coalesce\(v_onchain\.metadata, '\{\}'::jsonb\) \? 'total_deducted'/);
  assert.match(guard, /metadata->>'total_deducted'\)::numeric IS DISTINCT FROM/);
  assert.match(guard, /v_legacy\.amount IS DISTINCT FROM v_onchain\.amount/);
});

test('candidate fails closed on migration drift and preserves the deployed security contract', () => {
  assert.match(candidate, /to_regprocedure\('public\.approve_withdrawal\(uuid,uuid\)'\)/);
  assert.match(candidate, /to_regprocedure\('public\.reject_withdrawal_pending_approval\(uuid,uuid,text\)'\)/);
  assert.match(candidate, /anchor drifted/);
  assert.match(candidate, /owner\/SECURITY DEFINER\/search_path\/execute grants/);
  assert.match(candidate, /has_function_privilege\('service_role'/);
  assert.match(candidate, /has_function_privilege\('anon'/);
  assert.match(candidate, /has_function_privilege\('authenticated'/);
  assert.match(candidate, /pg_catalog\.pg_get_functiondef/);
  assert.match(candidate, /proacl/);
  assert.doesNotMatch(candidate, /GRANT EXECUTE|REVOKE ALL|ALTER FUNCTION .* OWNER/);
});

test('guard insertion points are before both approval and rejection replay and mutation code', () => {
  const approvalAnchor = candidate.indexOf('v_anchor := $approve_anchor$');
  const rejectionAnchor = candidate.indexOf('v_anchor := $reject_anchor$');
  const approvalExecute = candidate.indexOf('EXECUTE v_definition;', approvalAnchor);
  const rejectionExecute = candidate.indexOf('EXECUTE v_definition;', rejectionAnchor);
  assert.ok(approvalAnchor > 0 && approvalExecute > approvalAnchor);
  assert.ok(rejectionAnchor > approvalExecute && rejectionExecute > rejectionAnchor);
  assert.match(candidate, /before the queued replay return or any financial state mutation/);
  assert.match(candidate, /before rejected replay, status checks,/);
});
test('withdrawal pair guard preflights all 23 referenced database columns and exact types', () => {
  const required = [
    ['withdrawals','destination_address','text'],
    ['withdrawals','to_address','varchar'],
    ['withdrawals','total_deducted','numeric'],
    ['withdrawals','user_id','uuid'],
    ['withdrawals','amount','numeric'],
    ['withdrawals','network_fee','numeric'],
    ['withdrawals','asset_symbol','text'],
    ['withdrawals','asset_code','text'],
    ['withdrawals','token_symbol','varchar'],
    ['withdrawals','asset','text'],
    ['withdrawals','network_code','text'],
    ['withdrawals','network','text'],
    ['withdrawals','chain','varchar'],
    ['withdrawals','tx_hash','varchar'],
    ['withdrawals','txid','text'],
    ['onchain_withdrawals','to_address','varchar'],
    ['onchain_withdrawals','metadata','jsonb'],
    ['onchain_withdrawals','user_id','uuid'],
    ['onchain_withdrawals','amount','numeric'],
    ['onchain_withdrawals','asset_symbol','varchar'],
    ['onchain_withdrawals','network','varchar'],
    ['onchain_withdrawals','fee','numeric'],
    ['onchain_withdrawals','tx_hash','varchar'],
  ];
  assert.equal(required.length, 23);
  for (const [table, column, type] of required) {
    assert.ok(candidate.includes("('" + table + "','" + column + "','" + type + "')"),
      'missing exact type preflight for ' + table + '.' + column);
  }
  assert.match(candidate, /Withdrawal paired-identity guard references missing or incompatible columns/);
});
