import { probeUtxoProviderQuorum } from "../_shared/utxo-provider-quorum.mjs";
import { attestHotWalletKeyAddresses } from "../_shared/hot-wallet-key-attestation.ts";
const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};
const ALLOWED_TASK = "read_only_reconciliation";
const ASSETS = ["BTC", "ETH", "LTC", "USDT"] as const;
const MAX_BODY_BYTES = 4096;

type JsonObject = Record<string, unknown>;

class RpcFailure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "RpcFailure";
    this.code = code;
  }
}

function jsonResponse(body: JsonObject, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function getServiceApiKey(): { key: string; legacyJwt: boolean } | null {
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

async function postRpc<T>(
  supabaseUrl: string,
  key: { key: string; legacyJwt: boolean },
  name: string,
  args: JsonObject,
): Promise<T> {
  const headers: Record<string, string> = {
    apikey: key.key,
    "content-type": "application/json",
    accept: "application/json",
  };
  // New sb_secret keys are not JWTs and must not be sent in Authorization.
  if (key.legacyJwt) headers.authorization = "Bearer " + key.key;

  let response: Response;
  try {
    response = await fetch(supabaseUrl + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new RpcFailure("SUPABASE_RPC_NETWORK_ERROR");
  }
  if (!response.ok) throw new RpcFailure("SUPABASE_RPC_HTTP_" + response.status);
  try {
    return await response.json() as T;
  } catch {
    throw new RpcFailure("SUPABASE_RPC_INVALID_JSON");
  }
}

function safeErrorCode(error: unknown): string {
  if (error instanceof RpcFailure && /^[A-Z0-9_]{3,80}$/.test(error.code)) return error.code;
  if (error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)) return "WALLET_CRON_EXECUTION_ERROR";
  return "WALLET_CRON_UNKNOWN_ERROR";
}

async function readBoundedBody(req: Request): Promise<JsonObject | null> {
  const declaredLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) return null;
  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as JsonObject;
}


type EvmProviderProbe = {
  source: string;
  chainId: string;
  blockHeight: bigint;
};

function allowedHttpsUrl(value: unknown, allowedHost: string): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:"
        || parsed.hostname.toLowerCase() !== allowedHost
        || parsed.username !== ""
        || parsed.password !== ""
        || parsed.search !== ""
        || parsed.hash !== "") {
      return null;
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

async function postPublicJsonRpc(
  url: string,
): Promise<{ chainId: string; blockHeight: bigint }> {
  const [chainResponse, blockResponse] = await Promise.all([
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "eth_chainId", params: [], id: 1 }),
      signal: AbortSignal.timeout(8_000),
    }),
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "eth_blockNumber", params: [], id: 2 }),
      signal: AbortSignal.timeout(8_000),
    }),
  ]);

  if (!chainResponse.ok || !blockResponse.ok) throw new RpcFailure("PUBLIC_EVM_PROVIDER_HTTP_ERROR");
  const chainJson = await chainResponse.json() as { result?: unknown; error?: unknown };
  const blockJson = await blockResponse.json() as { result?: unknown; error?: unknown };
  if (chainJson.error || blockJson.error
      || typeof chainJson.result !== "string"
      || typeof blockJson.result !== "string"
      || !/^0x[0-9a-f]+$/i.test(chainJson.result)
      || !/^0x[0-9a-f]+$/i.test(blockJson.result)) {
    throw new RpcFailure("PUBLIC_EVM_PROVIDER_INVALID_RESULT");
  }
  return { chainId: chainJson.result.toLowerCase(), blockHeight: BigInt(blockJson.result) };
}

async function probeEvmQuorum(
  expectedChainId: string,
  providers: ReadonlyArray<{ source: string; url: string | null }>,
): Promise<JsonObject> {
  const configured = providers.filter((provider): provider is { source: string; url: string } => provider.url !== null);
  const results = await Promise.allSettled(
    configured.map(async (provider): Promise<EvmProviderProbe> => ({
      source: provider.source,
      ...await postPublicJsonRpc(provider.url),
    })),
  );
  const successful = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  const failures = configured.length - successful.length;
  if (successful.some((result) => result.chainId !== expectedChainId)) {
    return { state: "chain_id_mismatch", expected_chain_id: expectedChainId, providers_configured: configured.length, providers_responded: successful.length, providers_failed: failures };
  }
  if (successful.length < 2) {
    return {
      state: successful.length === 1 ? "single_source" : "unavailable",
      expected_chain_id: expectedChainId,
      providers_configured: configured.length,
      providers_responded: successful.length,
      providers_failed: failures,
      block_height: successful[0]?.blockHeight.toString() ?? null,
    };
  }
  const heights = successful.map((result) => result.blockHeight);
  const maximum = heights.reduce((a, b) => b > a ? b : a, heights[0]);
  const minimum = heights.reduce((a, b) => b < a ? b : a, heights[0]);
  const delta = Number(maximum - minimum);
  return {
    state: delta <= 3 ? "provider_quorum" : "height_mismatch",
    expected_chain_id: expectedChainId,
    providers_configured: configured.length,
    providers_responded: successful.length,
    providers_failed: failures,
    block_height_min: minimum.toString(),
    block_height_max: maximum.toString(),
    height_delta: delta,
  };
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new RpcFailure("PUBLIC_EXPLORER_HTTP_ERROR");
  const text = (await response.text()).trim();
  if (text.length > 256) throw new RpcFailure("PUBLIC_EXPLORER_INVALID_RESULT");
  return text;
}

async function probeUtxoQuorum(
  sources: ReadonlyArray<{ source: string; heightUrl?: string | null; hashUrl?: string | null; jsonUrl?: string | null }>,
): Promise<JsonObject> {
  const configured = sources.filter((source) => source.jsonUrl || source.heightUrl);
  return await probeUtxoProviderQuorum(configured.map((source) => ({
    source: source.source,
    getTip: async (): Promise<number> => {
      if (source.jsonUrl) {
        const response = await fetch(source.jsonUrl, { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) throw new RpcFailure("PUBLIC_UTXO_PROVIDER_HTTP_ERROR");
        const body = await response.json() as { height?: unknown; hash?: unknown };
        if (!Number.isSafeInteger(body.height) || Number(body.height) <= 0
            || typeof body.hash !== "string" || !/^[0-9a-f]{64}$/i.test(body.hash)) {
          throw new RpcFailure("PUBLIC_UTXO_PROVIDER_INVALID_RESULT");
        }
        return Number(body.height);
      }
      if (!source.heightUrl) throw new RpcFailure("PUBLIC_UTXO_PROVIDER_NOT_CONFIGURED");
      const height = Number(await fetchText(source.heightUrl));
      if (!Number.isSafeInteger(height) || height <= 0) {
        throw new RpcFailure("PUBLIC_UTXO_PROVIDER_INVALID_RESULT");
      }
      return height;
    },
    getBlockHashAtHeight: async (height: number): Promise<string> => {
      if (source.jsonUrl) {
        const baseUrl = source.jsonUrl.replace(/\/+$/, "");
        const blockUrl = new URL(baseUrl + "/blocks/" + String(height));
        blockUrl.searchParams.set("txstart", "1");
        blockUrl.searchParams.set("limit", "1");
        const response = await fetch(blockUrl, { signal: AbortSignal.timeout(8_000) });
        if (!response.ok) throw new RpcFailure("PUBLIC_UTXO_PROVIDER_BLOCK_HTTP_ERROR");
        const body = await response.json() as { height?: unknown; hash?: unknown };
        if (body.height !== height || typeof body.hash !== "string" || !/^[0-9a-f]{64}$/i.test(body.hash)) {
          throw new RpcFailure("PUBLIC_UTXO_PROVIDER_BLOCK_INVALID_RESULT");
        }
        return body.hash.toLowerCase();
      }

      if (!source.heightUrl) throw new RpcFailure("PUBLIC_UTXO_PROVIDER_NOT_CONFIGURED");
      const blockUrl = new URL(source.heightUrl);
      const tipPathSuffix = "/blocks/tip/height";
      if (blockUrl.protocol !== "https:" || !blockUrl.pathname.endsWith(tipPathSuffix)
          || blockUrl.search !== "" || blockUrl.hash !== "") {
        throw new RpcFailure("PUBLIC_UTXO_PROVIDER_BLOCK_URL_INVALID");
      }
      blockUrl.pathname = blockUrl.pathname.slice(0, -tipPathSuffix.length) + "/block-height/" + String(height);
      const hash = await fetchText(blockUrl.toString());
      if (!/^[0-9a-f]{64}$/i.test(hash)) throw new RpcFailure("PUBLIC_UTXO_PROVIDER_BLOCK_INVALID_RESULT");
      return hash.toLowerCase();
    },
  })), { finalityDepth: 10, maxTipHeightDelta: 3 });
}

async function probeTronSolidifiedHeight(baseUrl: string | null, apiKey: string | null): Promise<JsonObject> {
  if (!baseUrl) return { state: "unavailable", providers_configured: 0, providers_responded: 0 };
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (apiKey) headers["TRON-PRO-API-KEY"] = apiKey;
    const response = await fetch(baseUrl + "/walletsolidity/getnowblock", {
      method: "POST",
      headers,
      body: JSON.stringify({ visible: true }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) throw new RpcFailure("TRON_SOLIDITY_HTTP_ERROR");
    const body = await response.json() as { block_header?: { raw_data?: { number?: unknown } } };
    const height = body.block_header?.raw_data?.number;
    if (!Number.isSafeInteger(height) || Number(height) <= 0) throw new RpcFailure("TRON_SOLIDITY_INVALID_RESULT");
    return {
      state: apiKey ? "solidified_single_source" : "solidified_single_source_unkeyed",
      solidified_height: Number(height),
      providers_configured: 1,
      providers_responded: 1,
      api_key_configured: Boolean(apiKey),
    };
  } catch {
    return { state: "unavailable", providers_configured: 1, providers_responded: 0, api_key_configured: Boolean(apiKey) };
  }
}

function explorerApiPath(baseUrl: string, suffix: string): string {
  const normalized = baseUrl.replace(/\/$/, "");
  return normalized.endsWith("/api") ? normalized + suffix : normalized + "/api" + suffix;
}

async function probePublicMainnetConnectivity(
  configuredEndpoints: Record<string, unknown>,
  tronApiKey: string | null,
): Promise<JsonObject> {
  const ethPrimary = allowedHttpsUrl(configuredEndpoints.ethereum_primary, "ethereum-rpc.publicnode.com");
  const ethSecondary = allowedHttpsUrl(configuredEndpoints.ethereum_secondary, "eth.drpc.org");
  const bscPrimary = allowedHttpsUrl(configuredEndpoints.bsc_primary, "bsc-dataseed.bnbchain.org");
  const bscSecondary = allowedHttpsUrl(configuredEndpoints.bsc_secondary, "bsc-dataseed.defibit.io");
  const tronBase = allowedHttpsUrl(configuredEndpoints.tron_base, "api.trongrid.io");
  const btcPrimary = allowedHttpsUrl(configuredEndpoints.bitcoin_primary, "mempool.space");
  const btcSecondary = allowedHttpsUrl(configuredEndpoints.bitcoin_secondary, "api.blockcypher.com");
  const ltcPrimary = allowedHttpsUrl(configuredEndpoints.litecoin_primary, "litecoinspace.org");
  const ltcSecondary = allowedHttpsUrl(configuredEndpoints.litecoin_secondary, "api.blockcypher.com");

  const [ethereum, bsc, bitcoin, litecoin, tron] = await Promise.all([
    probeEvmQuorum("0x1", [
      { source: "publicnode", url: ethPrimary },
      { source: "drpc", url: ethSecondary },
    ]),
    probeEvmQuorum("0x38", [
      { source: "bnbchain", url: bscPrimary },
      { source: "defibit", url: bscSecondary },
    ]),
    probeUtxoQuorum([
      {
        source: "mempool",
        heightUrl: btcPrimary ? explorerApiPath(btcPrimary, "/blocks/tip/height") : null,
        hashUrl: btcPrimary ? explorerApiPath(btcPrimary, "/blocks/tip/hash") : null,
      },
      {
        source: "blockcypher",
        jsonUrl: btcSecondary,
      },
    ]),
    probeUtxoQuorum([
      {
        source: "litecoinspace",
        heightUrl: ltcPrimary ? explorerApiPath(ltcPrimary, "/blocks/tip/height") : null,
        hashUrl: ltcPrimary ? explorerApiPath(ltcPrimary, "/blocks/tip/hash") : null,
      },
      {
        source: "blockcypher",
        jsonUrl: ltcSecondary,
      },
    ]),
    probeTronSolidifiedHeight(tronBase, tronApiKey),
  ]);

  const quorumStates = [ethereum.state, bsc.state, bitcoin.state, litecoin.state];
  const allQuorum = quorumStates.every((state) => state === "provider_quorum");
  return {
    state: allQuorum && tron.state === "solidified_single_source"
      ? "provider_quorum_tron_single_source"
      : allQuorum && tron.state === "solidified_single_source_unkeyed"
        ? "provider_quorum_tron_unkeyed"
        : "degraded",
    ethereum,
    bsc,
    bitcoin,
    litecoin,
    tron,
    financial_mutations: 0,
    broadcasts: 0,
  };
}
type FinalityObservation = {
  status: "CANONICAL" | "SUSPECTED_REORG" | "INCONCLUSIVE";
  blockHash?: string;
  blockNumber?: number;
  confirmations?: number;
  executionStatus?: "SUCCESS" | "FAILED" | "CONFIRMED";
  reasonCode?: string;
};

async function postJsonRpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 88 }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new RpcFailure("FINALITY_RPC_NETWORK_ERROR");
  }
  if (!response.ok) throw new RpcFailure("FINALITY_RPC_HTTP_ERROR");
  const payload = await response.json() as { result?: unknown; error?: unknown };
  if (payload.error || !("result" in payload)) throw new RpcFailure("FINALITY_RPC_INVALID_RESULT");
  return payload.result;
}

function parseHexInteger(value: unknown): number | null {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
  const parsed = Number(BigInt(value));
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

async function observeEvmFinality(
  network: string,
  txHash: string,
  endpoints: Record<string, unknown>,
): Promise<FinalityObservation> {
  const normalized = network.toUpperCase();
  const isBsc = ["BEP20", "BSC", "BINANCE"].includes(normalized);
  const expectedChain = isBsc ? "0x38" : "0x1";
  const required = isBsc ? 15 : 12;
  const urls = isBsc
    ? [
        allowedHttpsUrl(endpoints.bsc_primary, "bsc-dataseed.bnbchain.org"),
        allowedHttpsUrl(endpoints.bsc_secondary, "bsc-dataseed.defibit.io"),
      ]
    : [
        allowedHttpsUrl(endpoints.ethereum_primary, "ethereum-rpc.publicnode.com"),
        allowedHttpsUrl(endpoints.ethereum_secondary, "eth.drpc.org"),
      ];
  const providers = urls.filter((url): url is string => url !== null);
  if (providers.length !== 2) return { status: "INCONCLUSIVE", reasonCode: "FINALITY_PROVIDER_QUORUM_NOT_CONFIGURED" };

  const results = await Promise.allSettled(providers.map(async (url) => {
    const chain = await postJsonRpc(url, "eth_chainId", []);
    if (typeof chain !== "string" || chain.toLowerCase() !== expectedChain) throw new RpcFailure("FINALITY_CHAIN_ID_MISMATCH");
    const receipt = await postJsonRpc(url, "eth_getTransactionReceipt", [txHash]) as Record<string, unknown> | null;
    if (!receipt) throw new RpcFailure("FINALITY_RECEIPT_UNAVAILABLE");

    const receiptHash = typeof receipt.transactionHash === "string" ? receipt.transactionHash.toLowerCase() : "";
    const receiptBlockHash = typeof receipt.blockHash === "string" ? receipt.blockHash.toLowerCase() : "";
    const blockNumber = parseHexInteger(receipt.blockNumber);
    const status = typeof receipt.status === "string" ? receipt.status.toLowerCase() : "";
    if (receiptHash !== txHash.toLowerCase() || !/^0x[0-9a-f]{64}$/.test(receiptBlockHash)
        || blockNumber === null || !["0x0", "0x1"].includes(status)) {
      throw new RpcFailure("FINALITY_RECEIPT_SHAPE_INVALID");
    }

    const canonicalBlock = await postJsonRpc(url, "eth_getBlockByNumber", [
      "0x" + blockNumber.toString(16), false,
    ]) as Record<string, unknown> | null;
    if (!canonicalBlock || typeof canonicalBlock.hash !== "string") throw new RpcFailure("FINALITY_CANONICAL_BLOCK_UNAVAILABLE");
    const canonicalHash = canonicalBlock.hash.toLowerCase();
    if (canonicalHash !== receiptBlockHash) {
      return {
        blockHash: receiptBlockHash,
        blockNumber,
        executionStatus: status === "0x1" ? "SUCCESS" as const : "FAILED" as const,
        confirmations: 0,
        canonicalBlockHash: canonicalHash,
      };
    }

    const latestHex = await postJsonRpc(url, "eth_blockNumber", []);
    const latestHeight = parseHexInteger(latestHex);
    if (latestHeight === null || latestHeight < blockNumber) throw new RpcFailure("FINALITY_LATEST_BLOCK_UNAVAILABLE");
    return {
      blockHash: receiptBlockHash,
      blockNumber,
      executionStatus: status === "0x1" ? "SUCCESS" as const : "FAILED" as const,
      confirmations: latestHeight - blockNumber + 1,
      canonicalBlockHash: canonicalHash,
    };
  }));

  const successful = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (successful.length !== 2) return { status: "INCONCLUSIVE", reasonCode: "FINALITY_INDEPENDENT_RPC_UNAVAILABLE" };

  const first = successful[0];
  const second = successful[1];
  if (first.blockHash !== second.blockHash || first.blockNumber !== second.blockNumber
      || first.executionStatus !== second.executionStatus || first.canonicalBlockHash !== second.canonicalBlockHash) {
    return { status: "INCONCLUSIVE", reasonCode: "FINALITY_PROVIDER_RECEIPT_MISMATCH" };
  }
  if (first.executionStatus === "FAILED") {
    return {
      status: "SUSPECTED_REORG",
      blockHash: first.blockHash,
      blockNumber: first.blockNumber,
      confirmations: Math.min(first.confirmations, second.confirmations),
      executionStatus: "FAILED",
      reasonCode: "EXECUTION_STATUS_CHANGED",
    };
  }
  if (first.canonicalBlockHash !== first.blockHash) {
    return {
      status: "SUSPECTED_REORG",
      blockHash: first.canonicalBlockHash,
      blockNumber: first.blockNumber,
      confirmations: 0,
      executionStatus: "SUCCESS",
      reasonCode: "BLOCK_HASH_MISMATCH",
    };
  }
  const confirmations = Math.min(first.confirmations, second.confirmations);
  if (confirmations < required) {
    return {
      status: "INCONCLUSIVE",
      blockHash: first.blockHash,
      blockNumber: first.blockNumber,
      confirmations,
      executionStatus: "SUCCESS",
      reasonCode: "CONFIRMATION_DEPTH_REGRESSED",
    };
  }
  return {
    status: "CANONICAL",
    blockHash: first.blockHash,
    blockNumber: first.blockNumber,
    confirmations,
    executionStatus: "SUCCESS",
  };
}

async function observeTronFinality(
  txHash: string,
  baseUrl: string | null,
  apiKey: string | null,
): Promise<FinalityObservation> {
  if (!baseUrl || !apiKey) return { status: "INCONCLUSIVE", reasonCode: "TRON_API_KEY_OR_PROVIDER_UNAVAILABLE" };
  if (!/^[0-9a-f]{64}$/i.test(txHash)) return { status: "SUSPECTED_REORG", reasonCode: "TX_HASH_MALFORMED" };

  const headers = { "Content-Type": "application/json", "TRON-PRO-API-KEY": apiKey };
  const [infoResponse, tipResponse] = await Promise.all([
    fetch(baseUrl + "/walletsolidity/gettransactioninfobyid", {
      method: "POST", headers, body: JSON.stringify({ value: txHash }), signal: AbortSignal.timeout(8_000),
    }),
    fetch(baseUrl + "/walletsolidity/getnowblock", {
      method: "POST", headers, body: JSON.stringify({ visible: true }), signal: AbortSignal.timeout(8_000),
    }),
  ]);
  if (!infoResponse.ok || !tipResponse.ok) return { status: "INCONCLUSIVE", reasonCode: "TRON_SOLIDIFIED_RPC_UNAVAILABLE" };

  const info = await infoResponse.json() as Record<string, unknown>;
  const tip = await tipResponse.json() as { block_header?: { raw_data?: { number?: unknown } } };
  if (!info || typeof info !== "object" || typeof info.id !== "string" || info.id.toLowerCase() !== txHash.toLowerCase()) {
    return { status: "INCONCLUSIVE", reasonCode: "TRON_TRANSACTION_INFO_INVALID" };
  }
  const blockNumber = Number(info.blockNumber);
  const tipHeight = Number(tip.block_header?.raw_data?.number);
  const blockHash = typeof info.blockID === "string" ? info.blockID.toLowerCase() : "";
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0 || !Number.isSafeInteger(tipHeight)
      || tipHeight < blockNumber || !/^[0-9a-f]{64}$/.test(blockHash)) {
    return { status: "INCONCLUSIVE", reasonCode: "TRON_BLOCK_IDENTITY_UNAVAILABLE" };
  }
  const receipt = info.receipt && typeof info.receipt === "object" ? info.receipt as Record<string, unknown> : {};
  const execution = typeof receipt.result === "string" ? receipt.result.toUpperCase() : "";
  const confirmations = tipHeight - blockNumber + 1;
  if (execution && execution !== "SUCCESS") {
    return { status: "SUSPECTED_REORG", blockHash, blockNumber, confirmations, executionStatus: "FAILED", reasonCode: "EXECUTION_STATUS_CHANGED" };
  }
  if (execution !== "SUCCESS" || confirmations < 19) {
    return {
      status: "INCONCLUSIVE", blockHash, blockNumber, confirmations,
      executionStatus: execution === "SUCCESS" ? "SUCCESS" : undefined,
      reasonCode: "TRON_CONFIRMATION_DEPTH_REGRESSED",
    };
  }
  return { status: "CANONICAL", blockHash, blockNumber, confirmations, executionStatus: "SUCCESS" };
}

async function observeUtxoFinality(
  network: "BTC" | "LTC",
  txHash: string,
  endpoints: Record<string, unknown>,
): Promise<FinalityObservation> {
  if (!/^[0-9a-f]{64}$/i.test(txHash)) return { status: "SUSPECTED_REORG", reasonCode: "TX_HASH_MALFORMED" };
  const isBtc = network === "BTC";
  const primary = allowedHttpsUrl(
    isBtc ? endpoints.bitcoin_primary : endpoints.litecoin_primary,
    isBtc ? "mempool.space" : "litecoinspace.org",
  );
  const secondary = allowedHttpsUrl(
    isBtc ? endpoints.bitcoin_secondary : endpoints.litecoin_secondary,
    "api.blockcypher.com",
  );
  if (!primary || !secondary) return { status: "INCONCLUSIVE", reasonCode: "UTXO_PROVIDER_QUORUM_NOT_CONFIGURED" };

  const networkPath = isBtc ? "btc/main" : "ltc/main";
  const [statusResponse, tipResponse, secondaryTxResponse, secondaryTipResponse] = await Promise.all([
    fetch(explorerApiPath(primary, "/tx/" + txHash + "/status"), { signal: AbortSignal.timeout(8_000) }),
    fetch(explorerApiPath(primary, "/blocks/tip/height"), { signal: AbortSignal.timeout(8_000) }),
    fetch(secondary + "/txs/" + txHash + "?includeHex=false", { signal: AbortSignal.timeout(8_000) }),
    fetch("https://" + new URL(secondary).hostname + "/v1/" + networkPath, { signal: AbortSignal.timeout(8_000) }),
  ]);
  if (!statusResponse.ok || !tipResponse.ok || !secondaryTxResponse.ok || !secondaryTipResponse.ok) {
    return { status: "INCONCLUSIVE", reasonCode: "UTXO_PROVIDER_HTTP_ERROR" };
  }

  const primaryStatus = await statusResponse.json() as { confirmed?: unknown; block_height?: unknown; block_hash?: unknown };
  const primaryTipRaw = (await tipResponse.text()).trim();
  const secondaryTx = await secondaryTxResponse.json() as { block_height?: unknown; block_hash?: unknown };
  const secondaryTip = await secondaryTipResponse.json() as { height?: unknown };
  const primaryHeight = Number(primaryStatus.block_height);
  const secondaryHeight = Number(secondaryTx.block_height);
  const primaryTip = Number(primaryTipRaw);
  const secondaryTipHeight = Number(secondaryTip.height);
  const primaryHash = typeof primaryStatus.block_hash === "string" ? primaryStatus.block_hash.toLowerCase() : "";
  const secondaryHash = typeof secondaryTx.block_hash === "string" ? secondaryTx.block_hash.toLowerCase() : "";

  if (primaryStatus.confirmed !== true || !Number.isSafeInteger(primaryHeight) || primaryHeight <= 0
      || !Number.isSafeInteger(secondaryHeight) || secondaryHeight <= 0
      || !Number.isSafeInteger(primaryTip) || primaryTip < primaryHeight
      || !Number.isSafeInteger(secondaryTipHeight) || secondaryTipHeight < secondaryHeight
      || !/^[0-9a-f]{64}$/.test(primaryHash) || !/^[0-9a-f]{64}$/.test(secondaryHash)) {
    return { status: "INCONCLUSIVE", reasonCode: "UTXO_TRANSACTION_NOT_CONFIRMED_OR_INVALID" };
  }
  if (primaryHeight !== secondaryHeight || primaryHash !== secondaryHash) {
    return { status: "INCONCLUSIVE", reasonCode: "UTXO_PROVIDER_BLOCK_MISMATCH" };
  }
  const confirmations = Math.min(primaryTip - primaryHeight + 1, secondaryTipHeight - secondaryHeight + 1);
  const required = isBtc ? 6 : 12;
  if (confirmations < required) {
    return {
      status: "INCONCLUSIVE", blockHash: primaryHash, blockNumber: primaryHeight, confirmations,
      executionStatus: "CONFIRMED", reasonCode: "UTXO_CONFIRMATION_DEPTH_REGRESSED",
    };
  }
  return {
    status: "CANONICAL", blockHash: primaryHash, blockNumber: primaryHeight,
    confirmations, executionStatus: "CONFIRMED",
  };
}

async function observeConfirmedSweep(
  network: string,
  txHash: string,
  endpoints: Record<string, unknown>,
  tronBase: string | null,
  tronApiKey: string | null,
): Promise<FinalityObservation> {
  const normalized = network.toUpperCase().trim();
  if (["ETH", "ETHEREUM", "ERC20", "BSC", "BINANCE", "BEP20"].includes(normalized)) {
    return await observeEvmFinality(normalized, txHash, endpoints);
  }
  if (normalized === "TRON" || normalized === "TRC20") return await observeTronFinality(txHash, tronBase, tronApiKey);
  if (normalized === "BTC" || normalized === "LTC") return await observeUtxoFinality(normalized, txHash, endpoints);
  return { status: "INCONCLUSIVE", reasonCode: "UNSUPPORTED_NETWORK" };
}

async function runConfirmedSweepFinalityMonitor(
  supabaseUrl: string,
  serviceKey: { key: string; legacyJwt: boolean },
  endpoints: Record<string, unknown>,
  tronBase: string | null,
  tronApiKey: string | null,
  maxChecks = 20,
): Promise<JsonObject> {
  const workerId = crypto.randomUUID();
  const report = { checked: 0, canonical: 0, suspected_reorg: 0, inconclusive: 0 };
  const limit = Math.max(1, Math.min(Number.isSafeInteger(maxChecks) ? maxChecks : 20, 20));
  while (report.checked < limit) {
    const claims = await postRpc<Array<Record<string, unknown>>>(supabaseUrl, serviceKey, "claim_confirmed_sweep_finality_check", {
      p_worker_id: workerId, p_lease_seconds: 120,
    });
    const claim = Array.isArray(claims) ? claims[0] : null;
    if (!claim) break;
    const sweepId = typeof claim.sweep_id === "string" ? claim.sweep_id : "";
    const txHash = typeof claim.tx_hash === "string" ? claim.tx_hash : "";
    const network = typeof claim.network === "string" ? claim.network : "";
    if (!sweepId || !txHash || !network) throw new RpcFailure("FINALITY_CLAIM_IDENTITY_INVALID");

    let observation: FinalityObservation;
    try {
      observation = await observeConfirmedSweep(network, txHash, endpoints, tronBase, tronApiKey);
    } catch {
      observation = { status: "INCONCLUSIVE", reasonCode: "FINALITY_OBSERVATION_EXCEPTION" };
    }

    const recorded = await postRpc<Record<string, unknown>>(
      supabaseUrl, serviceKey, "record_confirmed_sweep_finality_observation", {
        p_sweep_id: sweepId,
        p_worker_id: workerId,
        p_tx_hash: txHash,
        p_observation_status: observation.status,
        p_block_hash: observation.blockHash ?? null,
        p_block_number: observation.blockNumber ?? null,
        p_confirmations: observation.confirmations ?? null,
        p_execution_status: observation.executionStatus ?? null,
        p_reason_code: observation.reasonCode ?? null,
        p_details: {},
      },
    );
    if (!recorded || recorded.success !== true || recorded.financial_state_changed !== false) {
      throw new RpcFailure("FINALITY_OBSERVATION_RECORD_FAILED");
    }
    report.checked += 1;
    if (recorded.observation_status === "CANONICAL") report.canonical += 1;
    else if (recorded.observation_status === "SUSPECTED_REORG") report.suspected_reorg += 1;
    else report.inconclusive += 1;
  }
  return { ...report, financial_mutations: 0, broadcasts: 0 };
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return jsonResponse({ status: "method_not_allowed" }, 405);

  const body = await readBoundedBody(req);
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
  const serviceKey = getServiceApiKey();
  if (!supabaseUrl || !serviceKey) return jsonResponse({ status: "not_ready" }, 503);

  let validSignature = false;
  try {
    validSignature = await postRpc<boolean>(supabaseUrl, serviceKey, "verify_wallet_cron_signature", {
      p_timestamp: timestamp,
      p_request_id: requestId,
      p_task: ALLOWED_TASK,
      p_signature: signature,
    });
  } catch {
    return jsonResponse({ status: "authentication_unavailable" }, 503);
  }
  if (validSignature !== true) return jsonResponse({ status: "unauthorized" }, 401);

  const workerId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  let leaseClaimed = false;
  let activeStage = "claim_lease";

  try {
    leaseClaimed = await postRpc<boolean>(supabaseUrl, serviceKey, "claim_wallet_cron_lease", {
      p_worker_id: workerId,
      p_lease_seconds: 300,
    });
    if (leaseClaimed !== true) return jsonResponse({ status: "already_running" }, 409);

    let ledgerRowsScanned = 0;
    let ledgerAnomalies = 0;
    let withdrawalAssetsChecked = 0;

    activeStage = "ledger_reconciliation";
    for (const asset of ASSETS) {
      const rows = await postRpc<unknown>(supabaseUrl, serviceKey, "get_wallet_ledger_reconciliation", {
        p_asset_symbol: asset,
      });
      if (!Array.isArray(rows)) throw new RpcFailure("LEDGER_REPORT_INVALID_SHAPE");
      ledgerRowsScanned += rows.length;
      ledgerAnomalies += rows.filter((row) => {
        if (!row || typeof row !== "object") return true;
        return Boolean((row as Record<string, unknown>).anomaly_code);
      }).length;

      activeStage = "withdrawal_reconciliation";
      const withdrawalRows = await postRpc<unknown>(supabaseUrl, serviceKey, "get_withdrawal_reconciliation_totals", {
        p_asset_symbol: asset,
      });
      if (!Array.isArray(withdrawalRows) || withdrawalRows.length !== 1) {
        throw new RpcFailure("WITHDRAWAL_REPORT_INVALID_SHAPE");
      }
      withdrawalAssetsChecked += 1;
    }

    activeStage = "finality_incident_list";
    const incidents = await postRpc<unknown>(supabaseUrl, serviceKey, "list_open_confirmed_sweep_finality_incidents", {
      p_limit: 100,
    });
    if (!Array.isArray(incidents)) throw new RpcFailure("FINALITY_INCIDENT_REPORT_INVALID_SHAPE");

    activeStage = "custody_readiness";
    const custodyReadiness = await postRpc<Record<string, unknown>>(
      supabaseUrl,
      serviceKey,
      "get_wallet_custody_runtime_readiness",
      {},
    );
    if (!custodyReadiness || (custodyReadiness.state !== "ready" && custodyReadiness.state !== "blocked")) {
      throw new RpcFailure("CUSTODY_READINESS_REPORT_INVALID_SHAPE");
    }

    activeStage = "hot_wallet_key_address_attestation";
    const hotWalletKeyAddressAttestation = await attestHotWalletKeyAddresses(async (secretName) => {
      return await postRpc<string | null>(supabaseUrl, serviceKey, "get_wallet_custody_vault_secret", {
        p_secret_name: secretName,
      });
    });

    activeStage = "provider_probe_config";
    const probeConfiguration = await postRpc<Record<string, unknown>>(
      supabaseUrl,
      serviceKey,
      "get_wallet_provider_probe_configuration",
      {},
    );
    const providerEndpoints = probeConfiguration?.provider_endpoints
      && typeof probeConfiguration.provider_endpoints === "object"
      && !Array.isArray(probeConfiguration.provider_endpoints)
      ? probeConfiguration.provider_endpoints as Record<string, unknown>
      : null;
    if (!providerEndpoints) throw new RpcFailure("PROVIDER_PROBE_CONFIGURATION_INVALID_SHAPE");
    activeStage = "tron_api_key";
    let tronApiKey: string | null = null;
    try {
      const configuredTronKey = await postRpc<unknown>(supabaseUrl, serviceKey, "get_wallet_tron_provider_api_key", {});
      tronApiKey = typeof configuredTronKey === "string" && configuredTronKey.length > 0 ? configuredTronKey : null;
    } catch {
      tronApiKey = null;
    }
    activeStage = "chain_connectivity";
    const chainConnectivity = await probePublicMainnetConnectivity(providerEndpoints, tronApiKey);
    activeStage = "confirmed_sweep_finality_monitor";
    const finalityMonitorReport = await runConfirmedSweepFinalityMonitor(
      supabaseUrl,
      serviceKey,
      providerEndpoints,
      typeof providerEndpoints.tron_base === "string" ? providerEndpoints.tron_base : null,
      tronApiKey,
      20,
    );
    const readinessBlockers = Array.isArray(custodyReadiness.blockers)
      ? custodyReadiness.blockers.filter((item): item is string => typeof item === "string" && /^[A-Z0-9_]{3,80}$/.test(item))
      : [];
    const missingProviderSecrets = Array.isArray(custodyReadiness.missing_provider_secret_names)
      ? custodyReadiness.missing_provider_secret_names.filter((item): item is string => typeof item === "string" && /^wayones_[a-z0-9_]{3,80}$/.test(item))
      : [];
    const missingCustodySecrets = Array.isArray(custodyReadiness.missing_custody_secret_names)
      ? custodyReadiness.missing_custody_secret_names.filter((item): item is string => typeof item === "string" && /^wayones_[a-z0-9_]{3,80}$/.test(item))
      : [];
    const readinessCounts = custodyReadiness.counts && typeof custodyReadiness.counts === "object" && !Array.isArray(custodyReadiness.counts)
      ? custodyReadiness.counts as Record<string, unknown>
      : {};

    const summary = {
      assets_checked: ASSETS,
      ledger_rows_scanned: ledgerRowsScanned,
      ledger_anomalies: ledgerAnomalies,
      withdrawal_assets_checked: withdrawalAssetsChecked,
      open_finality_incidents: incidents.length,
      custody_readiness_state: custodyReadiness.state,
      custody_readiness_blockers: readinessBlockers,
      missing_provider_secret_names: missingProviderSecrets,
      missing_custody_secret_names: missingCustodySecrets,
      custody_readiness_counts: readinessCounts,
      hot_wallet_key_address_attestation: hotWalletKeyAddressAttestation,
      chain_connectivity: chainConnectivity,
      confirmed_sweep_finality_monitor: finalityMonitorReport,
      financial_mutations: 0,
      broadcasts: 0,
    };

    activeStage = "record_success";
    await postRpc<number>(supabaseUrl, serviceKey, "record_wallet_cron_run", {
      p_job_name: ALLOWED_TASK,
      p_status: "succeeded",
      p_summary: summary,
      p_started_at: startedAt,
      p_failure_code: null,
    });

    console.log("[wallet-cron-runner] read-only reconciliation completed", {
      ledger_rows_scanned: ledgerRowsScanned,
      ledger_anomalies: ledgerAnomalies,
      withdrawal_assets_checked: withdrawalAssetsChecked,
      open_finality_incidents: incidents.length,
      custody_readiness_state: custodyReadiness.state,
      custody_readiness_blocker_count: readinessBlockers.length,
      chain_connectivity_state: chainConnectivity.state,
      confirmed_sweep_finality_checked: finalityMonitorReport.checked,
      confirmed_sweep_finality_incidents: finalityMonitorReport.suspected_reorg,
    });
    return jsonResponse({ status: "succeeded", task: ALLOWED_TASK, summary });
  } catch (error) {
    const failureCode = activeStage === "chain_connectivity"
      ? "CHAIN_CONNECTIVITY_PROBE_FAILED"
      : activeStage === "tron_api_key"
        ? "TRON_PROVIDER_KEY_LOOKUP_FAILED"
        : activeStage === "provider_probe_config"
          ? "PROVIDER_PROBE_CONFIGURATION_FAILED"
          : activeStage === "custody_readiness"
            ? "CUSTODY_READINESS_RPC_FAILED"
            : "WALLET_CRON_EXECUTION_ERROR";
    const errorClass = error instanceof Error && /^[A-Za-z]+Error$/.test(error.name)
      ? error.name
      : "UnknownError";
    try {
      await postRpc<number>(supabaseUrl, serviceKey, "record_wallet_cron_run", {
        p_job_name: ALLOWED_TASK,
        p_status: "failed",
        p_summary: { financial_mutations: 0, broadcasts: 0 },
        p_started_at: startedAt,
        p_failure_code: failureCode,
      });
    } catch {
      console.error("[wallet-cron-runner] failure record could not be persisted");
    }
    console.error("[wallet-cron-runner] read-only reconciliation failed", {
      failure_code: failureCode,
      failure_stage: activeStage,
      error_class: errorClass,
    });
    return jsonResponse({ status: "failed", code: failureCode, stage: activeStage }, 503);
  } finally {
    if (leaseClaimed) {
      try {
        await postRpc<boolean>(supabaseUrl, serviceKey, "release_wallet_cron_lease", {
          p_worker_id: workerId,
        });
      } catch {
        console.error("[wallet-cron-runner] lease release deferred to expiry");
      }
    }
  }
});