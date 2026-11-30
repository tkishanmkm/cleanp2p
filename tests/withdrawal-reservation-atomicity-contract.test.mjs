import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261102195301_repair_withdrawal_end_to_end_contract.sql',
  'utf8',
);
const service = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const worker = readFileSync('src/jobs/withdrawalWorker.ts', 'utf8');

const requestStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.request_withdrawal(');
const requestEnd = migration.indexOf('CREATE OR REPLACE FUNCTION public.request_withdrawal_idempotent(', requestStart);
assert.ok(requestStart >= 0 && requestEnd > requestStart, 'canonical reservation function must exist');
const reservation = migration.slice(requestStart, requestEnd);

const idempotentStart = requestEnd;
const idempotentEnd = migration.indexOf('CREATE OR REPLACE FUNCTION public.check_withdrawal_idempotency(', idempotentStart);
assert.ok(idempotentEnd > idempotentStart, 'canonical idempotent wrapper must exist');
const idempotent = migration.slice(idempotentStart, idempotentEnd);

test('atomic reservation is service-only SECURITY DEFINER with a hardened search_path', () => {
  assert.match(reservation, /SECURITY DEFINER/);
  assert.match(reservation, /SET search_path = ''/);
  assert.match(reservation, /auth\.role\(\) IS DISTINCT FROM 'service_role'/);
  assert.match(reservation, /current_setting\('role', true\) IS DISTINCT FROM 'service_role'/);
});

test('reservation locks the profile and wallet asset rows before calculating and moving liabilities', () => {
  const profileLock = reservation.indexOf('FROM public.profiles');
  const walletLock = reservation.indexOf('FROM public.wallet_assets');
  const balanceUpdate = reservation.indexOf('UPDATE public.wallet_assets');
  assert.ok(profileLock >= 0 && profileLock < walletLock);
  assert.ok(walletLock < balanceUpdate);
  assert.match(reservation, /FROM public\.profiles[\s\S]*?FOR UPDATE/);
  assert.match(reservation, /FROM public\.wallet_assets[\s\S]*?FOR UPDATE/);
  assert.match(reservation, /v_total := p_amount \+ p_fee/);
  assert.match(reservation, /v_available < v_total/);
  assert.match(reservation, /AND coalesce\(balance, 0\) >= v_total/);
  assert.match(reservation, /balance = coalesce\(balance, 0\) - v_total/);
  assert.match(reservation, /in_withdrawal = coalesce\(in_withdrawal, 0\) \+ v_total/);
  assert.match(reservation, /GET DIAGNOSTICS v_rows = ROW_COUNT[\s\S]*?v_rows <> 1/);
});

test('one reservation transaction creates both withdrawal records and one pending ledger leg', () => {
  const balanceUpdate = reservation.indexOf('UPDATE public.wallet_assets');
  const userRecord = reservation.indexOf('INSERT INTO public.withdrawals');
  const chainRecord = reservation.indexOf('INSERT INTO public.onchain_withdrawals');
  const ledgerRecord = reservation.indexOf('INSERT INTO public.ledger_entries');
  assert.ok(balanceUpdate >= 0 && balanceUpdate < userRecord);
  assert.ok(userRecord < chainRecord && chainRecord < ledgerRecord);
  assert.match(reservation, /v_withdrawal_id, p_user_id, v_network, v_asset, p_amount/);
  assert.match(reservation, /v_withdrawal_id, p_user_id, v_network, p_to_address, p_amount/);
  assert.match(reservation, /'withdrawal_pending'/);
  assert.match(reservation, /'withdrawal_reserved'/);
  assert.match(reservation, /'available_delta', -v_total/);
  assert.match(reservation, /'in_withdrawal_after', v_in_withdrawal/);
  assert.match(reservation, /WHEN v_requires_approval THEN 'PENDING_APPROVAL' ELSE 'QUEUED'/);
  assert.match(reservation, /WHEN v_requires_approval THEN 'PENDING_APPROVAL' ELSE 'PENDING'/);
});

test('reservation RPC wrapper makes idempotency state and paired IDs commit atomically', () => {
  assert.match(idempotent, /INSERT INTO public\.financial_idempotency_keys/);
  assert.match(idempotent, /ON CONFLICT \(user_id, idempotency_key\) DO NOTHING/);
  assert.match(idempotent, /v_result := public\.request_withdrawal\(/);
  assert.match(idempotent, /UPDATE public\.onchain_withdrawals[\s\S]*?WHERE id = v_withdrawal_id/);
  assert.match(idempotent, /UPDATE public\.withdrawals[\s\S]*?WHERE id = v_withdrawal_id/);
  assert.match(idempotent, /UPDATE public\.financial_idempotency_keys[\s\S]*?status = 'COMPLETED'/);
  assert.match(idempotent, /RETURN v_result[\s\S]*?idempotent_replay/);
  assert.match(idempotent, /SECURITY DEFINER[\s\S]*?SET search_path = ''/);
  assert.match(idempotent, /Service role required for withdrawal idempotency/);
});

test('customer route calls only the canonical idempotent reservation RPC and exact decimal values', () => {
  assert.match(service, /rpc\('request_withdrawal_idempotent'/);
  assert.match(service, /p_amount: strictAmount\.decimal/);
  assert.match(service, /p_fee: feeInfo\.feeCryptoText/);
  assert.doesNotMatch(service, /rpc\('request_withdrawal'\s*,/);
});

test('worker cannot broadcast without a claimed row and a dispatchable paired record', () => {
  const claim = worker.indexOf("rpc('claim_pending_withdrawals'");
  const paired = worker.indexOf(".from('withdrawals')", claim);
  const branch = worker.indexOf('// BRANCH A: TRON Network');
  assert.ok(claim >= 0 && claim < paired && paired < branch);
  assert.match(worker, /p_worker_id: workerId/);
  assert.match(worker, /PAIRED_WITHDRAWAL_RECORD_UNAVAILABLE/);
  assert.match(worker, /PAIRED_WITHDRAWAL_STATUS_NOT_DISPATCHABLE/);
  assert.match(worker, /checkCircuitBreakers\(\)/);
});

console.log('NOTE: local source contracts complement the production catalog review; a rollback-only data integration was blocked by auth.users table ownership and was not represented as a pass.');
