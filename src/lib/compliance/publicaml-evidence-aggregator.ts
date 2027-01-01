/**
 * PublicAML Complete On-Chain KYT Evidence Aggregator
 *
 * Verified against PublicAML Live OpenAPI 3.1.0 Specification:
 *   docs/production-readiness/specs/publicaml-openapi-2026-12-18.json
 *   API Title: PublicAML Intelligence API (Version 1.0.0)
 *
 * Explicitly distinguishes:
 *   1. Address screening (`/v2/enrich`) — documented non-deprecated batch endpoint.
 *   2. Provenance & hop tracing (`/v2/risk-path`, `/v2/risk-path/txs`) — documented non-deprecated endpoints.
 *   3. Raw transfer & counterparty listing (`/v1/transactions`, `/v1/address-transactions`, `/v1/swap-through`).
 *      These return graph edges and coverage metrics only; they do NOT produce clean AML verdicts alone.
 *   4. Transaction decisions are composed from internally verified chain transaction evidence
 *      plus `/v2/enrich` risk scores for every input/output participant. The deprecated
 *      `/v1/tx-enrich` endpoint is never called.
 *
 * All responses fail closed into CanonicalKytOutcome:
 *   APPROVED | REVIEW | BLOCKED | UNAVAILABLE
 */

import { createHash } from 'node:crypto';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';

export const PUBLICAML_CONTRACT_VERSION = 'openapi-3.1.0-live-2026-12-31-v2-composite' as const;
export const PUBLICAML_AGGREGATOR_POLICY_VERSION = 'publicaml-kyt-composite-2026-12-31' as const;
export const PUBLICAML_HOST = 'intelapi.publicaml.org' as const;

export const PUBLICAML_ENDPOINTS = Object.freeze({
  v2Enrich: 'https://intelapi.publicaml.org/v2/enrich',
  v2RiskPath: 'https://intelapi.publicaml.org/v2/risk-path',
  v2RiskPathTxs: 'https://intelapi.publicaml.org/v2/risk-path/txs',
  v1Transactions: 'https://intelapi.publicaml.org/v1/transactions',
  v1AddressTransactions: 'https://intelapi.publicaml.org/v1/address-transactions',
  v1SwapThrough: 'https://intelapi.publicaml.org/v1/swap-through',
} as const);

export type PublicAmlNetworkCode = 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON';
export type PublicAmlAsset = 'BTC' | 'LTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT';
export type PublicAmlAddressChain = 'BTC' | 'ETH' | 'BSC' | 'TRON';
export type PublicAmlTxChain = 'bitcoin' | 'ethereum' | 'bsc' | 'tron';
export type CanonicalKytOutcome = 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';
export type LegacyKytDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';

export interface PublicAmlVerifiedTransactionEvidence {
  verificationMethod: 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' | 'CHAIN_RECEIPT_AND_TRANSFER_EVENT';
  txHash: string;
  blockNumber: number;
  blockHash: string;
  focusAddress: string;
  participantAddresses: string[];
  participantCoverageComplete: true;
  tokenContract?: string | null;
}

export interface PublicAmlEvidenceInput {
  direction: 'deposit' | 'withdrawal' | 'sweep';
  asset: PublicAmlAsset;
  networkCode: PublicAmlNetworkCode;
  addresses: string[];
  txHash?: string;
  blockNumber?: number;
  blockHash?: string;
  tokenContract?: string | null;
  focusAddress?: string;
  counterpartyAddresses?: string[];
  verifiedTransactionEvidence?: PublicAmlVerifiedTransactionEvidence;
  userId?: string;
  requireFullTransactionScreening?: boolean;
  includeRiskPathTrace?: boolean;
  riskPathSources?: Array<{ src: string; direction: 'in' | 'out' }>;
  includeRawEdgeContext?: boolean;
  includeSwapThroughCheck?: boolean;
  evidenceTtlMs?: number;
}

export interface PublicAmlEvidenceAggregationResult {
  outcome: CanonicalKytOutcome;
  legacyDecision: LegacyKytDecision;
  policyVersion: string;
  providerContractVersion: string;
  providerName: string;
  reasonCodes: string[];
  warnings: string[];
  partialEvidence: boolean;
  deprecatedEndpointDetected: boolean;
  sunsetHeader: string | null;
  riskPathStatus: string | null;
  screeningId: string | null;
  transactionScreeningReference: string | null;
  transactionRiskScore: number | null;
  transactionRiskLevel: string | null;
  transactionDecision: string | null;
  riskScore: number | null;
  participantAddresses: string[];
  swapBeneficiaries: string[];
  rawResponseSha256: string;
  sanitizedEvidence: Record<string, unknown>;
  retryAfterSeconds: number | null;
  evaluatedAtIso: string;
  expiresAtIso: string;
}

const MAX_CONCURRENT_PUBLICAML_REQUESTS = 4;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 5;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000;
const DEFAULT_RETRY_WAIT_CAP_MS = 1_500;
const DEFAULT_EVIDENCE_TTL_MS = 15 * 60_000;

const SANCTIONS_CATEGORIES = new Set([
  'sanction',
  'sanctions',
  'ofac',
  'terrorism',
  'terrorist_financing',
  'csam',
  'stolen_funds',
  'ransomware',
]);

const HIGH_RISK_CATEGORIES = new Set([
  'darknet_market',
  'mixer',
  'tumbler',
  'fraud',
  'scam',
  'illicit_actor',
  'phishing',
  'hack',
  'issuer-freeze-unattributed',
]);

export interface PublicAmlAggregatorOptions {
  maxRetries?: number;
  maxRetryDelayMs?: number;
  timeoutMs?: number;
  bypassCircuitBreaker?: boolean;
  sleepImpl?: (ms: number) => Promise<void>;
}

class CircuitBreakerState {
  consecutiveFailures = 0;
  openUntilMs = 0;
}

const globalCircuitBreaker = new CircuitBreakerState();
let inFlightRequests = 0;
const waitQueue: Array<() => void> = [];

export function resetPublicAmlAggregatorRuntimeForTests(): void {
  globalCircuitBreaker.consecutiveFailures = 0;
  globalCircuitBreaker.openUntilMs = 0;
  inFlightRequests = 0;
  waitQueue.length = 0;
}

async function withConcurrencySlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlightRequests >= MAX_CONCURRENT_PUBLICAML_REQUESTS) {
    await new Promise<void>((resolve) => waitQueue.push(resolve));
  }
  inFlightRequests += 1;
  try {
    return await fn();
  } finally {
    inFlightRequests = Math.max(0, inFlightRequests - 1);
    const next = waitQueue.shift();
    if (next) next();
  }
}

export function mapNetworkToPublicAmlAddressChain(
  networkCode: PublicAmlNetworkCode,
): PublicAmlAddressChain | null {
  switch (networkCode) {
    case 'BTC':
      return 'BTC';
    case 'ETH':
    case 'ERC20':
      return 'ETH';
    case 'BEP20':
    case 'BSC':
      return 'BSC';
    case 'TRC20':
    case 'TRON':
      return 'TRON';
    case 'LTC':
    default:
      return null;
  }
}

export function mapNetworkToPublicAmlTxChain(
  networkCode: PublicAmlNetworkCode,
): PublicAmlTxChain | null {
  switch (networkCode) {
    case 'BTC':
      return 'bitcoin';
    case 'ETH':
    case 'ERC20':
      return 'ethereum';
    case 'BEP20':
    case 'BSC':
      return 'bsc';
    case 'TRC20':
    case 'TRON':
      return 'tron';
    case 'LTC':
    default:
      return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeTxHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/^0x/, '');
  return normalized.length >= 32 && normalized.length <= 128 && /^[a-f0-9]+$/.test(normalized)
    ? normalized
    : null;
}

function addressEquals(chain: PublicAmlTxChain, actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  return chain === 'ethereum' || chain === 'bsc'
    ? actual.trim().toLowerCase() === expected.trim().toLowerCase()
    : actual.trim() === expected.trim();
}

function validScore(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : undefined;
}

function parseRetryAfter(headers: Headers | undefined): number | null {
  if (!headers) return null;
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const numeric = Number(raw.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(86_400, Math.ceil(numeric));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(86_400, Math.ceil((dateMs - Date.now()) / 1000)));
  }
  return null;
}

function toLegacyDecision(outcome: CanonicalKytOutcome): LegacyKytDecision {
  switch (outcome) {
    case 'APPROVED':
      return 'APPROVED';
    case 'REVIEW':
      return 'MANUAL_REVIEW';
    case 'BLOCKED':
      return 'REJECTED';
    case 'UNAVAILABLE':
    default:
      return 'SCREENING_UNAVAILABLE';
  }
}

function escalateOutcome(
  current: CanonicalKytOutcome,
  candidate: CanonicalKytOutcome,
): CanonicalKytOutcome {
  // Precedence for fail-closed compliance: BLOCKED > UNAVAILABLE > REVIEW > APPROVED
  const rank: Record<CanonicalKytOutcome, number> = {
    APPROVED: 0,
    REVIEW: 1,
    UNAVAILABLE: 2,
    BLOCKED: 3,
  };
  return rank[candidate] > rank[current] ? candidate : current;
}

function validateAllowedEndpoint(urlRaw: string, requiredPathname?: string): URL | null {
  try {
    const parsed = new URL(urlRaw);
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== PUBLICAML_HOST ||
      parsed.username ||
      parsed.password ||
      (requiredPathname && parsed.pathname !== requiredPathname)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

interface HttpCallOutcome {
  ok: boolean;
  status: number;
  body: unknown;
  rawText: string;
  retryAfterSeconds: number | null;
  deprecatedHeader: boolean;
  sunsetHeader: string | null;
  errorCode?: string;
}

async function postPublicAmlJson(params: {
  url: string;
  requiredPathname?: string;
  payload: unknown;
  apiKey?: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  maxRetries: number;
  maxRetryDelayMs: number;
  bypassCircuitBreaker: boolean;
  sleepImpl: (ms: number) => Promise<void>;
}): Promise<HttpCallOutcome> {
  const endpoint = validateAllowedEndpoint(params.url, params.requiredPathname);
  if (!endpoint) {
    return {
      ok: false,
      status: 0,
      body: null,
      rawText: '',
      retryAfterSeconds: null,
      deprecatedHeader: false,
      sunsetHeader: null,
      errorCode: 'KYT_PUBLICAML_ENDPOINT_NOT_ALLOWED',
    };
  }

  if (!params.bypassCircuitBreaker && Date.now() < globalCircuitBreaker.openUntilMs) {
    const remainingSec = Math.ceil((globalCircuitBreaker.openUntilMs - Date.now()) / 1000);
    return {
      ok: false,
      status: 503,
      body: null,
      rawText: '',
      retryAfterSeconds: Math.max(1, remainingSec),
      deprecatedHeader: false,
      sunsetHeader: null,
      errorCode: 'KYT_CIRCUIT_BREAKER_OPEN',
    };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (params.apiKey) {
    headers['X-API-Key'] = params.apiKey;
  }

  let lastErrorCode = 'KYT_TIMEOUT_OR_NETWORK_ERROR';
  let lastStatus = 0;
  let lastRetryAfter: number | null = null;

  for (let attempt = 0; attempt <= params.maxRetries; attempt += 1) {
    try {
      const response = await withConcurrencySlot(() =>
        params.fetchImpl(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(params.payload),
          signal: AbortSignal.timeout(params.timeoutMs),
          cache: 'no-store',
          redirect: 'error',
        }),
      );

      const depHeader = response.headers?.get('deprecation')?.trim().toLowerCase() === 'true';
      const sunsetHeader = response.headers?.get('sunset')?.trim() || null;

      if (response.ok) {
        globalCircuitBreaker.consecutiveFailures = 0;
        globalCircuitBreaker.openUntilMs = 0;
        let rawText = '';
        let parsedBody: unknown = null;
        try {
          if (typeof response.text === 'function') {
            rawText = await response.text();
            parsedBody = JSON.parse(rawText);
          } else {
            parsedBody = await response.json();
            rawText = JSON.stringify(parsedBody);
          }
        } catch {
          return {
            ok: false,
            status: response.status,
            body: null,
            rawText: '',
            retryAfterSeconds: null,
            deprecatedHeader: depHeader,
            sunsetHeader,
            errorCode: 'KYT_MALFORMED_JSON_BODY',
          };
        }

        return {
          ok: true,
          status: response.status,
          body: parsedBody,
          rawText,
          retryAfterSeconds: null,
          deprecatedHeader: depHeader,
          sunsetHeader,
        };
      }

      lastStatus = response.status;
      lastRetryAfter = response.status === 429 ? parseRetryAfter(response.headers) : null;
      lastErrorCode =
        response.status === 429
          ? 'KYT_RATE_LIMITED_429'
          : `KYT_HTTP_ERROR_${response.status}`;

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < params.maxRetries) {
        const retryWaitMs =
          lastRetryAfter !== null
            ? Math.min(lastRetryAfter * 1000, params.maxRetryDelayMs)
            : Math.min(150 * (attempt + 1), params.maxRetryDelayMs);
        if (lastRetryAfter !== null && lastRetryAfter * 1000 > params.maxRetryDelayMs) {
          // Do not stall worker slots when upstream demands a long backoff window.
          break;
        }
        await params.sleepImpl(retryWaitMs);
        continue;
      }

      if (response.status >= 500) {
        globalCircuitBreaker.consecutiveFailures += 1;
      }
      break;
    } catch {
      lastStatus = 0;
      lastErrorCode = 'KYT_TIMEOUT_OR_NETWORK_ERROR';
      globalCircuitBreaker.consecutiveFailures += 1;
      if (attempt < params.maxRetries) {
        await params.sleepImpl(Math.min(150 * (attempt + 1), params.maxRetryDelayMs));
        continue;
      }
      break;
    }
  }

  if (globalCircuitBreaker.consecutiveFailures >= DEFAULT_CIRCUIT_FAILURE_THRESHOLD) {
    globalCircuitBreaker.openUntilMs = Date.now() + DEFAULT_CIRCUIT_COOLDOWN_MS;
  }

  return {
    ok: false,
    status: lastStatus,
    body: null,
    rawText: '',
    retryAfterSeconds: lastRetryAfter,
    deprecatedHeader: false,
    sunsetHeader: null,
    errorCode: lastErrorCode,
  };
}

/**
 * Screens an on-chain operation (address set, transaction hash, optional provenance trace,
 * optional DEX swap beneficiaries, and coverage telemetry) across all documented PublicAML
 * endpoints while strictly preventing raw edge listings from impersonating AML approval.
 */
export async function screenTransactionWithEvidenceAggregator(
  input: PublicAmlEvidenceInput,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
  options: PublicAmlAggregatorOptions = {},
): Promise<PublicAmlEvidenceAggregationResult> {
  const providerName = env.KYT_PROVIDER_NAME?.trim() || 'publicaml';
  const ttlMs = Math.max(1_000, Math.min(3_600_000, input.evidenceTtlMs ?? DEFAULT_EVIDENCE_TTL_MS));
  const evaluatedAtIso = new Date().toISOString();
  const expiresAtIso = new Date(Date.now() + ttlMs).toISOString();
  const reasonCodes = new Set<string>();
  const warnings = new Set<string>();
  const rawHashBuilder = createHash('sha256');
  const rawPayloadsForHash: string[] = [];

  const finalize = (partial: Partial<PublicAmlEvidenceAggregationResult> & { outcome: CanonicalKytOutcome }): PublicAmlEvidenceAggregationResult => {
    for (const chunk of rawPayloadsForHash) {
      rawHashBuilder.update(chunk);
      rawHashBuilder.update('\n');
    }
    const rawResponseSha256 =
      rawPayloadsForHash.length > 0
        ? rawHashBuilder.digest('hex')
        : createHash('sha256').update('no-provider-response').digest('hex');

    return {
      outcome: partial.outcome,
      legacyDecision: toLegacyDecision(partial.outcome),
      policyVersion: PUBLICAML_AGGREGATOR_POLICY_VERSION,
      providerContractVersion: PUBLICAML_CONTRACT_VERSION,
      providerName,
      reasonCodes: Array.from(reasonCodes),
      warnings: Array.from(warnings),
      partialEvidence: partial.partialEvidence ?? false,
      deprecatedEndpointDetected: partial.deprecatedEndpointDetected ?? false,
      sunsetHeader: partial.sunsetHeader ?? null,
      riskPathStatus: partial.riskPathStatus ?? null,
      screeningId: partial.screeningId ?? null,
      transactionScreeningReference: partial.transactionScreeningReference ?? null,
      transactionRiskScore: partial.transactionRiskScore ?? null,
      transactionRiskLevel: partial.transactionRiskLevel ?? null,
      transactionDecision: partial.transactionDecision ?? null,
      riskScore: partial.riskScore ?? null,
      participantAddresses: partial.participantAddresses ?? [],
      swapBeneficiaries: partial.swapBeneficiaries ?? [],
      rawResponseSha256,
      sanitizedEvidence: partial.sanitizedEvidence ?? {},
      retryAfterSeconds: partial.retryAfterSeconds ?? null,
      evaluatedAtIso,
      expiresAtIso,
    };
  };

  if (!isProductionCapabilityReleased('onchainScreening', env)) {
    reasonCodes.add('ONCHAIN_SCREENING_RELEASE_DISABLED');
    return finalize({ outcome: 'UNAVAILABLE' });
  }

  const addressChain = mapNetworkToPublicAmlAddressChain(input.networkCode);
  const txChain = mapNetworkToPublicAmlTxChain(input.networkCode);
  if (!addressChain || !txChain) {
    reasonCodes.add('KYT_PROVIDER_UNSUPPORTED_NETWORK');
    return finalize({ outcome: 'UNAVAILABLE' });
  }

  const normalizedAddresses = Array.from(
    new Set(
      [...input.addresses, ...(input.focusAddress ? [input.focusAddress] : [])]
        .filter((a): a is string => typeof a === 'string')
        .map((a) => a.trim())
        .filter((a) => a.length > 0 && a.length <= 256),
    ),
  );
  if (normalizedAddresses.length === 0 || normalizedAddresses.length > 100) {
    reasonCodes.add('KYT_INVALID_ADDRESS_BATCH');
    return finalize({ outcome: 'UNAVAILABLE' });
  }

  const timeoutMs = options.timeoutMs ?? 8_000;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_RETRY_WAIT_CAP_MS;
  const bypassCircuitBreaker = options.bypassCircuitBreaker ?? fetchImpl !== fetch;
  const sleepImpl =
    options.sleepImpl ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const apiKey = env.KYT_SCREENING_API_KEY?.trim() || undefined;

  let outcome: CanonicalKytOutcome = 'APPROVED';
  let partialEvidence = false;
  let deprecatedEndpointDetected = false;
  let sunsetHeader: string | null = null;
  let screeningId: string | null = null;
  let highestRiskScore: number | null = null;
  let riskPathStatus: string | null = null;
  let txScreeningRef: string | null = null;
  let txRiskScore: number | null = null;
  let txRiskLevel: string | null = null;
  let txDecision: string | null = null;
  let retryAfterSeconds: number | null = null;
  const participantAddresses = new Set<string>(normalizedAddresses);
  const swapBeneficiaries = new Set<string>();
  const sanitizedEvidence: Record<string, unknown> = {
    networkCode: input.networkCode,
    asset: input.asset,
    txHash: normalizeTxHash(input.txHash),
    blockNumber: input.blockNumber ?? null,
    blockHash: input.blockHash ?? null,
    tokenContract: input.tokenContract ?? null,
  };

  // 1. Call documented non-deprecated /v2/enrich for address batch
  const enrichUrl = env.KYT_SCREENING_API_URL?.trim() || PUBLICAML_ENDPOINTS.v2Enrich;
  const enrichCall = await postPublicAmlJson({
    url: enrichUrl,
    requiredPathname: '/v2/enrich',
    payload: {
      addresses: normalizedAddresses.map((wallet_address) => ({
        wallet_address,
        chain: addressChain,
      })),
      include: ['risk', 'axes'],
    },
    apiKey,
    fetchImpl,
    timeoutMs,
    maxRetries,
    maxRetryDelayMs,
    bypassCircuitBreaker,
    sleepImpl,
  });

  if (!enrichCall.ok) {
    reasonCodes.add(enrichCall.errorCode || 'KYT_V2_ENRICH_FAILED');
    return finalize({
      outcome: 'UNAVAILABLE',
      retryAfterSeconds: enrichCall.retryAfterSeconds,
      sanitizedEvidence,
    });
  }

  rawPayloadsForHash.push(enrichCall.rawText);
  const enrichBody = isRecord(enrichCall.body) ? enrichCall.body : null;
  if (!enrichBody || !Array.isArray(enrichBody.entities)) {
    reasonCodes.add('KYT_MALFORMED_RESPONSE');
    return finalize({ outcome: 'UNAVAILABLE', sanitizedEvidence });
  }

  if (typeof enrichBody.request_id === 'string' && enrichBody.request_id.trim()) {
    screeningId = enrichBody.request_id.trim().slice(0, 128);
  }

  if (isRecord(enrichBody.maintenance) && enrichBody.maintenance.active === true) {
    warnings.add('PROVIDER_CHAIN_MAINTENANCE_ACTIVE');
    partialEvidence = true;
    outcome = escalateOutcome(outcome, 'UNAVAILABLE');
  }

  if (isRecord(enrichBody.degraded)) {
    const degradedEntries = Object.entries(enrichBody.degraded).filter(([, val]) => Boolean(val));
    if (degradedEntries.length > 0) {
      warnings.add('PROVIDER_SUBSYSTEM_DEGRADED');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'REVIEW');
    }
  }

  if (
    (Array.isArray(enrichBody.warnings) && enrichBody.warnings.length > 0) ||
    enrichBody.partial === true ||
    enrichBody.degraded === true
  ) {
    warnings.add('KYT_PROVIDER_WARNING_PRESENT');
    reasonCodes.add('KYT_PROVIDER_WARNING_PRESENT');
    partialEvidence = true;
    outcome = escalateOutcome(outcome, 'REVIEW');
  }

  // Check PublicAML PropagationRebuild marker on /v2/enrich (LOW is lower-bound during rebuild!)
  if (
    isRecord(enrichBody.propagation) &&
    (enrichBody.propagation.status === 'rebuilding' || enrichBody.propagation.complete === false)
  ) {
    warnings.add('PUBLICAML_CHAIN_REPROPAGATION_IN_PROGRESS');
    reasonCodes.add('PUBLICAML_CHAIN_REPROPAGATION_IN_PROGRESS');
    partialEvidence = true;
    outcome = escalateOutcome(outcome, 'REVIEW');
  }

  if (Array.isArray(enrichBody.not_found) && enrichBody.not_found.length > 0) {
    const missingAny = enrichBody.not_found.some((entry) => {
      if (typeof entry === 'string') {
        return normalizedAddresses.some((addr) => addressEquals(txChain, entry, addr));
      }
      if (isRecord(entry)) {
        return normalizedAddresses.some((addr) =>
          addressEquals(txChain, entry.wallet_address, addr),
        );
      }
      return false;
    });
    if (missingAny) {
      reasonCodes.add('KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }
  }

  const entities = enrichBody.entities.filter(isRecord);
  for (const addr of normalizedAddresses) {
    const entity = entities.find(
      (item) =>
        typeof item.wallet_address === 'string' &&
        addressEquals(txChain, item.wallet_address, addr) &&
        typeof item.chain === 'string' &&
        item.chain.toUpperCase() === addressChain,
    );

    if (!entity || !isRecord(entity.risk)) {
      reasonCodes.add('KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }

    if (
      isRecord(entity.propagation) &&
      (entity.propagation.status === 'rebuilding' || entity.propagation.complete === false)
    ) {
      warnings.add('PUBLICAML_CHAIN_REPROPAGATION_IN_PROGRESS');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'REVIEW');
    }

    const risk = entity.risk;
    if (risk.scored === false || typeof risk.score !== 'number' || !Number.isFinite(risk.score)) {
      reasonCodes.add('KYT_RISK_UNSCORABLE');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }
    if (risk.score < 0 || risk.score > 100) {
      reasonCodes.add('KYT_MALFORMED_RISK_SCORE');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }

    highestRiskScore = highestRiskScore === null ? risk.score : Math.max(highestRiskScore, risk.score);
    const riskLevel = typeof risk.level === 'string' ? risk.level.trim().toLowerCase() : '';
    const axes = isRecord(entity.axes) ? entity.axes : {};
    const legalStatus = isRecord(axes.legal_status) ? axes.legal_status : null;
    const assetControl = isRecord(axes.asset_control) ? axes.asset_control : null;
    const legalCategory =
      typeof legalStatus?.category === 'string' ? legalStatus.category.toLowerCase() : '';
    const controlCategory =
      typeof assetControl?.category === 'string' ? assetControl.category.toLowerCase() : '';
    const frozenDirect =
      isRecord(risk.breakdown) && isRecord(risk.breakdown.frozen_direct)
        ? risk.breakdown.frozen_direct
        : null;
    const issuers = [
      ...(Array.isArray(assetControl?.issuers) ? assetControl.issuers : []),
      ...(Array.isArray(frozenDirect?.issuers) ? frozenDirect.issuers : []),
    ]
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.toLowerCase());
    const frozenAssets = [
      ...(Array.isArray(assetControl?.assets) ? assetControl.assets : []),
      ...(Array.isArray(frozenDirect?.tokens) ? frozenDirect.tokens : []),
    ]
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.toUpperCase());
    const issuerFrozenForAsset =
      input.asset === 'USDT' && (issuers.includes('tether') || frozenAssets.includes('USDT'));
    const propagatedCats =
      isRecord(risk.breakdown) && Array.isArray(risk.breakdown.propagated_sources)
        ? risk.breakdown.propagated_sources
            .map((s) => (isRecord(s) && typeof s.category === 'string' ? s.category.toLowerCase() : null))
            .filter((v): v is string => Boolean(v))
        : [];

    if (
      SANCTIONS_CATEGORIES.has(legalCategory) ||
      issuerFrozenForAsset ||
      riskLevel === 'severe' ||
      riskLevel === 'critical' ||
      propagatedCats.some((c) => SANCTIONS_CATEGORIES.has(c)) ||
      risk.score >= 90
    ) {
      if (SANCTIONS_CATEGORIES.has(legalCategory)) reasonCodes.add('SANCTIONS_MATCH');
      if (issuerFrozenForAsset) reasonCodes.add('TOKEN_ISSUER_FREEZE_MATCH');
      if (!SANCTIONS_CATEGORIES.has(legalCategory) && !issuerFrozenForAsset) {
        reasonCodes.add('SEVERE_ILLICIT_EXPOSURE');
      }
      outcome = escalateOutcome(outcome, 'BLOCKED');
    } else if (
      controlCategory === 'issuer-freeze' ||
      riskLevel === 'high' ||
      riskLevel === 'medium' ||
      propagatedCats.some((c) => HIGH_RISK_CATEGORIES.has(c)) ||
      risk.score >= 50
    ) {
      reasonCodes.add('ELEVATED_RISK_REQUIRES_COMPLIANCE_REVIEW');
      outcome = escalateOutcome(outcome, 'REVIEW');
    } else if (riskLevel === 'low' || riskLevel === 'none' || risk.score < 50) {
      reasonCodes.add('KYT_ADDRESS_CLEAR');
    } else {
      reasonCodes.add('KYT_UNRECOGNIZED_RISK_LEVEL');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }
  }

  sanitizedEvidence.v2EnrichChecked = true;

  // 2. Optional documented /v2/risk-path check (propagation rebuilding / broken / truncated paths)
  if (input.includeRiskPathTrace && input.riskPathSources && input.riskPathSources.length > 0) {
    const focusAddr = input.focusAddress?.trim() || normalizedAddresses[0];
    const rpCall = await postPublicAmlJson({
      url: PUBLICAML_ENDPOINTS.v2RiskPath,
      payload: {
        chain: txChain,
        address: focusAddr,
        paths: input.riskPathSources,
      },
      apiKey,
      fetchImpl,
      timeoutMs,
      maxRetries,
      maxRetryDelayMs,
      bypassCircuitBreaker,
      sleepImpl,
    });

    if (!rpCall.ok || !isRecord(rpCall.body)) {
      warnings.add('KYT_RISK_PATH_UNAVAILABLE');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'REVIEW');
      riskPathStatus = 'unavailable';
    } else {
      rawPayloadsForHash.push(rpCall.rawText);
      const rpBody = rpCall.body;
      if (
        isRecord(rpBody.propagation) &&
        (rpBody.propagation.status === 'rebuilding' || rpBody.propagation.complete === false)
      ) {
        warnings.add('RISK_PATH_CHAIN_REPROPAGATION_IN_PROGRESS');
        partialEvidence = true;
        outcome = escalateOutcome(outcome, 'REVIEW');
      }
      const paths = Array.isArray(rpBody.paths) ? rpBody.paths.filter(isRecord) : [];
      const statuses = paths
        .map((p) => (typeof p.status === 'string' ? p.status : null))
        .filter((s): s is string => Boolean(s));
      riskPathStatus = statuses[0] || 'unknown';
      for (const p of paths) {
        if (
          p.status === 'broken' ||
          p.status === 'too_long' ||
          p.status === 'unsupported' ||
          p.status === 'not_found'
        ) {
          warnings.add(`RISK_PATH_${String(p.status).toUpperCase()}`);
          partialEvidence = true;
          outcome = escalateOutcome(outcome, 'REVIEW');
        }
        if (p.risk_partial === true || p.graph_partial === true) {
          warnings.add('RISK_PATH_PARTIAL_GRAPH_OR_SCORE');
          partialEvidence = true;
          outcome = escalateOutcome(outcome, 'REVIEW');
        }
        if (Array.isArray(p.links)) {
          for (const link of p.links) {
            if (!isRecord(link)) continue;
            if (link.txs_truncated === true) {
              warnings.add('RISK_PATH_TXS_TRUNCATED');
              partialEvidence = true;
              outcome = escalateOutcome(outcome, 'REVIEW');
            }
            if (link.unread_reason || link.txs_unavailable) {
              warnings.add('RISK_PATH_TX_HISTORY_UNAVAILABLE');
              partialEvidence = true;
              outcome = escalateOutcome(outcome, 'REVIEW');
            }
          }
        }
      }
      sanitizedEvidence.riskPathChecked = true;
    }
  }

  // 3. Optional /v1/swap-through check — extracts swap beneficiaries and verifies they are clean
  const normalizedHash = normalizeTxHash(input.txHash);
  if (input.includeSwapThroughCheck && normalizedHash) {
    const swapCall = await postPublicAmlJson({
      url: PUBLICAML_ENDPOINTS.v1SwapThrough,
      payload: {
        tx_hash: input.txHash!.trim(),
        chain: txChain,
        ...(Number.isSafeInteger(input.blockNumber) && (input.blockNumber ?? 0) > 0
          ? { block_number: input.blockNumber }
          : {}),
      },
      apiKey,
      fetchImpl,
      timeoutMs,
      maxRetries,
      maxRetryDelayMs,
      bypassCircuitBreaker,
      sleepImpl,
    });

    if (swapCall.ok && isRecord(swapCall.body)) {
      rawPayloadsForHash.push(swapCall.rawText);
      const swapBody = swapCall.body;
      if (Array.isArray(swapBody.warnings) && swapBody.warnings.length > 0) {
        warnings.add('SWAP_THROUGH_EDGE_WARNINGS');
        partialEvidence = true;
        outcome = escalateOutcome(outcome, 'REVIEW');
      }
      if (Array.isArray(swapBody.swap_beneficiaries)) {
        for (const b of swapBody.swap_beneficiaries) {
          if (typeof b === 'string' && b.trim()) {
            swapBeneficiaries.add(b.trim());
            participantAddresses.add(b.trim());
          }
        }
      }
      sanitizedEvidence.swapThroughChecked = true;
    } else if (!swapCall.ok) {
      warnings.add('SWAP_THROUGH_UNAVAILABLE');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'REVIEW');
    }
  }

  // 4. Optional /v1/address-transactions raw edge inspection (coverage gaps check ONLY; never clean alone)
  if (input.includeRawEdgeContext) {
    const subjectAddr = input.focusAddress?.trim() || normalizedAddresses[0];
    const addrTxCall = await postPublicAmlJson({
      url: PUBLICAML_ENDPOINTS.v1AddressTransactions,
      payload: {
        address: subjectAddr,
        chain: txChain,
        limit: 50,
      },
      apiKey,
      fetchImpl,
      timeoutMs,
      maxRetries,
      maxRetryDelayMs,
      bypassCircuitBreaker,
      sleepImpl,
    });
    if (addrTxCall.ok && isRecord(addrTxCall.body)) {
      rawPayloadsForHash.push(addrTxCall.rawText);
      const cov = isRecord(addrTxCall.body.coverage) ? addrTxCall.body.coverage : null;
      if (
        cov &&
        ((Array.isArray(cov.gaps) && cov.gaps.length > 0) ||
          (typeof cov.unattributed_transfers === 'number' && cov.unattributed_transfers > 0) ||
          cov.scored === false)
      ) {
        warnings.add('RAW_ADDRESS_HISTORY_COVERAGE_GAPS');
        partialEvidence = true;
        outcome = escalateOutcome(outcome, 'REVIEW');
      }
      sanitizedEvidence.addressTransactionsChecked = true;
    }
  }

  // 5. Transaction verdict: chain-verified participants + non-deprecated PublicAML v2 address risk.
  // The deprecated /v1/tx-enrich endpoint is never called. Transaction identity and
  // transfer completeness come from the internal chain verifier; PublicAML v2 scores
  // every verified participant. Any missing participant or incomplete chain evidence fails closed.
  if (input.txHash && input.focusAddress) {
    const evidence = input.verifiedTransactionEvidence;
    const expectedMethod = txChain === 'bitcoin'
      ? 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT'
      : 'CHAIN_RECEIPT_AND_TRANSFER_EVENT';
    const evidenceParticipants = Array.isArray(evidence?.participantAddresses)
      ? Array.from(new Set(evidence.participantAddresses.map((address) =>
          typeof address === 'string' ? address.trim() : ''
        ).filter(Boolean)))
      : [];
    const allParticipantsWereScreened = evidenceParticipants.length >= 2 &&
      evidenceParticipants.length <= 100 &&
      evidenceParticipants.every((address) => normalizedAddresses.some((candidate) =>
        addressEquals(txChain, address, candidate)
      ));
    const focusIsParticipant = evidenceParticipants.some((address) =>
      addressEquals(txChain, address, input.focusAddress!.trim())
    );
    const counterpartiesAreParticipants = (input.counterpartyAddresses ?? []).every((address) =>
      evidenceParticipants.some((participant) => addressEquals(txChain, participant, address.trim()))
    );
    const tokenMatches = input.tokenContract
      ? typeof evidence?.tokenContract === 'string' &&
        addressEquals(txChain, evidence.tokenContract, input.tokenContract)
      : evidence?.tokenContract == null;
    const evidenceValid = Boolean(
      normalizedHash && evidence &&
      normalizeTxHash(evidence.txHash) === normalizedHash &&
      Number.isSafeInteger(input.blockNumber) && (input.blockNumber ?? 0) > 0 &&
      evidence.blockNumber === input.blockNumber &&
      typeof input.blockHash === 'string' && input.blockHash.trim().length > 0 &&
      evidence.blockHash.trim().toLowerCase() === input.blockHash.trim().toLowerCase() &&
      evidence.verificationMethod === expectedMethod &&
      evidence.participantCoverageComplete === true &&
      addressEquals(txChain, evidence.focusAddress, input.focusAddress.trim()) &&
      focusIsParticipant && allParticipantsWereScreened && counterpartiesAreParticipants && tokenMatches
    );
    if (!Number.isSafeInteger(input.blockNumber) || (input.blockNumber ?? 0) <= 0) {
      reasonCodes.add('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else if (typeof input.blockHash !== 'string' || input.blockHash.trim().length === 0) {
      reasonCodes.add('KYT_TRANSACTION_BLOCK_HASH_REQUIRED');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else if (!evidenceValid) {
      reasonCodes.add('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else if (!evidence) {
      reasonCodes.add('KYT_CHAIN_VERIFIED_TRANSACTION_EVIDENCE_INVALID');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else if (highestRiskScore === null || partialEvidence || warnings.size > 0) {
      reasonCodes.add('KYT_TRANSACTION_PARTICIPANT_RISK_INCOMPLETE');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else {
      txScreeningRef = screeningId;
      txRiskScore = highestRiskScore;
      txRiskLevel = outcome === 'APPROVED' ? 'low'
        : outcome === 'BLOCKED' ? 'critical'
        : outcome === 'REVIEW' ? 'elevated' : 'unknown';
      txDecision = outcome === 'APPROVED' ? 'allow'
        : outcome === 'BLOCKED' ? 'block'
        : outcome === 'REVIEW' ? 'review' : 'unavailable';
      sanitizedEvidence.transactionCompositeChecked = true;
      sanitizedEvidence.transactionVerification = {
        method: evidence.verificationMethod,
        participantCount: evidenceParticipants.length,
        participantCoverageComplete: true,
        blockNumber: evidence.blockNumber,
        blockHash: evidence.blockHash,
        tokenContract: evidence.tokenContract ?? null,
        riskModel: 'PUBLICAML_V2_MAX_PARTICIPANT_ADDRESS_RISK',
      };
      sanitizedEvidence.txEnrichChecked = false;
      sanitizedEvidence.deprecatedTxEnrichSkipped = true;
    }
  } else if (input.requireFullTransactionScreening) {
    reasonCodes.add('KYT_TRANSACTION_VERDICT_MISSING');
    outcome = escalateOutcome(outcome, 'UNAVAILABLE');
  }

  return finalize({
    outcome,
    partialEvidence,
    deprecatedEndpointDetected,
    sunsetHeader,
    riskPathStatus,
    screeningId,
    transactionScreeningReference: txScreeningRef,
    transactionRiskScore: txRiskScore,
    transactionRiskLevel: txRiskLevel,
    transactionDecision: txDecision,
    riskScore: highestRiskScore,
    participantAddresses: Array.from(participantAddresses),
    swapBeneficiaries: Array.from(swapBeneficiaries),
    retryAfterSeconds,
    sanitizedEvidence,
  });
}
