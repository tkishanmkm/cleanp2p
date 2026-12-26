import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const worker = read('src/jobs/priceUpdaterWorker.ts');
const context = read('src/context/price-context.tsx');
const api = read('src/app/api/p2p/market-prices/route.ts');
const dashboard = read('src/app/(dashboard)/dashboard/page.tsx');
const edge = read('supabase/functions/market-price-runner/index.ts');

test('Node market price worker is allowlisted to exactly the four platform coins', () => {
  assert.match(worker, /const ASSETS = \['BTC', 'ETH', 'USDT', 'LTC'\] as const/);
  assert.match(worker, /Record<\(typeof ASSETS\)\[number\], string>/);
  assert.doesNotMatch(worker, /\bBNB\b|\bSOL\b|\bXRP\b|\bTRX\b/);
  assert.match(worker, /const missingAssets = ASSETS\.filter/);
  assert.match(worker, /prior quotes are preserved/i);
});

test('Node worker validates fresh independent CoinGecko quotes and the USDT peg before any DB write', () => {
  const geckoStart = worker.indexOf('const geckoIds = ASSETS.map');
  const validation = worker.indexOf('quoteAgeSeconds <= MAX_CRYPTO_QUOTE_AGE_SECONDS', geckoStart);
  const disagreement = worker.indexOf('relativeDelta > MAX_CRYPTO_SOURCE_DELTA', validation);
  const missingCheck = worker.indexOf('const missingAssets =', disagreement);
  const pegCheck = worker.indexOf('usdtPrice < 0.995 || usdtPrice > 1.005', missingCheck);
  const firstWrite = worker.indexOf('.upsert(', pegCheck);
  assert.ok(geckoStart >= 0 && validation > geckoStart);
  assert.ok(disagreement > validation && missingCheck > disagreement);
  assert.ok(pegCheck > missingCheck && firstWrite > pegCheck);
  assert.match(worker, /include_last_updated_at=true/);
  assert.match(worker, /CRYPTO_PRICE_SOURCES_DISAGREE/);
  assert.match(worker, /USDT_PEG_CHECK_FAILED/);
});

test('public market-price API rejects unsupported coin and fiat filters and only reads supported coins', () => {
  assert.match(api, /SUPPORTED_MARKET_ASSETS = \['BTC', 'ETH', 'LTC', 'USDT'\]/);
  assert.match(api, /SUPPORTED_MARKET_ASSET_SET\.has\(asset\)/);
  assert.match(api, /SUPPORTED_FIAT_SET\.has\(fiat\)/);
  assert.match(api, /UNSUPPORTED_MARKET_ASSET/);
  assert.match(api, /UNSUPPORTED_FIAT_CURRENCY/);
  assert.match(api, /\.in\('asset_symbol', asset \? \[asset\] : \[\.\.\.SUPPORTED_MARKET_ASSETS\]\)/);
  assert.doesNotMatch(api, /\.insert\(|\.upsert\(|\.update\(|\.delete\(/);
});

test('client price fallback requests only BTC, ETH and LTC and does not retain stale price snapshots', () => {
  assert.match(context, /'BTC', 'ETH', 'LTC', 'USDT'/);
  assert.match(context, /%5B%22BTCUSDT%22,%22ETHUSDT%22,%22LTCUSDT%22%5D/);
  assert.doesNotMatch(context, /BNBUSDT|TRXUSDT|SOLUSDT|XRPUSDT/);
  assert.match(context, /setPrices\(newPrices\)/);
  assert.doesNotMatch(context, /setPrices\(\(prev\) => \(\{\s*\.\.\.prev/);
});

test('dashboard displays only USDT/BTC/ETH/LTC converted using the selected fiat rate', () => {
  assert.match(dashboard, /\['USDT', 'BTC', 'ETH', 'LTC'\] as CryptoCurrency\[\]/);
  assert.match(dashboard, /fiatRates\[preferredCurrency\]/);
  assert.match(dashboard, /usdPrice \* selectedRate/);
  assert.match(dashboard, /currency: preferredCurrency/);
  assert.match(dashboard, /dashboardPage\.priceUnavailable/);
  assert.match(dashboard, /dashboardPage\.marketPricesDescription/);
});

test('Edge market-price runner and Node worker use the same four asset catalogue', () => {
  assert.match(edge, /const ASSETS = \["BTC", "ETH", "LTC", "USDT"\] as const/);
  assert.match(worker, /const ASSETS = \['BTC', 'ETH', 'USDT', 'LTC'\] as const/);
});

test('all active translation dictionaries define the dashboard price-card labels', () => {
  const active = ['en', 'ar', 'fr', 'hi', 'ko', 'pt-BR', 'ru', 'es', 'vi', 'zh-CN', 'zh-TW'];
  for (const code of active) {
    const locale = JSON.parse(readFileSync(new URL('../src/locales/' + code + '.json', import.meta.url), 'utf8'));
    assert.ok(locale.dashboardPage?.marketPrices, code + ': marketPrices');
    assert.ok(locale.dashboardPage?.marketPricesDescription?.includes('{currency}'), code + ': currency placeholder');
    assert.ok(locale.dashboardPage?.priceUnavailable, code + ': priceUnavailable');
  }
});
