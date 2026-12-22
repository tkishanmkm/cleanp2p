import { safeErrorLabel } from '@/lib/security/safe-log';
import { hasSupabaseServiceConfig, supabaseService as supabaseAdmin } from '@/lib/supabase/service-role';


const ASSETS = ['BTC', 'ETH', 'USDT', 'LTC'] as const;

const COINGECKO_MAP: Record<(typeof ASSETS)[number], string> = {
  BTC: 'bitcoin',
  ETH: 'ethereum',
  USDT: 'tether',
  LTC: 'litecoin',
};

const REQUIRED_AD_FIATS = [
  'USD', 'EUR', 'JPY', 'GBP', 'AUD', 'CAD', 'CHF', 'CNY', 'HKD', 'NZD',
  'SEK', 'KRW', 'SGD', 'NOK', 'MXN', 'INR', 'RUB', 'ZAR', 'TRY', 'BRL',
  'AED', 'PKR', 'BDT', 'NGN', 'PHP', 'IDR', 'VND',
] as const;
const MAX_FX_QUOTE_AGE_SECONDS = 48 * 60 * 60;
const MAX_CRYPTO_QUOTE_AGE_SECONDS = 15 * 60;
const MAX_CRYPTO_SOURCE_DELTA = 0.02;
const USDT_MIN_USD = 0.995;
const USDT_MAX_USD = 1.005;

const COMMON_HEADERS = {
  'User-Agent': 'WAYONES-Market-Price-Worker/1.0',
  Accept: 'application/json',
};

async function safeFetchJson(url: string, timeoutMs: number = 8000): Promise<any | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: COMMON_HEADERS,
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const declaredLength = Number(res.headers.get('content-length') || 0);
    if (Number.isFinite(declaredLength) && declaredLength > 1_000_000) return null;
    const body = await res.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export interface PriceUpdateResult {
  success: boolean;
  live_crypto_assets?: number;
  total_fiats?: number;
  records_updated?: number;
  timestamp?: string;
  error?: string;
}

/**
 * Fetches live crypto prices and fiat rates from public market APIs
 * and upserts them into public.crypto_market_prices.
 */
export async function runMarketPriceUpdate(): Promise<PriceUpdateResult> {
  if (!hasSupabaseServiceConfig()) {
    return { success: false, error: 'SUPABASE_SERVICE_ROLE_CONFIGURATION_UNAVAILABLE' };
  }

  try {
    // 1. Fetch Live Global Fiat Rates from Live Providers
    let usdToFiat: Record<string, number> = {};

    // Primary Fiat Provider: ExchangeRate-API with an explicit source timestamp.
    const fiatData = await safeFetchJson('https://open.er-api.com/v6/latest/USD');
    if (fiatData?.result === 'success' && fiatData.rates && typeof fiatData.rates === 'object') {
      const updatedAt = Number(fiatData.time_last_update_unix);
      const ageSeconds = Math.floor(Date.now() / 1000) - updatedAt;
      if (
        Number.isFinite(updatedAt) &&
        ageSeconds >= -300 &&
        ageSeconds <= MAX_FX_QUOTE_AGE_SECONDS
      ) {
        for (const [code, rate] of Object.entries(fiatData.rates)) {
          const numRate = Number(rate);
          if (Number.isFinite(numRate) && numRate > 0 && numRate < 1_000_000_000) {
            usdToFiat[code.toUpperCase()] = numRate;
          }
        }
      }
    }

    // Secondary provider: Frankfurter daily ECB reference rates, also age checked.
    if (Object.keys(usdToFiat).length === 0) {
      const frankfurterData = await safeFetchJson('https://api.frankfurter.app/latest?from=USD');
      const fxDate = typeof frankfurterData?.date === 'string'
        ? Date.parse(frankfurterData.date + 'T00:00:00Z')
        : Number.NaN;
      const ageSeconds = Number.isFinite(fxDate)
        ? Math.floor(Date.now() / 1000) - Math.floor(fxDate / 1000)
        : Infinity;
      if (
        frankfurterData?.rates &&
        typeof frankfurterData.rates === 'object' &&
        ageSeconds >= -300 &&
        ageSeconds <= MAX_FX_QUOTE_AGE_SECONDS
      ) {
        usdToFiat.USD = 1.0;
        for (const [code, rate] of Object.entries(frankfurterData.rates)) {
          const numRate = Number(rate);
          if (Number.isFinite(numRate) && numRate > 0 && numRate < 1_000_000_000) {
            usdToFiat[code.toUpperCase()] = numRate;
          }
        }
      }
    }

    usdToFiat.USD = 1.0;
    const missingFiats = REQUIRED_AD_FIATS.filter((code) => !Number.isFinite(usdToFiat[code]) || usdToFiat[code] <= 0);
    if (missingFiats.length > 0) {
      console.error('[Market Prices Worker] Required fiat rate matrix is stale or incomplete; prior quotes are preserved.', {
        missingFiats,
      });
      return { success: false, error: 'LIVE_FIAT_RATE_MATRIX_INCOMPLETE' };
    }

    // 2. Multi-Tier Live Crypto Price Resolution
    const cryptoUsdPrices: Record<string, number> = {};

    // Tier 1: Binance Global Public Ticker
    const symbolList = ASSETS.filter((a) => a !== 'USDT').map((a) => `"${a}USDT"`);
    const encodedSymbols = encodeURIComponent(`[${symbolList.join(',')}]`);
    const binanceData = await safeFetchJson(`https://api.binance.com/api/v3/ticker/price?symbols=${encodedSymbols}`);

    if (Array.isArray(binanceData)) {
      binanceData.forEach((item: { symbol: string; price: string }) => {
        const coin = item.symbol.endsWith('USDT')
          ? item.symbol.slice(0, -4)
          : '';
        const p = Number(item.price);
        if (
          ASSETS.includes(coin as (typeof ASSETS)[number]) &&
          coin !== 'USDT' &&
          Number.isFinite(p) &&
          p > 0 &&
          p < 1_000_000_000_000
        ) {
          cryptoUsdPrices[coin] = p;
        }
      });
    }

    // Tier 2: CoinGecko provides an independent quote for every platform asset.
    // Use it as a fallback only when Binance is missing, and require agreement
    // when both sources provide a fresh quote. USDT must remain inside a tight peg band.
    const geckoIds = ASSETS.map((asset) => COINGECKO_MAP[asset]).join(',');
    const cgData = await safeFetchJson(
      `https://api.coingecko.com/api/v3/simple/price?ids=${geckoIds}&vs_currencies=usd&include_last_updated_at=true`
    );
    const validatedCoinGeckoAssets = new Set<(typeof ASSETS)[number]>();
    if (cgData && typeof cgData === 'object') {
      for (const symbol of ASSETS) {
        const id = COINGECKO_MAP[symbol];
        const record = cgData[id];
        const rawPrice = record?.usd;
        const geckoPrice = typeof rawPrice === 'number' ? rawPrice : Number(rawPrice);
        const updatedAtSeconds = Number(record?.last_updated_at);
        const quoteAgeSeconds = Math.floor(Date.now() / 1000) - updatedAtSeconds;
        const fresh =
          Number.isFinite(updatedAtSeconds) &&
          quoteAgeSeconds >= -300 &&
          quoteAgeSeconds <= MAX_CRYPTO_QUOTE_AGE_SECONDS &&
          Number.isFinite(geckoPrice) &&
          geckoPrice > 0 &&
          geckoPrice < 1_000_000_000_000;

        if (!fresh) continue;
        validatedCoinGeckoAssets.add(symbol);

        if (symbol === 'USDT') {
          if (geckoPrice < USDT_MIN_USD || geckoPrice > USDT_MAX_USD) {
            return { success: false, error: 'USDT_PEG_CHECK_FAILED' };
          }
          cryptoUsdPrices.USDT = geckoPrice;
          continue;
        }

        const primaryPrice = cryptoUsdPrices[symbol];
        if (Number.isFinite(primaryPrice) && primaryPrice > 0) {
          const midpoint = (primaryPrice + geckoPrice) / 2;
          const relativeDelta = midpoint > 0 ? Math.abs(primaryPrice - geckoPrice) / midpoint : Infinity;
          if (relativeDelta > MAX_CRYPTO_SOURCE_DELTA) {
            console.error('[Market Prices Worker] Binance and CoinGecko quotes disagree; prior quotes are preserved.', {
              asset: symbol,
            });
            return { success: false, error: 'CRYPTO_PRICE_SOURCES_DISAGREE' };
          }
        } else {
          cryptoUsdPrices[symbol] = geckoPrice;
        }
      }
    }

    const liveAssets = ASSETS.filter((asset) => {
      const price = cryptoUsdPrices[asset];
      return Number.isFinite(price) && price > 0 && price < 1_000_000_000_000;
    });
    const missingCoinGeckoAssets = ASSETS.filter((asset) => !validatedCoinGeckoAssets.has(asset));
    const missingAssets = ASSETS.filter((asset) => !liveAssets.includes(asset));
    if (missingCoinGeckoAssets.length > 0 || missingAssets.length > 0) {
      console.error('[Market Prices Worker] Required platform asset quotes are unavailable; prior quotes are preserved.', {
        missingAssets,
        missingCoinGeckoAssets,
      });
      return { success: false, error: 'LIVE_CRYPTO_PROVIDER_UNAVAILABLE' };
    }

    const usdtPrice = cryptoUsdPrices.USDT;
    if (!Number.isFinite(usdtPrice) || usdtPrice < 0.995 || usdtPrice > 1.005) {
      console.error('[Market Prices Worker] USDT reference quote is outside the accepted peg band; prior quotes are preserved.');
      return { success: false, error: 'USDT_PEG_CHECK_FAILED' };
    }

    // 3. Generate Validated Market Price Matrix Across Live Fiats
    const now = new Date().toISOString();
    const upsertRows: Array<{
      asset_symbol: string;
      fiat_symbol: string;
      price_in_fiat: number;
      updated_at: string;
    }> = [];

    const ALL_FIATS = REQUIRED_AD_FIATS.filter((fiat) => Number.isFinite(usdToFiat[fiat]) && usdToFiat[fiat] > 0);

    for (const asset of liveAssets) {
      const usdPrice = cryptoUsdPrices[asset];
      if (!usdPrice || usdPrice <= 0 || isNaN(usdPrice)) continue;

      for (const fiat of ALL_FIATS) {
        const fiatRate = usdToFiat[fiat];
        if (fiatRate && fiatRate > 0 && isFinite(fiatRate)) {
          const calculatedPrice = usdPrice * fiatRate;

          if (isNaN(calculatedPrice) || !isFinite(calculatedPrice) || calculatedPrice <= 0) {
            continue;
          }

          let finalPrice: number;
          if (calculatedPrice >= 1e12) {
            finalPrice = Number(calculatedPrice.toFixed(2));
          } else if (calculatedPrice >= 1) {
            finalPrice = Number(calculatedPrice.toFixed(4));
          } else {
            finalPrice = Number(calculatedPrice.toFixed(8));
          }

          upsertRows.push({
            asset_symbol: asset,
            fiat_symbol: fiat.toUpperCase(),
            price_in_fiat: finalPrice,
            updated_at: now,
          });
        }
      }
    }

    // Batch upsert to Supabase in chunks of 500
    const CHUNK_SIZE = 500;
    for (let i = 0; i < upsertRows.length; i += CHUNK_SIZE) {
      const chunk = upsertRows.slice(i, i + CHUNK_SIZE);
      const { error } = await supabaseAdmin
        .from('crypto_market_prices')
        .upsert(chunk, { onConflict: 'asset_symbol,fiat_symbol' });

      if (error) {
        console.error('[Market Prices Worker] DB upsert failed.', { errorCode: safeErrorLabel(error) });
        throw error;
      }
    }

    return {
      success: true,
      live_crypto_assets: liveAssets.length,
      total_fiats: ALL_FIATS.length,
      records_updated: upsertRows.length,
      timestamp: now,
    };
  } catch (err: any) {
    console.error('[Market Prices Worker] Execution failed.', { errorCode: safeErrorLabel(err) });
    return { success: false, error: safeErrorLabel(err) };
  }
}
