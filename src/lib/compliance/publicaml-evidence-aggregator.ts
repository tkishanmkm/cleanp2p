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
 *   4. Production transaction-level composition — server-verified canonical chain receipt/output/event
 *      plus scored `/v2/enrich` records for every verified participant. Provider graph edges never approve alone.
 *   5. Legacy `/v1/tx-enrich` — deprecated; retained only for isolated non-production fixtures.
 *   6. Deprecated `/v1/address-transactions` history is review-only and is not used by the production credit path.
 *
 * All responses fail closed into CanonicalKytOutcome:
 *   APPROVED | REVIEW | BLOCKED | UNAVAILABLE
 */

import { createHash } from 'node:crypto';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';

export const PUBLICAML_CONTRACT_VERSION = 'openapi-3.1.0-live-2026-12-18' as const;
export const PUBLICAML_AGGREGATOR_POLICY_VERSION = 'publicaml-kyt-2026-12-18' as const;
export const PUBLICAML_HOST = 'intelapi.publicaml.org' as const;

export const PUBLICAML_ENDPOINTS = Object.freeze({
  v2Enrich: 'https://intelapi.publicaml.org/v2/enrich',
  v2RiskPath: 'https://intelapi.publicaml.org/v2/risk-path',
  v2RiskPathTxs: 'https://intelapi.publicaml.org/v2/risk-path/txs',
  v1Transactions: 'https://intelapi.publicaml.org/v1/transactions',
  v1AddressTransactions: 'https://intelapi.publicaml.org/v1/address-transactions',
  v1SwapThrough: 'https://intelapi.publicaml.org/v1/swap-through',
  v1TxEnrich: 'https://intelapi.publicaml.org/v1/tx-enrich',
} as const);

export type PublicAmlNetworkCode = 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON';
export type PublicAmlAsset = 'BTC' | 'LTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT';
export type PublicAmlAddressChain = 'BTC' | 'ETH' | 'BSC' | 'TRON';
export type PublicAmlTxChain = 'bitcoin' | 'ethereum' | 'bsc' | 'tron';
export type CanonicalKytOutcome = 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';
export type LegacyKytDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';

export type VerifiedTransactionMethod =
  | 'EVM_CANONICAL_RECEIPT_AND_TRANSFER'
  | 'TRON_SOLIDITY_RECEIPT_AND_TRANSFER'
  | 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT';

export interface VerifiedOnchainTransactionEvidence {
  /** Set only after the server worker independently verified the exact transaction/output or event against the chain. */
  verificationMethod: VerifiedTransactionMethod;
  txHash: string;
  blockNumber: number;
  blockHash: string;
  focusAddress: string;
  /** Every known input/source and transfer destination participant in the credit-bearing transaction. */
  participantAddresses: string[];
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
  /** Internal server-only evidence returned by the chain verification worker; required for production transaction-level screening. */
  verifiedTransactionEvidence?: VerifiedOnchainTransactionEvidence;
  userId?: string;
  requireFullTransactionScreening?: boolean;
  includeRiskPathTrace?: boolean;
  riskPathSources?: Array<{ src: string; direction: 'in' | 'out' }>;
  includeRawEdgeContext?: boolean;
  includeSwapThroughCheck?: boolean;
  /**
   * When true (default fail-closed commercial gate), a `/v1/tx-enrich` response bearing HTTP
   * `Deprecation: true` is upgraded from clean to `REVIEW` so deprecated tx endpoints
   * cannot silently pass commercial finality gates without explicit non-production opt-out.
   */
  strictNonDeprecatedTxApproval?: boolean;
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

function getKnownKytBlockReasons(entity: Record<string, unknown>, asset: PublicAmlAsset): string[] {
  const reasons = new Set<string>();
  const risk = isRecord(entity.risk) ? entity.risk : null;
  const axes = isRecord(entity.axes) ? entity.axes : {};
  const legalStatusCandidate = isRecord(axes.legal_status) ? axes.legal_status : null;
  const assetControlCandidate = isRecord(axes.asset_control) ? axes.asset_control : null;
  const legalStatus = legalStatusCandidate?.basis === 'community_claim' ? null : legalStatusCandidate;
  const assetControl = assetControlCandidate?.basis === 'community_claim' ? null : assetControlCandidate;

  const legalCategory = typeof legalStatus?.category === 'string' ? legalStatus.category.toLowerCase() : '';
  const riskLevel = typeof risk?.level === 'string' ? risk.level.trim().toLowerCase() : '';
  const riskScore = typeof risk?.score === 'number' && Number.isFinite(risk.score) && risk.score >= 0 && risk.score <= 100 ? risk.score : null;
  const frozenDirect = isRecord(risk?.breakdown) && isRecord(risk.breakdown.frozen_direct) ? risk.breakdown.frozen_direct : null;
  const issuers = [
    ...(Array.isArray(assetControl?.issuers) ? assetControl.issuers : []),
    ...(Array.isArray(frozenDirect?.issuers) ? frozenDirect.issuers : []),
  ].filter((value): value is string => typeof value === 'string').map((value) => value.toLowerCase());
  const frozenAssetTokens = [
    ...(Array.isArray(assetControl?.assets) ? assetControl.assets : []),
    ...(Array.isArray(frozenDirect?.tokens) ? frozenDirect.tokens : []),
  ].flatMap((value) => {
    if (typeof value === 'string') return [value.toUpperCase()];
    if (isRecord(value) && typeof value.token === 'string') return [value.token.toUpperCase()];
    return [];
  });
  const issuerFrozenForAsset = asset === 'USDT' && (issuers.includes('tether') || frozenAssetTokens.includes('USDT'));
  const propagatedCategories = isRecord(risk?.breakdown) && Array.isArray(risk.breakdown.propagated_sources)
    ? risk.breakdown.propagated_sources
        .map((source) => isRecord(source) && typeof source.category === 'string' ? source.category.toLowerCase() : null)
        .filter((value): value is string => Boolean(value))
    : [];
  if (SANCTIONS_CATEGORIES.has(legalCategory)) reasons.add('SANCTIONS_MATCH');
  if (issuerFrozenForAsset) reasons.add('TOKEN_ISSUER_FREEZE_MATCH');
  if (riskLevel === 'severe' || riskLevel === 'critical' || (riskScore !== null && riskScore >= 90) || propagatedCategories.some((category) => SANCTIONS_CATEGORIES.has(category))) {
    if (!SANCTIONS_CATEGORIES.has(legalCategory) && !issuerFrozenForAsset) reasons.add('SEVERE_ILLICIT_EXPOSURE');
  }
  return [...reasons];
}

function hasUnconfirmedCommunityComplianceClaim(entity: Record<string, unknown>): boolean {
  const axes = isRecord(entity.axes) ? entity.axes : {};
  return ['legal_status', 'asset_control'].some((key) =>
    isRecord(axes[key]) && axes[key].basis === 'community_claim',
  );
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

  const verifiedParticipantAddresses = input.verifiedTransactionEvidence?.participantAddresses ?? [];
  const normalizedAddresses = Array.from(
    new Set(
      [
        ...input.addresses,
        ...verifiedParticipantAddresses,
        ...(input.verifiedTransactionEvidence?.focusAddress ? [input.verifiedTransactionEvidence.focusAddress] : []),
      ]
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
    ...(input.verifiedTransactionEvidence ? {
      transactionEvidenceMode: 'CHAIN_VERIFIED_PARTICIPANT_V2_ENRICH',
      transactionVerificationMethod: input.verifiedTransactionEvidence.verificationMethod,
      transactionParticipantsComplete: true,
      transactionFocusAddress: input.verifiedTransactionEvidence.focusAddress,
      transactionParticipantCount: input.verifiedTransactionEvidence.participantAddresses.length,
    } : {}),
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

    if (!entity || !isRecord(entity)) {
      reasonCodes.add('KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }

    // Preserve confirmed sanctions/freeze facts before incomplete-data exits.
    const knownBlockReasons = getKnownKytBlockReasons(entity, input.asset);
    for (const reason of knownBlockReasons) reasonCodes.add(reason);
    if (knownBlockReasons.length > 0) outcome = escalateOutcome(outcome, 'BLOCKED');
    if (hasUnconfirmedCommunityComplianceClaim(entity)) {
      reasonCodes.add('KYT_UNCONFIRMED_COMMUNITY_CLAIM_REQUIRES_REVIEW');
      warnings.add('KYT_UNCONFIRMED_COMMUNITY_CLAIM_REQUIRES_REVIEW');
      outcome = escalateOutcome(outcome, 'REVIEW');
    }

    if (!isRecord(entity.risk)) {
      reasonCodes.add('KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }

    // label_store_partial affects display-only reads; requested risk/axes remain valid.
    // Score-affecting label/graph degradation is unavailable, never a clean result.
    if (entity.degraded !== undefined && entity.degraded !== null) {
      const degradationReason = isRecord(entity.degraded) && typeof entity.degraded.reason === 'string'
        ? entity.degraded.reason.trim().toLowerCase()
        : '';
      if (degradationReason === 'label_store_partial') {
        warnings.add('KYT_PROVIDER_DISPLAY_DATA_DEGRADED');
      } else {
        reasonCodes.add('KYT_ENTITY_EVIDENCE_DEGRADED');
        warnings.add('KYT_ENTITY_EVIDENCE_DEGRADED');
        partialEvidence = true;
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
        continue;
      }
    }

    // Graph-chain addresses not represented in the indexed graph can carry a
    // low direct-only incident score. That is not a clean graph assessment.
    if (entity.in_graph === false) {
      reasonCodes.add('KYT_ADDRESS_NOT_IN_PROVIDER_GRAPH');
      warnings.add('KYT_ADDRESS_NOT_IN_PROVIDER_GRAPH');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      continue;
    }

    // /v2/enrich promises all seven axes when axes are requested. We rely on
    // legal_status and asset_control for sanctions and issuer-freeze decisions;
    // missing axes are incomplete evidence, not null/clean attribution.
    if (
      !isRecord(entity.axes) ||
      !Object.prototype.hasOwnProperty.call(entity.axes, 'legal_status') ||
      !Object.prototype.hasOwnProperty.call(entity.axes, 'asset_control')
    ) {
      reasonCodes.add('KYT_ADDRESS_ATTRIBUTION_AXES_INCOMPLETE');
      warnings.add('KYT_ADDRESS_ATTRIBUTION_AXES_INCOMPLETE');
      partialEvidence = true;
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
    const legalStatusCandidate = isRecord(axes.legal_status) ? axes.legal_status : null;
    const assetControlCandidate = isRecord(axes.asset_control) ? axes.asset_control : null;
    const legalStatus = legalStatusCandidate?.basis === 'community_claim' ? null : legalStatusCandidate;
    const assetControl = assetControlCandidate?.basis === 'community_claim' ? null : assetControlCandidate;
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

    // The current PublicAML schema allows numeric scores with a partial scope:
    // direct_only (no graph assessment) or graph_partial. On graph chains a
    // direct_only result can be an incident bonus for an address outside the
    // graph. Never let either scope approve a deposit, withdrawal, or sweep.
    if (
      Object.prototype.hasOwnProperty.call(risk, 'scope') ||
      Object.prototype.hasOwnProperty.call(risk, 'indirect_assessed')
    ) {
      reasonCodes.add('KYT_RISK_GRAPH_ASSESSMENT_INCOMPLETE');
      warnings.add('KYT_RISK_GRAPH_ASSESSMENT_INCOMPLETE');
      partialEvidence = true;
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

  // 5. Transaction-specific evidence. Production uses server-verified chain evidence
  // and current /v2/enrich participant screening. Legacy v1 transaction enrichment is
  // retained for isolated test fixtures only and cannot be used in production.
  if (input.txHash && input.focusAddress && input.verifiedTransactionEvidence) {
    const evidence = input.verifiedTransactionEvidence;
    const expectedMethod: VerifiedTransactionMethod | null =
      input.networkCode === 'BTC'
        ? 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT'
        : input.networkCode === 'TRC20' || input.networkCode === 'TRON'
          ? 'TRON_SOLIDITY_RECEIPT_AND_TRANSFER'
          : ['ETH', 'ERC20', 'BEP20', 'BSC'].includes(input.networkCode)
            ? 'EVM_CANONICAL_RECEIPT_AND_TRANSFER'
            : null;
    const evidenceHash = normalizeTxHash(evidence.txHash);
    const evidenceBlockHash = typeof evidence.blockHash === 'string' ? evidence.blockHash.trim() : '';
    const evidenceBlockHashValid =
      expectedMethod === 'EVM_CANONICAL_RECEIPT_AND_TRANSFER'
        ? /^0x[a-f0-9]{64}$/i.test(evidenceBlockHash)
        : /^[a-f0-9]{64}$/i.test(evidenceBlockHash);
    const addressEqualsEvidence = (a: string, b: string): boolean =>
      ['ETH', 'ERC20', 'BEP20', 'BSC'].includes(input.networkCode)
        ? a.trim().toLowerCase() === b.trim().toLowerCase()
        : a.trim() === b.trim();
    const evidenceParticipants = Array.isArray(evidence.participantAddresses)
      ? Array.from(new Set(evidence.participantAddresses
          .filter((a): a is string => typeof a === 'string')
          .map((a) => a.trim())
          .filter((a) => a.length > 0 && a.length <= 256)))
      : [];
    const requiredParticipants = [
      ...input.addresses,
      ...(input.counterpartyAddresses ?? []),
      input.focusAddress,
    ].filter((a): a is string => typeof a === 'string' && a.trim().length > 0);
    const missingRequiredParticipant = requiredParticipants.some((required) =>
      !evidenceParticipants.some((actual) => addressEqualsEvidence(actual, required)),
    );
    const tokenContractMatches =
      (evidence.tokenContract ?? null) === (input.tokenContract ?? null);
    const evidenceMatches =
      expectedMethod !== null &&
      evidence.verificationMethod === expectedMethod &&
      evidenceHash !== null &&
      evidenceHash === normalizedHash &&
      Number.isSafeInteger(evidence.blockNumber) &&
      evidence.blockNumber > 0 &&
      evidence.blockNumber === input.blockNumber &&
      evidenceBlockHashValid &&
      input.blockHash !== undefined &&
      evidenceBlockHash.toLowerCase() === input.blockHash.trim().toLowerCase() &&
      addressEqualsEvidence(evidence.focusAddress, input.focusAddress.trim()) &&
      evidenceParticipants.length >= 2 &&
      evidenceParticipants.length <= 100 &&
      !missingRequiredParticipant &&
      tokenContractMatches;

    if (!evidenceMatches) {
      reasonCodes.add('KYT_TRANSACTION_CHAIN_EVIDENCE_MISMATCH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else {
      const canonicalEvidence = {
        verificationMethod: evidence.verificationMethod,
        txHash: evidenceHash,
        blockNumber: evidence.blockNumber,
        blockHash: evidenceBlockHash.toLowerCase(),
        focusAddress: evidence.focusAddress.trim(),
        tokenContract: evidence.tokenContract ?? null,
        participantAddresses: [...evidenceParticipants].sort((a, b) => a.localeCompare(b)),
      };
      const evidenceDigest = createHash('sha256')
        .update(JSON.stringify(canonicalEvidence))
        .digest('hex');
      rawPayloadsForHash.push(JSON.stringify({ chainVerifiedTransactionEvidence: canonicalEvidence }));
      txScreeningRef = screeningId || evidenceDigest;
      txRiskScore = highestRiskScore;
      txRiskLevel = highestRiskScore === null
        ? null
        : highestRiskScore >= 90
          ? 'critical'
          : highestRiskScore >= 70
            ? 'high'
            : highestRiskScore >= 50
              ? 'medium'
              : 'low';
      txDecision = outcome === 'APPROVED'
        ? 'allow'
        : outcome === 'BLOCKED'
          ? 'block'
          : outcome === 'REVIEW'
            ? 'review'
            : null;
      if (outcome !== 'UNAVAILABLE') {
        reasonCodes.add('KYT_TRANSACTION_CHAIN_EVIDENCE_VERIFIED');
        reasonCodes.add('KYT_TRANSACTION_PARTICIPANTS_SCORED');
      }
      sanitizedEvidence.transactionEvidenceMode = 'CHAIN_VERIFIED_PARTICIPANT_V2_ENRICH';
      sanitizedEvidence.transactionEvidenceDigest = evidenceDigest;
      sanitizedEvidence.transactionEvidenceParticipantsComplete = evidenceMatches;
      sanitizedEvidence.transactionVerificationMethod = evidence.verificationMethod;
      sanitizedEvidence.transactionFocusAddress = evidence.focusAddress.trim();
      sanitizedEvidence.transactionBlockHash = evidenceBlockHash.toLowerCase();
    }
  } else if (input.txHash && input.focusAddress) {
    if (env.NODE_ENV === 'production') {
      reasonCodes.add('KYT_TRANSACTION_CHAIN_EVIDENCE_REQUIRED');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      return finalize({
        outcome,
        partialEvidence,
        deprecatedEndpointDetected,
        sunsetHeader,
        riskPathStatus,
        screeningId,
        riskScore: highestRiskScore,
        participantAddresses: Array.from(participantAddresses),
        swapBeneficiaries: Array.from(swapBeneficiaries),
        retryAfterSeconds,
        sanitizedEvidence,
      });
    }
    if (!normalizedHash || !input.focusAddress.trim() || input.focusAddress.length > 256) {
      reasonCodes.add('KYT_TRANSACTION_INVALID_REQUEST');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      return finalize({
        outcome,
        partialEvidence,
        deprecatedEndpointDetected,
        sunsetHeader,
        riskPathStatus,
        screeningId,
        riskScore: highestRiskScore,
        participantAddresses: Array.from(participantAddresses),
        swapBeneficiaries: Array.from(swapBeneficiaries),
        retryAfterSeconds,
        sanitizedEvidence,
      });
    }
    if (!Number.isSafeInteger(input.blockNumber) || (input.blockNumber ?? 0) <= 0) {
      reasonCodes.add('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      return finalize({
        outcome,
        partialEvidence,
        deprecatedEndpointDetected,
        sunsetHeader,
        riskPathStatus,
        screeningId,
        riskScore: highestRiskScore,
        participantAddresses: Array.from(participantAddresses),
        swapBeneficiaries: Array.from(swapBeneficiaries),
        retryAfterSeconds,
        sanitizedEvidence,
      });
    }

    // This branch is reachable only in isolated non-production fixtures.
    // Production requires VerifiedOnchainTransactionEvidence above and never calls a v1 tx API.
    const txCall: HttpCallOutcome = await postPublicAmlJson({
      url: PUBLICAML_ENDPOINTS.v1TxEnrich,
      payload: {
        tx_hash: input.txHash.trim(),
        chain: txChain,
        block_number: input.blockNumber,
        focus_address: input.focusAddress.trim(),
        include: ['economics', 'risk', 'participants', 'transfers'],
      },
      apiKey,
      fetchImpl,
      timeoutMs,
      maxRetries,
      maxRetryDelayMs,
      bypassCircuitBreaker,
      sleepImpl,
    });

    if (!txCall.ok) {
      reasonCodes.add(txCall.errorCode || 'KYT_TRANSACTION_ENRICH_FAILED');
      retryAfterSeconds = txCall.retryAfterSeconds ?? retryAfterSeconds;
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      return finalize({
        outcome,
        partialEvidence,
        deprecatedEndpointDetected: txCall.deprecatedHeader,
        sunsetHeader: txCall.sunsetHeader,
        riskPathStatus,
        screeningId,
        riskScore: highestRiskScore,
        participantAddresses: Array.from(participantAddresses),
        swapBeneficiaries: Array.from(swapBeneficiaries),
        retryAfterSeconds,
        sanitizedEvidence,
      });
    }

    rawPayloadsForHash.push(txCall.rawText);
    if (txCall.deprecatedHeader) {
      deprecatedEndpointDetected = true;
      sunsetHeader = txCall.sunsetHeader;
      warnings.add('PUBLICAML_TRANSACTION_EVIDENCE_DEPRECATED_HEADER');
      // The explicit opt-out exists only for isolated test/development fixtures.
      // It must never weaken the production release posture if a future caller
      // accidentally passes false after the provider integration is enabled.
      const requireNonDeprecatedTxApproval =
        env.NODE_ENV === 'production' || input.strictNonDeprecatedTxApproval !== false;
      if (requireNonDeprecatedTxApproval) {
        reasonCodes.add('KYT_TRANSACTION_EVIDENCE_DEPRECATED_STRICT_GATE');
        outcome = escalateOutcome(outcome, 'REVIEW');
      }
    }

    const txBody = isRecord(txCall.body) ? txCall.body : null;
    if (!txBody || txBody.found !== true) {
      reasonCodes.add('KYT_TRANSACTION_NOT_FOUND');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      return finalize({
        outcome,
        partialEvidence,
        deprecatedEndpointDetected,
        sunsetHeader,
        riskPathStatus,
        screeningId,
        riskScore: highestRiskScore,
        participantAddresses: Array.from(participantAddresses),
        swapBeneficiaries: Array.from(swapBeneficiaries),
        sanitizedEvidence,
      });
    }

    if (normalizeTxHash(txBody.tx_hash) !== normalizedHash) {
      reasonCodes.add('KYT_TRANSACTION_HASH_MISMATCH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }
    if (typeof txBody.chain !== 'string' || txBody.chain.toLowerCase() !== txChain) {
      reasonCodes.add('KYT_TRANSACTION_CHAIN_MISMATCH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }
    if (txBody.block_number !== undefined && Number(txBody.block_number) !== input.blockNumber) {
      reasonCodes.add('KYT_TRANSACTION_BLOCK_MISMATCH');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }

    if (
      (Array.isArray(txBody.warnings) && txBody.warnings.length > 0) ||
      txBody.txs_truncated === true ||
      txBody.partial === true ||
      txBody.degraded === true ||
      String(txBody.status ?? '').toLowerCase() === 'degraded'
    ) {
      warnings.add('KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT');
      reasonCodes.add('KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT');
      partialEvidence = true;
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    }

    const risk = isRecord(txBody.risk) ? txBody.risk : null;
    const focus = risk && isRecord(risk.focus) ? risk.focus : null;
    const focusListName = input.direction === 'deposit' ? 'risky_inbound' : 'risky_outbound';
    const focusRiskList = focus && Array.isArray(focus[focusListName]) ? focus[focusListName] : null;
    const transfers = Array.isArray(txBody.transfers) ? txBody.transfers : null;

    if (
      !risk ||
      !focus ||
      !addressEquals(txChain, focus.address, input.focusAddress.trim()) ||
      !focusRiskList ||
      !transfers ||
      transfers.length === 0
    ) {
      reasonCodes.add('KYT_TRANSACTION_INCOMPLETE_EVIDENCE');
      outcome = escalateOutcome(outcome, 'UNAVAILABLE');
    } else {
      const focusTransfers = transfers.filter((item) => {
        if (!isRecord(item) || Number(item.block_number) !== input.blockNumber) return false;
        const sideMatch =
          input.direction === 'deposit'
            ? addressEquals(txChain, item.to_address, input.focusAddress!.trim())
            : addressEquals(txChain, item.from_address, input.focusAddress!.trim());
        if (!sideMatch) return false;
        if (input.tokenContract) {
          const itemContract =
            typeof item.token_contract === 'string'
              ? item.token_contract
              : typeof item.asset_contract === 'string'
                ? item.asset_contract
                : null;
          if (!itemContract) return false;
          const matchesContract =
            txChain === 'ethereum' || txChain === 'bsc'
              ? itemContract.trim().toLowerCase() === input.tokenContract.trim().toLowerCase()
              : itemContract.trim() === input.tokenContract.trim();
          if (!matchesContract) return false;
        }
        return true;
      });

      if (focusTransfers.length === 0) {
        reasonCodes.add('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      } else if (
        input.direction === 'deposit' &&
        (input.counterpartyAddresses?.length ?? 0) > 0
      ) {
        const expectedSources = input.counterpartyAddresses!.map((c) => c.trim()).filter(Boolean);
        const hasKnownSender = focusTransfers.some(
          (item) =>
            isRecord(item) &&
            expectedSources.some((src) => addressEquals(txChain, item.from_address, src)),
        );
        const hasUnscreenedSender = focusTransfers.some(
          (item) =>
            isRecord(item) &&
            typeof item.from_address === 'string' &&
            !expectedSources.some((src) => addressEquals(txChain, item.from_address, src)),
        );
        if (!hasKnownSender) {
          reasonCodes.add('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');
          outcome = escalateOutcome(outcome, 'UNAVAILABLE');
        } else if (hasUnscreenedSender) {
          reasonCodes.add('KYT_TRANSACTION_PARTIAL_UTXO_SET');
          outcome = escalateOutcome(outcome, 'UNAVAILABLE');
        }
      }

      if (typeof txBody.request_id === 'string' && txBody.request_id.trim()) {
        txScreeningRef = txBody.request_id.trim().slice(0, 128);
      }

      const rawTxDecision =
        typeof risk.decision === 'string' ? risk.decision.trim().toLowerCase() : '';
      const rawTxLevel =
        typeof risk.risk_level === 'string' ? risk.risk_level.trim().toLowerCase() : '';
      const parsedTxScore = validScore(risk.tx_risk_score);

      txDecision = rawTxDecision || null;
      txRiskLevel = rawTxLevel || null;

      if (parsedTxScore === undefined) {
        reasonCodes.add('KYT_TRANSACTION_MALFORMED_RISK_SCORE');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      } else if (parsedTxScore === null) {
        reasonCodes.add('KYT_TRANSACTION_UNSCORABLE');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      } else {
        txRiskScore = parsedTxScore;
        highestRiskScore =
          highestRiskScore === null ? parsedTxScore : Math.max(highestRiskScore, parsedTxScore);
      }

      if (rawTxDecision === 'block' || rawTxDecision === 'deny' || rawTxDecision === 'reject') {
        reasonCodes.add('PUBLICAML_TRANSACTION_BLOCK');
        outcome = escalateOutcome(outcome, 'BLOCKED');
      } else if (rawTxDecision === 'review' || rawTxDecision === 'manual_review') {
        reasonCodes.add('PUBLICAML_TRANSACTION_REVIEW');
        outcome = escalateOutcome(outcome, 'REVIEW');
      } else if (rawTxDecision !== 'allow') {
        reasonCodes.add('KYT_TRANSACTION_UNKNOWN_PROVIDER_DECISION');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      }

      if (rawTxLevel === 'critical' || (txRiskScore !== null && txRiskScore >= 90)) {
        reasonCodes.add('CRITICAL_TRANSACTION_EXPOSURE');
        outcome = escalateOutcome(outcome, 'BLOCKED');
      } else if (
        rawTxLevel === 'high' ||
        rawTxLevel === 'medium' ||
        (txRiskScore !== null && txRiskScore >= 25)
      ) {
        reasonCodes.add('ELEVATED_TRANSACTION_EXPOSURE');
        outcome = escalateOutcome(outcome, 'REVIEW');
      } else if (rawTxLevel !== 'low' && rawTxLevel !== 'none') {
        reasonCodes.add('KYT_TRANSACTION_UNKNOWN_RISK_LEVEL');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      }

      for (const cp of focusRiskList) {
        if (!isRecord(cp)) {
          reasonCodes.add('KYT_TRANSACTION_MALFORMED_COUNTERPARTY');
          outcome = escalateOutcome(outcome, 'UNAVAILABLE');
          continue;
        }
        if (cp.sanctioned === true) {
          reasonCodes.add('TRANSACTION_COUNTERPARTY_SANCTIONS_MATCH');
          outcome = escalateOutcome(outcome, 'BLOCKED');
        }
        const cpScore = validScore(cp.risk_score);
        if (cpScore === undefined || cpScore === null) {
          reasonCodes.add('KYT_TRANSACTION_UNSCORABLE_COUNTERPARTY');
          outcome = escalateOutcome(outcome, 'UNAVAILABLE');
          continue;
        }
        const cpLevel = typeof cp.risk_level === 'string' ? cp.risk_level.toLowerCase() : '';
        if (cpLevel === 'critical' || cpScore >= 90) {
          reasonCodes.add('CRITICAL_TRANSACTION_COUNTERPARTY');
          outcome = escalateOutcome(outcome, 'BLOCKED');
        } else if (cpLevel === 'high' || cpLevel === 'medium' || cpScore >= 25) {
          reasonCodes.add('ELEVATED_TRANSACTION_COUNTERPARTY');
          outcome = escalateOutcome(outcome, 'REVIEW');
        } else if (cpLevel && !['low', 'none'].includes(cpLevel)) {
          reasonCodes.add('KYT_TRANSACTION_UNKNOWN_COUNTERPARTY_RISK');
          outcome = escalateOutcome(outcome, 'UNAVAILABLE');
        }
      }

      if (!Array.isArray(txBody.participants) || txBody.participants.length === 0) {
        reasonCodes.add('KYT_TRANSACTION_PARTICIPANTS_MISSING');
        outcome = escalateOutcome(outcome, 'UNAVAILABLE');
      } else {
        for (const p of txBody.participants) {
          if (!isRecord(p) || typeof p.address !== 'string') {
            reasonCodes.add('KYT_TRANSACTION_MALFORMED_PARTICIPANT');
            outcome = escalateOutcome(outcome, 'UNAVAILABLE');
            continue;
          }
          participantAddresses.add(p.address.trim());
          if (addressEquals(txChain, p.address, input.focusAddress.trim())) continue;
          if (p.sanctioned === true) {
            reasonCodes.add('TRANSACTION_PARTICIPANT_SANCTIONS_MATCH');
            outcome = escalateOutcome(outcome, 'BLOCKED');
          }
          const pScore = validScore(p.aml_score);
          if (pScore === undefined || pScore === null) {
            reasonCodes.add('KYT_TRANSACTION_UNSCORABLE_PARTICIPANT');
            outcome = escalateOutcome(outcome, 'UNAVAILABLE');
            continue;
          }
          const pLevel = typeof p.risk_level === 'string' ? p.risk_level.toLowerCase() : '';
          if (pLevel === 'critical' || pScore >= 90) {
            reasonCodes.add('CRITICAL_TRANSACTION_PARTICIPANT');
            outcome = escalateOutcome(outcome, 'BLOCKED');
          } else if (pLevel === 'high' || pLevel === 'medium' || pScore >= 25) {
            reasonCodes.add('ELEVATED_TRANSACTION_PARTICIPANT');
            outcome = escalateOutcome(outcome, 'REVIEW');
          } else if (pLevel && !['low', 'none'].includes(pLevel)) {
            reasonCodes.add('KYT_TRANSACTION_UNKNOWN_PARTICIPANT_RISK');
            outcome = escalateOutcome(outcome, 'UNAVAILABLE');
          }
        }
      }
      sanitizedEvidence.txEnrichChecked = true;
    }
  } else if (input.requireFullTransactionScreening) {
    // Raw endpoints alone cannot approve a deposit or tx-level gate.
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
