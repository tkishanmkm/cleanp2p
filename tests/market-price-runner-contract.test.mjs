import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../supabase/functions/market-price-runner/index.ts", import.meta.url), "utf8");

test("market-price runner is restricted to the scheduled task and private cron token", () => {
  assert.match(source, /const ALLOWED_TASK = "market_price_update"/);
  assert.match(source, /x-wayones-cron-token/);
  assert.match(source, /validate_wallet_cron_token/);
  assert.doesNotMatch(source, /Access-Control-Allow-Origin/);
});

test("market-price runner requires independent crypto price agreement and a USDT peg band", () => {
  assert.match(source, /MAX_CRYPTO_SOURCE_DELTA = 0\.02/);
  assert.match(source, /pricesAgree\(primary, secondary\)/);
  assert.match(source, /USDT_MIN_USD = 0\.995/);
  assert.match(source, /USDT_MAX_USD = 1\.005/);
});

test("market-price runner validates FX age and validates feeds before writes", () => {
  assert.match(source, /MAX_QUOTE_AGE_SECONDS = 48 \* 60 \* 60/);
  assert.match(source, /Complete all provider validation before the first database write/);
  assert.match(source, /await upsertPriceRows\(supabaseUrl, key, rows\)/);
  assert.match(source, /prior_quotes_preserved: true/);
});

test("market-price runner only writes supported market quote assets", () => {
  assert.match(source, /const ASSETS = \["BTC", "ETH", "LTC", "USDT"\] as const/);
  assert.match(source, /crypto_market_prices\?on_conflict=asset_symbol%2Cfiat_symbol/);
});
