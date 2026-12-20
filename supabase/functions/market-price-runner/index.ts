const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

const ALLOWED_TASK = "market_price_update";
const ASSETS = ["BTC", "ETH", "LTC", "USDT"] as const;
const MAX_BODY_BYTES = 4096;
const MAX_QUOTE_AGE_SECONDS = 48 * 60 * 60;
const MAX_CRYPTO_QUOTE_AGE_SECONDS = 15 * 60;
const REQUIRED_AD_FIATS = [
  "USD", "EUR", "JPY", "GBP", "AUD", "CAD", "CHF", "CNY", "HKD", "NZD",
  "SEK", "KRW", "SGD", "NOK", "MXN", "INR", "RUB", "ZAR", "TRY", "BRL",
  "AED", "PKR", "BDT", "NGN", "PHP", "IDR", "VND",
] as const;
const MAX_CRYPTO_SOURCE_DELTA = 0.02;
const USDT_MIN_USD = 0.995;
const USDT_MAX_USD = 1.005;

type JsonObject = Record<string, unknown>;
type ServiceKey = { key: string; legacyJwt: boolean };
type PriceMap = Record<(typeof ASSETS)[number], number>;

class RunnerError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "RunnerError";
    this.code = code;
  }
}

function jsonResponse(body: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function getServiceKey(): ServiceKey | null {
  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw) as Record<string, unknown>;
      const key = parsed.default;
      if (typeof key === "string" && key.startsWith("sb_secret_")) {
        return { key, legacyJwt: false };
      }
    } catch {
      return null;
    }
  }

  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  return legacy ? { key: legacy, legacyJwt: true } : null;
}

function getSupabaseUrl(): string | null {
  const raw = Deno.env.get("SUPABASE_URL")?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

function serviceHeaders(key: ServiceKey): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: key.key,
    "content-type": "application/json",
    accept: "application/json",
  };
  if (key.legacyJwt) headers.authorization = "Bearer " + key.key;
  return headers;
}

async function postRpc<T>(
  supabaseUrl: string,
  key: ServiceKey,
  rpcName: string,
  args: JsonObject,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(supabaseUrl + "/rest/v1/rpc/" + rpcName, {
      method: "POST",
      headers: serviceHeaders(key),
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new RunnerError("SUPABASE_RPC_NETWORK_ERROR");
  }
  if (!response.ok) throw new RunnerError("SUPABASE_RPC_HTTP_" + response.status);
  try {
    return await response.json() as T;
  } catch {
    throw new RunnerError("SUPABASE_RPC_INVALID_JSON");
  }
}

async function readBoundedJson(req: Request): Promise<JsonObject | null> {
  const declaredLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return null;
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as JsonObject;
}

async function fetchJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "WAYONES-Market-Price-Runner/1.0" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new RunnerError("MARKET_DATA_PROVIDER_NETWORK_ERROR");
  }
  if (!response.ok) throw new RunnerError("MARKET_DATA_PROVIDER_HTTP_" + response.status);
  const length = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(length) && length > 1_000_000) {
    throw new RunnerError("MARKET_DATA_PROVIDER_RESPONSE_TOO_LARGE");
  }
  try {
    return await response.json();
  } catch {
    throw new RunnerError("MARKET_DATA_PROVIDER_INVALID_JSON");
  }
}

function positivePrice(value: unknown): number | null {
  const price = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(price) && price > 0 && price < 1_000_000_000_000 ? price : null;
}

function freshCoinGeckoUsd(record: unknown): number | null {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  const value = record as Record<string, unknown>;
  const price = positivePrice(value.usd);
  const updatedAt = Number(value.last_updated_at);
  const ageSeconds = Math.floor(Date.now() / 1000) - updatedAt;
  if (price === null || !Number.isFinite(updatedAt) || ageSeconds < -300 || ageSeconds > MAX_CRYPTO_QUOTE_AGE_SECONDS) {
    return null;
  }
  return price;
}

function pricesAgree(primary: number, secondary: number): boolean {
  const midpoint = (primary + secondary) / 2;
  return midpoint > 0 && Math.abs(primary - secondary) / midpoint <= MAX_CRYPTO_SOURCE_DELTA;
}

async function fetchCryptoQuorum(): Promise<{ prices: PriceMap; sources: string[] }> {
  const symbols = encodeURIComponent(JSON.stringify(["BTCUSDT", "ETHUSDT", "LTCUSDT"]));
  const binanceUrl = "https://data-api.binance.vision/api/v3/ticker/price?symbols=" + symbols;
  const [binanceRaw, geckoRaw] = await Promise.all([
    fetchJson(binanceUrl),
    fetchJson("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin%2Cethereum%2Clitecoin%2Ctether&vs_currencies=usd&include_last_updated_at=true"),
  ]);

  if (!Array.isArray(binanceRaw) || !geckoRaw || typeof geckoRaw !== "object") {
    throw new RunnerError("CRYPTO_PRICE_PROVIDER_SHAPE_INVALID");
  }

  const binancePrices = new Map<string, number>();
  for (const item of binanceRaw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const symbol = typeof entry.symbol === "string" ? entry.symbol : "";
    const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : "";
    if (asset !== "BTC" && asset !== "ETH" && asset !== "LTC") continue;
    const price = positivePrice(entry.price);
    if (price !== null) binancePrices.set(asset, price);
  }

  const gecko = geckoRaw as Record<string, unknown>;
  const geckoMap: Record<string, string> = {
    BTC: "bitcoin",
    ETH: "ethereum",
    LTC: "litecoin",
    USDT: "tether",
  };
  const prices = {} as PriceMap;

  for (const asset of ["BTC", "ETH", "LTC"] as const) {
    const primary = binancePrices.get(asset);
    const record = gecko[geckoMap[asset]];
    const secondary = freshCoinGeckoUsd(record);
    if (primary === undefined || secondary === null || !pricesAgree(primary, secondary)) {
      throw new RunnerError("CRYPTO_PRICE_PROVIDER_DISAGREEMENT_" + asset);
    }
    prices[asset] = (primary + secondary) / 2;
  }

  const tetherUsd = freshCoinGeckoUsd(gecko.tether);
  if (tetherUsd === null || tetherUsd < USDT_MIN_USD || tetherUsd > USDT_MAX_USD) {
    throw new RunnerError("USDT_REFERENCE_PRICE_OUTSIDE_PEG_BAND");
  }
  prices.USDT = (1 + tetherUsd) / 2;

  return { prices, sources: ["Binance public spot ticker", "CoinGecko public simple-price API"] };
}

function parseFxRates(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const rates: Record<string, number> = {};
  for (const [rawCode, rawRate] of Object.entries(value as Record<string, unknown>)) {
    const code = rawCode.toUpperCase();
    const rate = positivePrice(rawRate);
    if (/^[A-Z]{3}$/.test(code) && rate !== null) rates[code] = rate;
  }
  rates.USD = 1;
  return Object.keys(rates).length > 1 ? rates : null;
}

async function fetchFiatRates(): Promise<{ rates: Record<string, number>; source: string }> {
  try {
    const raw = await fetchJson("https://open.er-api.com/v6/latest/USD");
    if (raw && typeof raw === "object") {
      const record = raw as Record<string, unknown>;
      const updatedAt = Number(record.time_last_update_unix);
      const ageSeconds = Math.floor(Date.now() / 1000) - updatedAt;
      const rates = record.result === "success" ? parseFxRates(record.rates) : null;
      if (rates && Number.isFinite(updatedAt) && ageSeconds >= -300 && ageSeconds <= MAX_QUOTE_AGE_SECONDS) {
        return { rates, source: "ExchangeRate-API Open Access (daily FX rates)" };
      }
    }
  } catch {
    // Fall through to the independent daily ECB reference feed.
  }

  try {
    const raw = await fetchJson("https://api.frankfurter.app/latest?from=USD");
    if (raw && typeof raw === "object") {
      const record = raw as Record<string, unknown>;
      const date = typeof record.date === "string" ? new Date(record.date + "T00:00:00Z") : null;
      const ageSeconds = date && Number.isFinite(date.getTime())
        ? Math.floor(Date.now() / 1000) - Math.floor(date.getTime() / 1000)
        : Infinity;
      const rates = parseFxRates(record.rates);
      if (rates && ageSeconds >= -300 && ageSeconds <= MAX_QUOTE_AGE_SECONDS) {
        return { rates, source: "Frankfurter (ECB daily reference rates)" };
      }
    }
  } catch {
    // Return one safe error below; never stamp stale rates as current.
  }

  throw new RunnerError("FIAT_RATE_PROVIDERS_UNAVAILABLE_OR_STALE");
}

function roundedPrice(value: number): number {
  if (!Number.isFinite(value) || value <= 0) throw new RunnerError("CALCULATED_MARKET_PRICE_INVALID");
  if (value >= 1_000_000_000_000) return Number(value.toFixed(2));
  if (value >= 1) return Number(value.toFixed(6));
  return Number(value.toFixed(10));
}

async function upsertPriceRows(
  supabaseUrl: string,
  key: ServiceKey,
  rows: Array<{ asset_symbol: string; fiat_symbol: string; price_in_fiat: number; updated_at: string }>,
): Promise<void> {
  let response: Response;
  try {
    // The complete matrix is sent in one PostgREST statement so the upsert is
    // atomic. A failed request cannot leave only some fiat pairs refreshed.
    response = await fetch(
      supabaseUrl + "/rest/v1/crypto_market_prices?on_conflict=asset_symbol%2Cfiat_symbol",
      {
        method: "POST",
        headers: {
          ...serviceHeaders(key),
          prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(rows),
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch {
    throw new RunnerError("MARKET_PRICE_DATABASE_NETWORK_ERROR");
  }
  if (!response.ok) throw new RunnerError("MARKET_PRICE_DATABASE_UPSERT_HTTP_" + response.status);
}

async function runMarketPriceUpdate(
  supabaseUrl: string,
  key: ServiceKey,
): Promise<JsonObject> {
  // Complete all provider validation before the first database write. A bad or
  // stale feed leaves the prior market-price matrix untouched.
  const [crypto, fiat] = await Promise.all([fetchCryptoQuorum(), fetchFiatRates()]);
  const missingAdFiats = REQUIRED_AD_FIATS.filter((code) => !Object.hasOwn(fiat.rates, code));
  if (missingAdFiats.length > 0) {
    throw new RunnerError("FIAT_RATE_MATRIX_INCOMPLETE");
  }
  const now = new Date().toISOString();
  const rows: Array<{ asset_symbol: string; fiat_symbol: string; price_in_fiat: number; updated_at: string }> = [];

  for (const asset of ASSETS) {
    for (const [fiatCode, fxRate] of Object.entries(fiat.rates)) {
      const calculated = crypto.prices[asset] * fxRate;
      rows.push({
        asset_symbol: asset,
        fiat_symbol: fiatCode,
        price_in_fiat: roundedPrice(calculated),
        updated_at: now,
      });
    }
  }

  if (rows.length < ASSETS.length * 2) throw new RunnerError("MARKET_PRICE_MATRIX_INCOMPLETE");
  await upsertPriceRows(supabaseUrl, key, rows);

  return {
    status: "succeeded",
    assets_updated: ASSETS,
    fiat_currencies_updated: Object.keys(fiat.rates).length,
    records_updated: rows.length,
    updated_at: now,
    data_sources: [...crypto.sources, fiat.source],
    quote_policy: {
      crypto_source_max_difference_percent: MAX_CRYPTO_SOURCE_DELTA * 100,
      usdt_peg_band_usd: [USDT_MIN_USD, USDT_MAX_USD],
      max_fx_quote_age_hours: 48,
    },
  };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return jsonResponse({ status: "method_not_allowed" }, 405);

  const body = await readBoundedJson(req);
  if (!body || body.task !== ALLOWED_TASK) return jsonResponse({ status: "invalid_request" }, 400);

  const timestamp = req.headers.get("x-wayones-cron-timestamp") || "";
  const requestId = req.headers.get("x-wayones-cron-request-id") || "";
  const signature = req.headers.get("x-wayones-cron-signature") || "";
  if (!/^[0-9]{10}$/.test(timestamp)
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      || !/^[0-9a-f]{64}$/i.test(signature)) {
    return jsonResponse({ status: "unauthorized" }, 401);
  }

  const supabaseUrl = getSupabaseUrl();
  const serviceKey = getServiceKey();
  if (!supabaseUrl || !serviceKey) return jsonResponse({ status: "not_ready" }, 503);

  try {
    const validSignature = await postRpc<boolean>(supabaseUrl, serviceKey, "verify_wallet_cron_signature", {
      p_timestamp: timestamp,
      p_request_id: requestId,
      p_task: ALLOWED_TASK,
      p_signature: signature,
    });
    if (validSignature !== true) return jsonResponse({ status: "unauthorized" }, 401);
  } catch {
    return jsonResponse({ status: "authentication_unavailable" }, 503);
  }

  try {
    const result = await runMarketPriceUpdate(supabaseUrl, serviceKey);
    console.log("[market-price-runner] updated validated reference-price matrix", {
      assets: result.assets_updated,
      records_updated: result.records_updated,
      fiat_currencies_updated: result.fiat_currencies_updated,
    });
    return jsonResponse(result);
  } catch (error) {
    const code = error instanceof RunnerError
      ? error.code
      : error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
        ? "MARKET_PRICE_UPDATE_ERROR"
        : "MARKET_PRICE_UPDATE_UNKNOWN_ERROR";
    console.error("[market-price-runner] update rejected; prior quotes were preserved", { code });
    return jsonResponse({ status: "failed", code, prior_quotes_preserved: true }, 503);
  }
});
