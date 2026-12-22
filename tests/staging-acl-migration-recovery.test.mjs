import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stagingRoot = join(root, 'supabase', 'staging-migrations');
const productionRoot = join(root, 'supabase', 'migrations');

const requestMigration = readFileSync(
  join(stagingRoot, '20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown.sql'),
  'utf8',
);
const workerMigration = readFileSync(
  join(stagingRoot, '20261129030108_step51_withdrawal_worker_rpc_acl_lockdown.sql'),
  'utf8',
);

const requestFunctions = [
  'public.request_withdrawal(text,text,text,numeric,text)',
  'public.request_withdrawal(uuid,text,text,numeric,numeric,text)',
  'public.request_withdrawal_v2(uuid,text,text,numeric,numeric,text)',
  'public.process_withdrawal_request(uuid,numeric,numeric,numeric,text,text)',
];

const workerFunctions = [
  'public.complete_onchain_withdrawal(uuid,text)',
  'public.process_failed_withdrawal(uuid,text)',
  'public.lock_funds_for_withdrawal(uuid,text,numeric)',
  'public.allocate_hot_wallet_nonce(text,text,bigint)',
];

test('recovered Step 51 migration sources remain staging-only and explicitly non-verbatim', () => {
  for (const [version, source] of [
    ['20261129025936', requestMigration],
    ['20261129030108', workerMigration],
  ]) {
    assert.match(source, new RegExp(version));
    assert.match(source, /RECOVERED-EQUIVALENT SOURCE/);
    assert.match(source, /Original operator artifact was not found/);
    assert.match(source, /DO NOT run against production/);
    assert.match(source, /already recorded there/);
  }

  assert.equal(
    existsSync(join(productionRoot, '20261129025936_step51_withdrawal_legacy_rpc_acl_lockdown.sql')),
    false,
    'Step 51 staging source must not appear in the production migration folder',
  );
  assert.equal(
    existsSync(join(productionRoot, '20261129030108_step51_withdrawal_worker_rpc_acl_lockdown.sql')),
    false,
    'Step 51 staging source must not appear in the production migration folder',
  );
});

test('legacy request RPC recovery covers exactly the four documented function signatures', () => {
  for (const signature of requestFunctions) {
    assert.ok(requestMigration.includes(signature), `Missing ${signature}`);
    assert.match(requestMigration, /REVOKE ALL ON FUNCTION/);
    assert.match(requestMigration, /FROM PUBLIC, anon, authenticated/);
    assert.match(requestMigration, /TO service_role/);
  }
  assert.doesNotMatch(requestMigration, /complete_trade\(/);
  assert.doesNotMatch(requestMigration, /allocate_hot_wallet_nonce\(/);
});

test('worker RPC recovery covers completion, failure, fund-lock and nonce legacy signatures', () => {
  for (const signature of workerFunctions) {
    assert.ok(workerMigration.includes(signature), `Missing ${signature}`);
  }
  assert.match(workerMigration, /REVOKE ALL ON FUNCTION/);
  assert.match(workerMigration, /FROM PUBLIC, anon, authenticated/);
  assert.match(workerMigration, /TO service_role/);
  assert.doesNotMatch(workerMigration, /complete_trade\(/);
});

test('both recovered sources preflight exact SECURITY DEFINER owners and abort on missing or changed signatures', () => {
  for (const source of [requestMigration, workerMigration]) {
    assert.match(source, /to_regprocedure\(required\.signature\) IS NULL/);
    assert.match(source, /NOT p\.prosecdef/);
    assert.match(source, /pg_get_userbyid\(p\.proowner\) <> 'postgres'/);
    assert.match(source, /RAISE EXCEPTION/);
    assert.match(source, /NOTIFY pgrst, 'reload schema'/);
    assert.match(source, /COMMIT;/);
  }
});

test('the separate later staging hardening migration supersedes service_role on nonce allocator', () => {
  const later = readFileSync(
    join(stagingRoot, '20261216071932_staging_schema_security_hardening.sql'),
    'utf8',
  );
  assert.match(later, /REVOKE ALL ON FUNCTION public\.allocate_hot_wallet_nonce\(text,text,bigint\)/);
  assert.match(later, /FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(later, /ALTER FUNCTION public\.allocate_hot_wallet_nonce\(text,text,bigint\) SET search_path = ''/);
});
