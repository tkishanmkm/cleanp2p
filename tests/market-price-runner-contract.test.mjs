import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../supabase/functions/market-price-runner/index.ts", import.meta.url), "utf8");

test("market-price runner is restricted to the scheduled task and timestamped one-time HMAC", () => {
  assert.match(source, /const ALLOWED_TASK = "market_price_update"/);
  assert.match(source, /x-wayones-cron-timestamp/);
  assert.match(source, /x-wayones-cron-request-id/);
  assert.match(source, /x-wayones-cron-signature/);
  assert.match(source, /verify_wallet_cron_signature/);
  assert.doesNotMatch(source, /x-wayones-cron-token|validate_wallet_cron_token|Access-Control-Allow-Origin/);
});

test("market-price runner requires independent, fresh crypto price agreement and a USDT peg band", () => {
  assert.match(source, /MAX_CRYPTO_SOURCE_DELTA = 0\.02/);
  assert.match(source, /MAX_CRYPTO_QUOTE_AGE_SECONDS = 15 \* 60/);
  assert.match(source, /freshCoinGeckoUsd\(record\)/);
  assert.match(source, /pricesAgree\(primary, secondary\)/);
  assert.match(source, /USDT_MIN_USD = 0\.995/);
  assert.match(source, /USDT_MAX_USD = 1\.005/);
});

test("market-price runner validates daily FX age, required fiat coverage and all sources before writes", () => {
  assert.match(source, /MAX_QUOTE_AGE_SECONDS = 48 \* 60 \* 60/);
  assert.match(source, /const REQUIRED_AD_FIATS = \[/);
  assert.match(source, /missingAdFiats = REQUIRED_AD_FIATS/);
  assert.match(source, /Complete all provider validation before the first database write/);
  assert.match(source, /prior_quotes_preserved: true/);
});

test("market-price runner upserts the complete quote matrix in one atomic request", () => {
  assert.match(source, /complete matrix is sent in one PostgREST statement/);
  assert.match(source, /await upsertPriceRows\(supabaseUrl, key, rows\)/);
  assert.match(source, /crypto_market_prices\?on_conflict=asset_symbol%2Cfiat_symbol/);
});

test("market-price runner only writes supported market quote assets", () => {
  assert.match(source, /const ASSETS = \["BTC", "ETH", "LTC", "USDT"\] as const/);
});

test("price context ignores stale database quote rows", () => {
  const priceContext = readFileSync(new URL("../src/context/price-context.tsx", import.meta.url), "utf8");
  assert.match(priceContext, /item\.is_stale !== true/);
  assert.match(priceContext, /ageMs <= 10 \* 60 \* 1000/);
  assert.match(priceContext, /item\.updated_at/);
});
