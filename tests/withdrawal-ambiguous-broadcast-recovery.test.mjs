import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const worker = readFileSync(join(root, 'src/jobs/withdrawalWorker.ts'), 'utf8');
const sharedNonce = readFileSync(
  join(root, 'supabase/migrations/20261129053505_fence_shared_evm_nonce_recovery_claims.sql'),
  'utf8',
);
const staleNonceIdentity = readFileSync(
  join(root, 'supabase/migrations/20261129061544_require_exact_reserved_nonce_for_stale_processing_claims.sql'),
  'utf8',
);
const durableBroadcast = readFileSync(
  join(root, 'supabase/migrations/20261102212707_durable_withdrawal_broadcasts.sql'),
  'utf8',
);

test('existing durable broadcast record is recovered before any fresh signing or nonce allocation', () => {
  const start = worker.indexOf("const { data: existingBroadcast");
  const end = worker.indexOf('isLocalCheckStage = true;', start);
  const recovery = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(recovery, /if \(existingBroadcast\)/);
  assert.match(recovery, /broadcastTransaction\(persistedBytes\)/);
  assert.match(recovery, /broadcastSignedTrc20Transfer\(signedTron\)/);
  assert.match(recovery, /record_onchain_withdrawal_broadcast/);
  assert.doesNotMatch(recovery, /allocateEvmNonce\(/);
  assert.doesNotMatch(recovery, /signer\.signTransaction\(/);
  assert.match(recovery, /verifyPersistedEvmWithdrawalPayload/);
  assert.match(recovery, /verifyDurableTronWithdrawalPayload/);
});

test('fresh signing is reachable only after a successful durable-record lookup returns no row', () => {
  const start = worker.indexOf("const { data: existingBroadcast");
  const noRecord = worker.indexOf('isLocalCheckStage = true;', start);
  const allocate = worker.indexOf('allocateEvmNonce(', noRecord);
  const sign = worker.indexOf('signer.signTransaction(', allocate);
  assert.ok(start >= 0 && noRecord > start && allocate > noRecord && sign > allocate);
  assert.match(worker.slice(start, noRecord), /if \(existingBroadcast\)/);
});

test('ambiguous broadcast errors retain funds and never enter the verified-unbroadcast refund branch', () => {
  const start = worker.indexOf('} catch (err: any)', worker.indexOf('provider.broadcastTransaction(String(durableEvmPayload.signed_tx))'));
  const end = worker.indexOf('type VerifiedEvmWithdrawalReceiptProof', start);
  const catcher = worker.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(catcher, /if \(isLocalCheckStage\)/);
  assert.match(catcher, /process_failed_withdrawal_with_dispatch_lease/);
  assert.match(catcher, /mark_withdrawal_ambiguous_broadcast/);
  assert.match(catcher, /p_tx_hash: broadcastTxHash/);
  assert.match(catcher, /status: 'AMBIGUOUS_BROADCAST'/);
  const ambiguousBranch = catcher.slice(catcher.indexOf('} else {'));
  assert.doesNotMatch(ambiguousBranch, /process_failed_withdrawal/);
  assert.match(ambiguousBranch, /No automatic refund or replacement transaction was attempted/);
});

test('database ambiguous transition requires exact persisted bytes and active worker lease', () => {
  const start = durableBroadcast.indexOf('CREATE OR REPLACE FUNCTION public.mark_withdrawal_ambiguous_broadcast');
  const end = durableBroadcast.indexOf('$function$;', start);
  const fn = durableBroadcast.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(fn, /worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(fn, /lease_expires_at <= pg_catalog\.clock_timestamp\(\)/);
  assert.match(fn, /v_payload\.worker_id IS DISTINCT FROM p_worker_id/);
  assert.match(fn, /lower\(v_payload\.tx_hash\) IS DISTINCT FROM v_hash/);
  assert.match(fn, /SET status = 'RECOVERY_REQUIRED'/);
  assert.match(fn, /SET status = 'AMBIGUOUS_BROADCAST'/);
  assert.match(fn, /SET status = 'RECOVERY_REQUIRED'[\s\S]*?onchain_withdrawal_nonce_reservations/);
  assert.doesNotMatch(fn, /process_failed_withdrawal/);
});

test('EVM recovery claims are ordered by the shared nonce stream and blocked by unresolved incidents', () => {
  assert.match(sharedNonce, /CREATE OR REPLACE FUNCTION public\.evm_hot_wallet_nonce_recovery_allowed/);
  assert.match(sharedNonce, /prior\.nonce <= p_nonce/);
  assert.match(sharedNonce, /prior\.nonce = p_nonce/);
  assert.match(sharedNonce, /NOT IN \('CONFIRMED', 'FAILED', 'RELEASED'\)/);
  assert.match(sharedNonce, /onchain_withdrawal_nonce_incidents incident[\s\S]*?incident\.status = 'OPEN'/);
  assert.match(sharedNonce, /evm_gas_funding_nonce_incidents incident[\s\S]*?incident\.status = 'OPEN'/);
  assert.match(sharedNonce, /evm_hot_wallet_nonce_recovery_allowed\(/);
});

test('stale PROCESSING retries require no signed state and an exact RESERVED nonce identity', () => {
  assert.match(staleNonceIdentity, /WITHDRAWAL_STALE_PROCESSING_NONCE_STATE_GATE/);
  assert.match(staleNonceIdentity, /WITHDRAWAL_STALE_PROCESSING_NONCE_IDENTITY_GATE/);
  assert.match(staleNonceIdentity, /w\.nonce IS NULL[\s\S]*?OR EXISTS/);
  assert.match(staleNonceIdentity, /upper\(r\.network\) = upper\(w\.network\)/);
  assert.match(staleNonceIdentity, /r\.nonce = w\.nonce/);
  assert.match(staleNonceIdentity, /upper\(r\.status\) = 'RESERVED'/);
  assert.match(staleNonceIdentity, /Canonical withdrawal nonce has no matching reservation/);
  assert.match(staleNonceIdentity, /Canonical withdrawal nonce does not match its reservation/);
});

test('recovery never replaces an existing durable EVM transaction when nonce is consumed or shared stream is unresolved', () => {
  const preserve = readFileSync(
    join(root, 'supabase/migrations/20261129053433_preserve_reserved_withdrawal_nonces.sql'),
    'utf8',
  );
  assert.match(preserve, /Reserved nonce is already consumed on-chain; automatic re-signing is prohibited/);
  assert.match(preserve, /A durable broadcast record already exists; replacement signing is prohibited/);
  assert.match(preserve, /Nonce reservation is no longer unsigned; exact durable transaction recovery is required/);
  assert.match(sharedNonce, /unresolved or conflicting earlier hot-wallet nonce/);
});
