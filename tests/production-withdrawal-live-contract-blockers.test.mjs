import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const service = readFileSync(new URL("../src/lib/services/withdrawalService.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../src/jobs/withdrawalWorker.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../supabase/migrations/20261130161000_enable_gated_btc_ltc_utxo_withdrawal_contract.sql", import.meta.url), "utf8");
const audit = readFileSync(new URL("../docs/PRODUCTION-STEP-20261031-WITHDRAWAL-RPC-TABLE-CONTRACT-BLOCKERS.md", import.meta.url), "utf8");

test("withdrawal request remains idempotent and fail-closed when replay lookup is unavailable", () => {
  assert.match(service, /'get_withdrawal_idempotency_replay'/);
  assert.match(service, /status: 'IDEMPOTENCY_LOOKUP_UNAVAILABLE'[\s\S]*?statusCode: 503/);
  assert.match(service, /rpc\('request_withdrawal_idempotent'/);
  assert.doesNotMatch(service, /rpc\('request_withdrawal',/);
});

test("worker preserves paired-row, worker-lease and durable-broadcast fencing", () => {
  assert.match(worker, /rpc\('claim_pending_withdrawals',[\s\S]*?p_worker_id: workerId/);
  assert.match(worker, /paired user-facing withdrawal[\s\S]*?refusing to broadcast/i);
  assert.match(worker, /rpc\('record_onchain_withdrawal_broadcast',[\s\S]*?p_worker_id: workerId/);
});

test("BTC/LTC request and claim paths require both application and database feature gates", () => {
  assert.match(service, /ENABLE_UTXO_WITHDRAWALS !== 'true'/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS utxo_withdrawals_enabled boolean NOT NULL DEFAULT false/);
  assert.match(migration, /v_settings\.utxo_withdrawals_enabled IS DISTINCT FROM TRUE/);
  assert.match(migration, /v_platform_settings\.utxo_withdrawals_enabled IS TRUE/);
  assert.match(worker, /process\.env\.ENABLE_UTXO_WITHDRAWALS !== 'true'/);
});

test("the current migration plan preserves the historical schema mismatch as a release gate", () => {
  assert.match(audit, /Current release update — 2026-11-30/);
  assert.match(audit, /global withdrawal kill switch remains active/);
  assert.match(audit, /Do not enable ENABLE_UTXO_WITHDRAWALS/);
});
