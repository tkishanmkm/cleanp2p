import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const sql = readFileSync(
  'supabase/migrations/20261219213000_enforce_one_open_dispute_per_trade.sql',
  'utf8',
);

assert.match(sql, /BEGIN;[\s\S]*COMMIT;/i);
assert.match(sql, /Duplicate open dispute cases exist/i);
assert.match(sql, /DUPLICATE_OPEN_DISPUTES_REQUIRE_MANUAL_RECONCILIATION/);
assert.match(sql, /GROUP BY trade_id[\s\S]*HAVING COUNT\(\*\) > 1/i);
assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS disputes_one_open_per_trade_uidx/i);
assert.match(sql, /ON public\.disputes \(trade_id\)/i);
assert.match(sql, /WHERE status = 'open'::public\.dispute_status/i);
assert.match(sql, /AND trade_id IS NOT NULL/i);
assert.match(sql, /indisunique IS TRUE/i);
assert.match(sql, /indisvalid IS TRUE/i);
assert.match(sql, /Single-open-dispute unique index postcondition failed/i);
assert.doesNotMatch(sql, /DELETE FROM public\.disputes|UPDATE public\.disputes/i);

console.log('PASS: one-open-dispute migration fails closed on legacy duplicates and installs a verified unique partial index without rewriting cases.');
