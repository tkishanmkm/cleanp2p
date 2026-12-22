import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const worker = readFileSync(new URL("../src/jobs/withdrawalWorker.ts", import.meta.url), "utf8");
const helper = readFileSync(new URL("../src/lib/blockchain/utxo-withdrawal.ts", import.meta.url), "utf8");
const validation = readFileSync(new URL("../src/lib/withdrawal-validation.ts", import.meta.url), "utf8");
const service = readFileSync(new URL("../src/lib/services/withdrawalService.ts", import.meta.url), "utf8");
const fees = readFileSync(new URL("../src/lib/withdrawal-fee-quote.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/20261130161402_enable_gated_btc_ltc_utxo_withdrawal_contract.sql", import.meta.url), "utf8");

test("BTC/LTC request validation is network-specific and uses eight decimal places", () => {
  assert.match(validation, /case 'BTC': return \['BTC'\]/);
  assert.match(validation, /case 'LTC': return \['LTC'\]/);
  assert.match(validation, /normalizedAsset === 'BTC' \|\| normalizedAsset === 'LTC'\) return 8/);
  assert.match(validation, /bitcoin\.address\.toOutputScript\(clean, selectedNetwork\)/);
});

test("BTC/LTC service request creation has a separate fail-closed application feature flag", () => {
  assert.match(service, /ENABLE_UTXO_WITHDRAWALS !== 'true'/);
  assert.match(service, /UTXO_WITHDRAWALS_DISABLED/);
  assert.match(fees, /estimateUtxoWithdrawalFee\(network as 'BTC' \| 'LTC'\)/);
  assert.match(fees, /Math\.min\(Number\(amountText\) \* withdrawalAssetPrice \* 0\.2, 25\)/);
});

test("UTXO input selection requires two providers and identical verified parent bytes", () => {
  assert.match(helper, /getUtxoHotWalletAddress\(network\)/);
  assert.match(helper, /fetchProviderUtxos\(primary, hotWalletAddress\)/);
  assert.match(helper, /fetchProviderUtxos\(secondary, hotWalletAddress\)/);
  assert.match(helper, /primaryHex !== secondaryHex/);
  assert.match(helper, /verifyParentOutput\(input, primaryHex, hotWalletScript\)/);
  assert.match(helper, /const MIN_INPUT_CONFIRMATIONS = 2/);
  assert.match(helper, /status\.block_height/);
  assert.match(helper, /tipHeight - Number\(blockHeight\) \+ 1/);
  assert.match(helper, /confirmations < MIN_INPUT_CONFIRMATIONS/);
});

test("UTXO signer binds WIF to a configured P2WPKH hot-wallet address and validates signed output intent", () => {
  assert.match(helper, /getUtxoHotWalletCredentials\(network\)/);
  assert.match(helper, /ECPair\.fromWIF\(wif, selectedNetwork\)/);
  assert.match(helper, /payment\.address !== address/);
  assert.match(helper, /bitcoin\.payments\.p2wpkh/);
  assert.match(helper, /verifyBitcoinLikeSignedIntent\(/);
  assert.match(helper, /wallet\.keyPair\.privateKey\?\.fill\(0\)/);
});

test("worker reserves shared UTXOs before durable signing and broadcasts only persisted bytes", () => {
  const start = worker.indexOf("// BRANCH B: BTC/LTC UTXO withdrawals.");
  const end = worker.indexOf("// BRANCH C: EVM Networks", start);
  assert.ok(start >= 0 && end > start);
  const branch = worker.slice(start, end);
  const reserveAt = branch.indexOf("'reserve_utxos_for_withdrawal'");
  const persistAt = branch.indexOf("'persist_signed_utxo_withdrawal'");
  const broadcastAt = branch.indexOf("broadcastSignedUtxoWithdrawal({");
  const recordAt = branch.indexOf("'record_onchain_withdrawal_broadcast'");
  assert.ok(reserveAt > 0 && persistAt > reserveAt && broadcastAt > persistAt && recordAt > broadcastAt);
  assert.match(branch, /isLocalCheckStage = false;[\s\S]*?reserve_utxos_for_withdrawal/);
  assert.match(branch, /durableUtxo\.signed_tx/);
});

test("durable BTC/LTC recovery verifies manifest, transaction bytes, and reservation ownership", () => {
  assert.match(worker, /verifyDurableUtxoWithdrawalPayload\(withdrawal, existingBroadcast\)/);
  assert.match(worker, /DURABLE_UTXO_RESERVATION_MANIFEST_MISMATCH/);
  assert.match(worker, /hashSignedUtxoBytes\(rawTransactionHex\)/);
  assert.match(worker, /broadcastSignedUtxoWithdrawal\(/);
});

test("database schema and both request/claim RPCs keep UTXO withdrawals disabled by default", () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS utxo_withdrawals_enabled boolean NOT NULL DEFAULT false/);
  assert.match(migration, /v_settings\.utxo_withdrawals_enabled IS DISTINCT FROM TRUE/);
  assert.match(migration, /v_platform_settings\.utxo_withdrawals_enabled IS TRUE/);
  assert.match(migration, /WHEN v_asset IN \('BTC', 'LTC'\) THEN 8/);
  assert.match(migration, /w\.network = 'BTC'/);
  assert.match(migration, /w\.network = 'LTC'/);
  assert.match(migration, /pg_catalog\.strpos\(/);
  assert.doesNotMatch(migration, /pg_catalog\.position\(/);
});

test("UTXO provider defaults are public and HTTPS-host allowlisted", () => {
  assert.match(helper, /https:\/\/mempool\.space\/api/);
  assert.match(helper, /https:\/\/blockstream\.info\/api/);
  assert.match(helper, /https:\/\/litecoinspace\.org\/api/);
  assert.match(helper, /https:\/\/api\.blockcypher\.com\/v1\/ltc\/main/);
  assert.match(helper, /parsed\.protocol !== 'https:'/);
});

test("UTXO provider bodies and durable broadcasts are byte-bounded before parsing or broadcasting", () => {
  for (const expression of [
    'readBoundedResponseText(response, maxBytes)',
    'readBoundedResponseText(tipResponse, 32)',
    'readBoundedResponseText(response, MAX_UTXO_TRANSACTION_HEX_LENGTH)',
    'readBoundedResponseText(response, 128)',
    'isValidHexBytes(params.rawTransactionHex, MAX_UTXO_TRANSACTION_HEX_LENGTH)',
    'isValidHexBytes(rawTransactionHex, MAX_UTXO_TRANSACTION_HEX_LENGTH)',
  ]) assert.ok(helper.includes(expression), expression);
  assert.equal(helper.includes('response.text()'), false);
});
