import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const reserveMigration = readFileSync(
  'supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql',
  'utf8',
);
const replayMigration = readFileSync(
  'supabase/migrations/20261129035607_restore_withdrawal_idempotency_replay.sql',
  'utf8',
);
const tableAclMigration = readFileSync(
  'supabase/migrations/20261129035735_lock_financial_idempotency_store_to_service_role.sql',
  'utf8',
);
const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const retryStore = readFileSync('src/lib/withdrawal-idempotency-store.ts', 'utf8');
const walletContext = readFileSync('src/context/wallet-context.tsx', 'utf8');
const walletHelper = readFileSync('src/lib/wallet.ts', 'utf8');

const routes = [
  'src/app/api/withdraw/route.ts',
  'src/app/api/withdrawals/request/route.ts',
  'src/app/api/wallet/withdraw/route.ts',
].map((path) => readFileSync(path, 'utf8'));

function extractFunction(source, functionName, nextName) {
  const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${functionName}(`);
  const end = source.indexOf(`CREATE OR REPLACE FUNCTION public.${nextName}(`, start + 1);
  assert.ok(start >= 0 && end > start, `expected ${functionName} function definition`);
  return source.slice(start, end);
}

function extractFingerprintObject(functionSource) {
  const start = functionSource.indexOf('v_request := pg_catalog.jsonb_build_object(');
  assert.ok(start >= 0, 'JSON request fingerprint source must exist');
  const closing = /\n\s*\);/.exec(functionSource.slice(start));
  assert.ok(closing, 'JSON request fingerprint object must close');
  return functionSource.slice(start, start + closing.index + closing[0].length).replace(/\s+/g, ' ').trim();
}

const reservationWrapper = extractFunction(
  reserveMigration,
  'request_withdrawal_idempotent',
  'check_withdrawal_idempotency',
);
const replayFunction = replayMigration.slice(
  replayMigration.indexOf('CREATE OR REPLACE FUNCTION public.get_withdrawal_idempotency_replay('),
  replayMigration.indexOf('ALTER FUNCTION public.get_withdrawal_idempotency_replay('),
);

test('reservation and replay calculate the exact same canonical SHA-256 intent fingerprint', () => {
  assert.equal(extractFingerprintObject(reservationWrapper), extractFingerprintObject(replayFunction));
  assert.match(reservationWrapper, /pg_catalog\.sha256\(pg_catalog\.convert_to\(v_request::text, 'UTF8'\)\)/);
  assert.match(replayFunction, /pg_catalog\.sha256\(pg_catalog\.convert_to\(v_request::TEXT, 'UTF8'\)\)/);
  for (const field of ["'user_id'", "'network'", "'to_address'", "'amount'", "'asset'"]) {
    assert.ok(extractFingerprintObject(reservationWrapper).includes(field));
  }
  assert.doesNotMatch(extractFingerprintObject(reservationWrapper), /fee|usd_equivalent/);
});

test('exact replay returns the saved response; changed intent and in-progress requests fail closed', () => {
  assert.match(replayFunction, /FROM public\.financial_idempotency_keys[\s\S]*?WHERE user_id = p_user_id[\s\S]*?AND idempotency_key = p_idempotency_key[\s\S]*?FOR UPDATE/);
  assert.match(replayFunction, /RETURN pg_catalog\.jsonb_build_object\('found', FALSE\)/);
  assert.match(replayFunction, /v_existing\.action_type IS DISTINCT FROM 'withdrawal_request'[\s\S]*?v_existing\.request_hash IS DISTINCT FROM v_request_hash/);
  assert.match(replayFunction, /USING ERRCODE = '23505'/);
  assert.match(replayFunction, /'found', TRUE,[\s\S]*?'response', v_existing\.response_payload[\s\S]*?idempotent_replay/);
  assert.match(replayFunction, /USING ERRCODE = '55P03'/);
});

test('replay lookup and atomic reservation are SECURITY DEFINER, empty-search-path, service-only RPCs', () => {
  assert.match(replayFunction, /SECURITY DEFINER[\s\S]*?SET search_path = ''/);
  assert.match(replayFunction, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(replayMigration, /REVOKE ALL ON FUNCTION public\.get_withdrawal_idempotency_replay[\s\S]*?FROM PUBLIC, anon, authenticated, supabase_auth_admin/);
  assert.match(replayMigration, /GRANT EXECUTE ON FUNCTION public\.get_withdrawal_idempotency_replay[\s\S]*?TO service_role, postgres/);
  assert.match(reservationWrapper, /SECURITY DEFINER[\s\S]*?SET search_path = ''/);
  assert.match(reservationWrapper, /Service role required for withdrawal idempotency/);
});

test('the idempotency record is unique per user/key and both operation mirrors have unique operation identity', () => {
  assert.match(reservationWrapper, /ON CONFLICT \(user_id, idempotency_key\) DO NOTHING/);
  assert.match(reservationWrapper, /UPDATE public\.onchain_withdrawals[\s\S]*?SET idempotency_key = p_user_id::text \|\| ':' \|\| p_idempotency_key/);
  assert.match(reservationWrapper, /UPDATE public\.withdrawals[\s\S]*?SET idempotency_key = p_user_id::text \|\| ':' \|\| p_idempotency_key/);
  assert.match(reservationWrapper, /GET DIAGNOSTICS v_rows = ROW_COUNT[\s\S]*?v_rows <> 1/);
  assert.match(tableAclMigration, /REVOKE ALL PRIVILEGES ON TABLE public\.financial_idempotency_keys[\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(tableAclMigration, /GRANT SELECT, INSERT, UPDATE, DELETE[\s\S]*?TO service_role/);
  assert.match(tableAclMigration, /DROP POLICY IF EXISTS "Users can read own idempotency keys"/);
});

test('withdrawal service requires and validates the key, performs replay before market quotes and reserves through one RPC', () => {
  const validation = service.indexOf("typeof input.idempotencyKey !== 'string'");
  const replay = service.indexOf("'get_withdrawal_idempotency_replay'");
  const quote = service.indexOf('resolveAuthoritativeWithdrawalFee(');
  const reserve = service.indexOf("rpc('request_withdrawal_idempotent'");
  assert.ok(validation >= 0 && validation < replay && replay < quote && quote < reserve);
  assert.match(service, /input\.idempotencyKey\.length < 16/);
  assert.match(service, /input\.idempotencyKey\.length > 128/);
  assert.match(service, /replayLookup\.found === true[\s\S]*?withdrawalId: savedWithdrawalId/);
  assert.match(service, /IDEMPOTENCY_LOOKUP_UNAVAILABLE/);
  assert.match(service, /p_idempotency_key: input\.idempotencyKey/);
  assert.doesNotMatch(service, /rpc\('request_withdrawal'\s*,/);
});

test('browser retry keys are user-scoped, persisted before submission and reused until definite success', () => {
  assert.match(retryStore, /intentHash\(userId, fingerprint\)/);
  assert.match(retryStore, /crypto\.randomUUID\(\)/);
  assert.match(retryStore, /storage\.setItem\(storageKey, JSON\.stringify\(record\)\)/);
  assert.match(retryStore, /navigator\.locks\.request/);
  assert.match(walletContext, /JSON\.stringify\(\[asset, chain, toAddress\.trim\(\), exactAmount\.decimal\]\)/);
  assert.match(walletContext, /'x-idempotency-key': idempotencyKey/);
  assert.match(walletContext, /clearPendingWithdrawalKey\(userId, withdrawalFingerprint, idempotencyKey\)/);
  assert.match(walletContext, /if \(balances\[asset\]\.available < totalDeduction && !retry\.reused\)/);
  assert.match(walletHelper, /getOrCreatePendingWithdrawalKey\(user\.id, withdrawalFingerprint\)/);
});

test('all supported withdrawal API aliases feed the same canonical service and pass the idempotency key', () => {
  for (const [index, route] of routes.entries()) {
    assert.match(route, /import \{ executeCanonicalWithdrawal \} from '@\/lib\/services\/withdrawalService'/, `route ${index} imports canonical service`);
    assert.match(route, /headers\.get\('x-idempotency-key'\)/, `route ${index} reads header key`);
    assert.match(route, /idempotencyKey: idempotencyKey \|\| body\.idempotencyKey/, `route ${index} forwards header/body key`);
    assert.match(route, /executeCanonicalWithdrawal\(/, `route ${index} uses canonical implementation`);
  }
});

console.log('PASS: canonical withdrawal idempotency and unique operation identity contract.');
console.log('NOTE: static contract plus live catalog/read-only lookup verification; a row-backed duplicate/replay integration still requires an owner-controlled isolated database fixture.');
