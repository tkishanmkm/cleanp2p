import { createHash } from 'node:crypto';
import { getDiditKytServerConfig } from '@/lib/didit-config';
import { parseStrictDecimalAmount } from '@/lib/financial-amount-validation';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';
import {
  PUBLICAML_CONTRACT_VERSION,
  PUBLICAML_ENDPOINTS,
  resetPublicAmlAggregatorRuntimeForTests,
  screenTransactionWithEvidenceAggregator,
  type VerifiedOnchainTransactionEvidence,
} from '@/lib/compliance/publicaml-evidence-aggregator';

export type KytDirection = 'deposit' | 'withdrawal';
export type KytRiskDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
export type CanonicalKytOutcome = 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';

export const KYT_POLICY_VERSION = 'publicaml-kyt-2026-12-18' as const;

export function toCanonicalKytOutcome(decision: KytRiskDecision): CanonicalKytOutcome {
  switch (decision) {
    case 'APPROVED':
      return 'APPROVED';
    case 'MANUAL_REVIEW':
      return 'REVIEW';
    case 'REJECTED':
      return 'BLOCKED';
    case 'SCREENING_UNAVAILABLE':
    default:
      return 'UNAVAILABLE';
  }
}

export interface KytScreeningRequest {
  direction: KytDirection;
  asset: 'BTC' | 'LTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT';
  networkCode: 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON';
  address: string;
  /** All independently verified input/source addresses for multi-input UTXO transactions. */
  addresses?: string[];
  txHash?: string;
  amountUsd: number;
  /** Exact native-asset amount required by transaction-level KYT providers. */
  amountNative?: string;
  userId: string;
  /** Set only when the exact on-chain transaction must also be screened. */
  transactionFocusAddress?: string;
  /** Verified chain block containing txHash; sent to providers that require it. */
  blockNumber?: number;
  /** Verified chain block hash containing txHash for reorg binding. */
  blockHash?: string;
  /** Canonical token contract address verified on-chain (null for native assets). */
  tokenContract?: string | null;
  /** Server-only chain-verified transaction envelope. Required for production tx-level KYT. */
  verifiedTransactionEvidence?: VerifiedOnchainTransactionEvidence;
  includeRiskPathTrace?: boolean;
  riskPathSources?: Array<{ src: string; direction: 'in' | 'out' }>;
  includeSwapThroughCheck?: boolean;
  strictNonDeprecatedTxApproval?: boolean;
  evidenceTtlMs?: number;
}

export interface KytProviderRawResponse {
  riskLevel?: unknown;
  riskScore?: unknown;
  sanctioned?: unknown;
  issuerFrozen?: unknown;
  riskScored?: unknown;
  categories?: unknown;
  screeningId?: unknown;
}

export interface KytScreeningEvaluation {
  decision: KytRiskDecision;
  outcome?: CanonicalKytOutcome;
  policyVersion?: string;
  providerContractVersion?: string;
  retryAfterSeconds?: number | null;
  reasonCodes: string[];
  warnings?: string[];
  partialEvidence?: boolean;
  deprecatedEndpointDetected?: boolean;
  riskPathStatus?: string | null;
  participantAddresses?: string[];
  rawResponseSha256?: string | null;
  sanitizedEvidence?: Record<string, unknown>;
  blockHash?: string | null;
  tokenContract?: string | null;
  expiresAtIso?: string;
  screeningId: string | null;
  riskScore: number | null;
  providerName: string;
  evaluatedAtIso: string;
  transactionScreeningReference?: string | null;
  transactionRiskScore?: number | null;
  transactionRiskLevel?: string | null;
  transactionDecision?: string | null;
  transactionBlockNumber?: number | null;
  transactionFocusAddress?: string | null;
}

export interface KytScreeningExecutionOptions {
  useCache?: boolean;
  ttlMs?: number;
}

interface PublicAmlEntity {
  wallet_address?: unknown;
  chain?: unknown;
  risk?: {
    score?: unknown;
    level?: unknown;
    scored?: unknown;
    breakdown?: {
      propagated_sources?: Array<{ category?: unknown }>;
      frozen_direct?: { issuers?: unknown; tokens?: unknown };
    };
  };
  axes?: {
    legal_status?: { category?: unknown } | null;
    asset_control?: { category?: unknown; issuers?: unknown; assets?: unknown } | null;
  };
  label?: unknown;
}

const SANCTIONS_CATEGORIES = new Set([
  'sanction',
  'sanctions',
  'sanctioned',
  'ofac',
  'terrorism',
  'terrorist_financing',
  'csam',
  'child_exploitation',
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
  'stolen_funds',
  'ransomware',
  'high_risk_exchange',
  'hacked_exchange',
  'seized_funds',
  'high_risk_exposure',
  'sanctions_exposure',
  'high_risk_jurisdiction',
  'gambling_unlicensed',
  'issuer-freeze-unattributed',
]);

const PUBLICAML_BASE_URL = PUBLICAML_ENDPOINTS.v2Enrich;

function parseRetryAfterSeconds(headers: Headers | undefined): number | null {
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

function unavailable(
  providerName: string,
  reason: string,
  retryAfterSeconds: number | null = null,
): KytScreeningEvaluation {
  return {
    decision: 'SCREENING_UNAVAILABLE',
    outcome: 'UNAVAILABLE',
    policyVersion: KYT_POLICY_VERSION,
    retryAfterSeconds,
    reasonCodes: [reason],
    screeningId: null,
    riskScore: null,
    providerName,
    evaluatedAtIso: new Date().toISOString(),
    transactionScreeningReference: null,
    transactionRiskScore: null,
    transactionRiskLevel: null,
    transactionDecision: null,
    transactionBlockNumber: null,
    transactionFocusAddress: null,
  };
}

function publicAmlChain(networkCode: KytScreeningRequest['networkCode']): string | null {
  switch (networkCode) {
    case 'BTC': return 'BTC';
    case 'ETH':
    case 'ERC20': return 'ETH';
    case 'BEP20':
    case 'BSC': return 'BSC';
    case 'TRC20':
    case 'TRON': return 'TRON';
    // PublicAML does not currently document Litecoin graph coverage.
    case 'LTC': return null;
    default: return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Converts PublicAML's documented /v2/enrich response into the provider-neutral
 * policy contract. An address absent from entities is NOT a clean result.
 */
export function normalizePublicAmlResponse(
  body: unknown,
  address: string,
  chain: string,
  asset: KytScreeningRequest['asset'],
): KytProviderRawResponse | null {
  if (!isRecord(body) || !Array.isArray(body.entities)) return null;

  const entities = body.entities.filter(isRecord) as PublicAmlEntity[];
  const entity = entities.find((item) =>
    typeof item.wallet_address === 'string' &&
    item.wallet_address.toLowerCase() === address.toLowerCase() &&
    typeof item.chain === 'string' &&
    item.chain.toUpperCase() === chain,
  );
  if (!entity || !isRecord(entity.risk)) return null;

  const risk = entity.risk;
  if (risk.scored === false || typeof risk.score !== 'number' || !Number.isFinite(risk.score)) {
    return { riskScored: false };
  }

  const axes = isRecord(entity.axes) ? entity.axes : {};
  const legalStatus = isRecord(axes.legal_status) ? axes.legal_status : null;
  const assetControl = isRecord(axes.asset_control) ? axes.asset_control : null;
  const legalCategory = typeof legalStatus?.category === 'string'
    ? legalStatus.category.toLowerCase()
    : '';
  const controlCategory = typeof assetControl?.category === 'string'
    ? assetControl.category.toLowerCase()
    : '';

  const frozenDirect = isRecord(risk.breakdown) && isRecord(risk.breakdown.frozen_direct)
    ? risk.breakdown.frozen_direct
    : null;
  const issuers = [
    ...(Array.isArray(assetControl?.issuers) ? assetControl.issuers : []),
    ...(Array.isArray(frozenDirect?.issuers) ? frozenDirect.issuers : []),
  ].filter((value): value is string => typeof value === 'string').map((value) => value.toLowerCase());
  const frozenAssets = [
    ...(Array.isArray(assetControl?.assets) ? assetControl.assets : []),
    ...(Array.isArray(frozenDirect?.tokens) ? frozenDirect.tokens : []),
  ].filter((value): value is string => typeof value === 'string').map((value) => value.toUpperCase());

  const issuerFrozenForAsset = asset === 'USDT' &&
    (issuers.includes('tether') || frozenAssets.includes('USDT'));

  const categories = isRecord(risk.breakdown) && Array.isArray(risk.breakdown.propagated_sources)
    ? risk.breakdown.propagated_sources
        .map((source) => isRecord(source) && typeof source.category === 'string' ? source.category : null)
        .filter((value): value is string => Boolean(value))
    : [];

  return {
    riskLevel: typeof risk.level === 'string' ? risk.level : undefined,
    riskScore: risk.score,
    riskScored: risk.scored,
    sanctioned: SANCTIONS_CATEGORIES.has(legalCategory),
    issuerFrozen: issuerFrozenForAsset,
    categories: [...categories, ...(controlCategory === 'issuer-freeze'
      ? [issuerFrozenForAsset ? 'issuer-freeze' : 'issuer-freeze-unattributed']
      : [])],
    screeningId: typeof body.request_id === 'string' ? body.request_id : undefined,
  };
}


type PublicAmlTransactionChain = 'bitcoin' | 'ethereum' | 'bsc' | 'tron';

function publicAmlTransactionChain(networkCode: KytScreeningRequest['networkCode']): PublicAmlTransactionChain | null {
  switch (networkCode) {
    case 'BTC': return 'bitcoin';
    case 'ETH':
    case 'ERC20': return 'ethereum';
    case 'BEP20':
    case 'BSC': return 'bsc';
    case 'TRC20':
    case 'TRON': return 'tron';
    case 'LTC': return null;
    default: return null;
  }
}

function normalizeTransactionHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/^0x/, '');
  return normalized.length >= 32 && normalized.length <= 128 && /^[a-f0-9]+$/.test(normalized)
    ? normalized
    : null;
}

function walletMatches(chain: PublicAmlTransactionChain, actual: unknown, expected: string): boolean {
  if (typeof actual !== 'string') return false;
  return chain === 'ethereum' || chain === 'bsc'
    ? actual.toLowerCase() === expected.toLowerCase()
    : actual === expected;
}

function validProviderScore(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : undefined;
}

/**
 * Legacy transaction-hash adapter retained for isolated non-production fixtures only.
 * The /v1/tx-enrich endpoint is deprecated and is explicitly blocked in production.
 * Production uses the supported exact-history + participant-enrichment composition.
 */
export async function screenPublicAmlTransaction(
  input: {
    direction: KytDirection;
    networkCode: KytScreeningRequest['networkCode'];
    txHash: string;
    blockNumber: number;
    focusAddress: string;
    counterpartyAddresses?: string[];
  },
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  const providerName = env.KYT_PROVIDER_NAME?.trim() || 'publicaml';
  const fail = (reason: string): KytScreeningEvaluation => ({
    ...unavailable(providerName, reason),
    transactionBlockNumber: Number.isSafeInteger(input.blockNumber) ? input.blockNumber : null,
    transactionFocusAddress: typeof input.focusAddress === 'string' ? input.focusAddress : null,
  });

  if (!isProductionCapabilityReleased('onchainScreening', env)) {
    return fail('ONCHAIN_SCREENING_RELEASE_DISABLED');
  }

  const chain = publicAmlTransactionChain(input.networkCode);
  const normalizedHash = normalizeTransactionHash(input.txHash);
  if (!chain) return fail('KYT_TRANSACTION_PROVIDER_UNSUPPORTED_NETWORK');
  if (!normalizedHash || !input.focusAddress?.trim() || input.focusAddress.length > 256) {
    return fail('KYT_TRANSACTION_INVALID_REQUEST');
  }
  if (!Number.isSafeInteger(input.blockNumber) || input.blockNumber <= 0) {
    return fail('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED');
  }

  // This legacy entry point is retained for non-production test fixtures only.
  // Production transaction screening is composed from exact address history + participant enrichment.
  if (env.NODE_ENV === 'production') {
    return fail('KYT_TX_ENRICH_DEPRECATED_PRODUCTION_BLOCKED');
  }

  const endpoint = 'https://intelapi.publicaml.org/v1/tx-enrich';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = env.KYT_SCREENING_API_KEY?.trim();
  if (apiKey) headers['X-API-Key'] = apiKey;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        tx_hash: input.txHash.trim(),
        chain,
        block_number: input.blockNumber,
        focus_address: input.focusAddress.trim(),
        include: ['economics', 'risk', 'participants', 'transfers'],
      }),
      signal: AbortSignal.timeout(12_000),
      cache: 'no-store',
      redirect: 'error',
    });

    if (!response.ok) {
      const retryAfterSeconds = response.status === 429 ? parseRetryAfterSeconds(response.headers) : null;
      return {
        ...fail(response.status === 429
          ? 'KYT_TRANSACTION_RATE_LIMITED'
          : 'KYT_TRANSACTION_HTTP_ERROR_' + response.status),
        retryAfterSeconds,
      };
    }

    // PublicAML marks /v1/tx-enrich deprecated. A syntactically complete
    // response from this endpoint is not sufficient for a commercial clear.
    // Keep this direct helper aligned with the main evidence aggregator.
    if (response.headers.get('deprecation')?.trim().toLowerCase() === 'true') {
      return {
        ...fail('KYT_TRANSACTION_EVIDENCE_DEPRECATED_STRICT_GATE'),
        decision: 'MANUAL_REVIEW',
        outcome: 'REVIEW',
        deprecatedEndpointDetected: true,
        warnings: ['PUBLICAML_TRANSACTION_EVIDENCE_DEPRECATED_HEADER'],
      };
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || body.found !== true) return fail('KYT_TRANSACTION_NOT_FOUND');
    if (normalizeTransactionHash(body.tx_hash) !== normalizedHash) {
      return fail('KYT_TRANSACTION_HASH_MISMATCH');
    }
    if (typeof body.chain !== 'string' || body.chain.toLowerCase() !== chain) {
      return fail('KYT_TRANSACTION_CHAIN_MISMATCH');
    }
    // PublicAML requires block_number on the request for some chains, but its
    // published response schema does not promise to echo it. If it is echoed,
    // enforce equality; otherwise retain the independently verified request block.
    if (body.block_number !== undefined && Number(body.block_number) !== input.blockNumber) {
      return fail('KYT_TRANSACTION_BLOCK_MISMATCH');
    }
    if (
      (Array.isArray(body.warnings) && body.warnings.length > 0) ||
      body.txs_truncated === true ||
      body.partial === true ||
      body.degraded === true ||
      String(body.status ?? '').toLowerCase() === 'degraded'
    ) {
      return fail('KYT_TRANSACTION_PARTIAL_PROVIDER_RESULT');
    }

    const risk = isRecord(body.risk) ? body.risk : null;
    const focus = risk && isRecord(risk.focus) ? risk.focus : null;
    const focusListName = input.direction === 'deposit' ? 'risky_inbound' : 'risky_outbound';
    const focusRiskList = focus && Array.isArray(focus[focusListName]) ? focus[focusListName] : null;
    if (
      !risk ||
      !focus ||
      !walletMatches(chain, focus.address, input.focusAddress.trim()) ||
      !focusRiskList ||
      !Array.isArray(body.transfers) ||
      body.transfers.length === 0
    ) {
      return fail('KYT_TRANSACTION_INCOMPLETE_EVIDENCE');
    }

    // Bind the provider verdict to the exact receiving wallet verified on-chain.
    const counterpartyAddresses = Array.from(new Set(
      (input.counterpartyAddresses ?? [])
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim()),
    ));
    const focusTransfers = body.transfers.filter((item) => {
      if (!isRecord(item) || Number(item.block_number) !== input.blockNumber) return false;
      return input.direction === 'deposit'
        ? walletMatches(chain, item.to_address, input.focusAddress.trim())
        : walletMatches(chain, item.from_address, input.focusAddress.trim());
    });
    if (focusTransfers.length === 0) return fail('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');

    if (input.direction === 'deposit' && counterpartyAddresses.length > 0) {
      const hasKnownSender = focusTransfers.some((item) =>
        isRecord(item) &&
        counterpartyAddresses.some((source) => walletMatches(chain, item.from_address, source)),
      );
      if (!hasKnownSender) return fail('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');

      // Reject partial UTXO / omitted-input sets where the tx pays focusAddress
      // from an input address not present in the independently screened batch.
      const hasUnscreenedSender = focusTransfers.some((item) =>
        isRecord(item) &&
        typeof item.from_address === 'string' &&
        !counterpartyAddresses.some((source) => walletMatches(chain, item.from_address, source)),
      );
      if (hasUnscreenedSender) return fail('KYT_TRANSACTION_PARTIAL_UTXO_SET');
    }

    const requestId = typeof body.request_id === 'string' && body.request_id.trim()
      ? body.request_id.trim().slice(0, 128)
      : null;
    const riskDecision = typeof risk.decision === 'string' ? risk.decision.trim().toLowerCase() : '';
    const riskLevel = typeof risk.risk_level === 'string' ? risk.risk_level.trim().toLowerCase() : '';
    const txScore = validProviderScore(risk.tx_risk_score);
    if (txScore === undefined) return fail('KYT_TRANSACTION_MALFORMED_RISK_SCORE');
    if (txScore === null) return fail('KYT_TRANSACTION_UNSCORABLE');

    const reasons = new Set<string>();
    let decision: KytRiskDecision = 'APPROVED';
    const reject = (reason: string) => { decision = 'REJECTED'; reasons.add(reason); };
    const review = (reason: string) => {
      if (decision !== 'REJECTED') decision = 'MANUAL_REVIEW';
      reasons.add(reason);
    };

    if (riskDecision === 'block' || riskDecision === 'deny' || riskDecision === 'reject') {
      reject('PUBLICAML_TRANSACTION_BLOCK');
    } else if (riskDecision === 'review' || riskDecision === 'manual_review') {
      review('PUBLICAML_TRANSACTION_REVIEW');
    } else if (riskDecision !== 'allow') {
      return fail('KYT_TRANSACTION_UNKNOWN_PROVIDER_DECISION');
    }

    if (riskLevel === 'critical' || (txScore !== null && txScore >= 90)) {
      reject('CRITICAL_TRANSACTION_EXPOSURE');
    } else if (riskLevel === 'high' || (txScore !== null && txScore >= 60)) {
      review('HIGH_TRANSACTION_EXPOSURE');
    } else if (riskLevel === 'medium' || (txScore !== null && txScore >= 25)) {
      review('MEDIUM_TRANSACTION_EXPOSURE');
    } else if (riskLevel !== 'low' && riskLevel !== 'none') {
      return fail('KYT_TRANSACTION_UNKNOWN_RISK_LEVEL');
    }

    for (const item of focusRiskList) {
      if (!isRecord(item)) return fail('KYT_TRANSACTION_MALFORMED_COUNTERPARTY');
      if (item.sanctioned === true) reject('TRANSACTION_COUNTERPARTY_SANCTIONS_MATCH');
      const score = validProviderScore(item.risk_score);
      if (score === undefined) return fail('KYT_TRANSACTION_MALFORMED_COUNTERPARTY_SCORE');
      if (score === null) return fail('KYT_TRANSACTION_UNSCORABLE_COUNTERPARTY');
      const level = typeof item.risk_level === 'string' ? item.risk_level.toLowerCase() : '';
      if (level === 'critical' || (score !== null && score >= 90)) {
        reject('CRITICAL_TRANSACTION_COUNTERPARTY');
      } else if (level === 'high' || level === 'medium' || (score !== null && score >= 25)) {
        review('ELEVATED_TRANSACTION_COUNTERPARTY');
      } else if (level && !['low', 'none'].includes(level)) {
        return fail('KYT_TRANSACTION_UNKNOWN_COUNTERPARTY_RISK');
      }
    }

    if (!Array.isArray(body.participants) || body.participants.length === 0) {
      return fail('KYT_TRANSACTION_PARTICIPANTS_MISSING');
    }
    for (const participant of body.participants) {
      if (!isRecord(participant) || typeof participant.address !== 'string') {
        return fail('KYT_TRANSACTION_MALFORMED_PARTICIPANT');
      }
      if (walletMatches(chain, participant.address, input.focusAddress.trim())) continue;
      if (participant.sanctioned === true) reject('TRANSACTION_PARTICIPANT_SANCTIONS_MATCH');
      const score = validProviderScore(participant.aml_score);
      if (score === undefined) return fail('KYT_TRANSACTION_MALFORMED_PARTICIPANT_SCORE');
      if (score === null) return fail('KYT_TRANSACTION_UNSCORABLE_PARTICIPANT');
      const level = typeof participant.risk_level === 'string' ? participant.risk_level.toLowerCase() : '';
      if (level === 'critical' || (score !== null && score >= 90)) {
        reject('CRITICAL_TRANSACTION_PARTICIPANT');
      } else if (level === 'high' || level === 'medium' || (score !== null && score >= 25)) {
        review('ELEVATED_TRANSACTION_PARTICIPANT');
      } else if (level && !['low', 'none'].includes(level)) {
        return fail('KYT_TRANSACTION_UNKNOWN_PARTICIPANT_RISK');
      }
    }

    if (reasons.size === 0) reasons.add('KYT_TRANSACTION_CLEAR');
    return {
      decision,
      outcome: toCanonicalKytOutcome(decision),
      policyVersion: KYT_POLICY_VERSION,
      retryAfterSeconds: null,
      reasonCodes: [...reasons],
      screeningId: requestId,
      riskScore: txScore ?? null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
      transactionScreeningReference: requestId,
      transactionRiskScore: txScore ?? null,
      transactionRiskLevel: riskLevel || null,
      transactionDecision: riskDecision,
      transactionBlockNumber: input.blockNumber,
      transactionFocusAddress: input.focusAddress.trim(),
    };
  } catch {
    return fail('KYT_TRANSACTION_TIMEOUT_OR_NETWORK_ERROR');
  }
}

/**
 * Evaluates provider output using WAYONES's fail-closed policy.
 * Missing graph coverage, unscored results and malformed responses never mean clean.
 */
export function evaluateKytRiskPolicy(
  raw: unknown,
  providerName = 'kyt_policy_engine',
): KytScreeningEvaluation {
  const evaluatedAtIso = new Date().toISOString();
  if (!isRecord(raw)) {
    return unavailable(providerName, 'KYT_MALFORMED_RESPONSE');
  }

  const record = raw as KytProviderRawResponse;
  const screeningId = typeof record.screeningId === 'string' && record.screeningId.trim()
    ? record.screeningId.trim().slice(0, 128)
    : null;
  if (record.riskScored === false) {
    return unavailable(providerName, 'KYT_RISK_UNSCORABLE');
  }

  const hasProvidedScore = record.riskScore !== undefined && record.riskScore !== null;
  const riskScore =
    typeof record.riskScore === 'number' && Number.isFinite(record.riskScore) && record.riskScore >= 0 && record.riskScore <= 100
      ? record.riskScore
      : null;
  const hasMalformedScore = hasProvidedScore && riskScore === null;
  const riskLevel = typeof record.riskLevel === 'string' ? record.riskLevel.trim().toLowerCase() : '';
  const sanctioned = record.sanctioned === true;
  const issuerFrozen = record.issuerFrozen === true;
  const categories = Array.isArray(record.categories)
    ? record.categories
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
    : [];

  if (!riskLevel && riskScore === null) {
    return unavailable(providerName, 'KYT_INCOMPLETE_EVIDENCE');
  }

  const sanctionsCategoryMatch = categories.some((category) => SANCTIONS_CATEGORIES.has(category));
  if (
    sanctioned ||
    issuerFrozen ||
    riskLevel === 'severe' ||
    riskLevel === 'critical' ||
    sanctionsCategoryMatch ||
    (riskScore !== null && riskScore >= 90)
  ) {
    return {
      decision: 'REJECTED',
      outcome: 'BLOCKED',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: [
        ...(sanctioned || sanctionsCategoryMatch ? ['SANCTIONS_MATCH'] : []),
        ...(issuerFrozen ? ['TOKEN_ISSUER_FREEZE_MATCH'] : []),
        ...(!sanctioned && !issuerFrozen && !sanctionsCategoryMatch ? ['SEVERE_ILLICIT_EXPOSURE'] : []),
      ],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  if (hasMalformedScore) {
    return unavailable(providerName, 'KYT_MALFORMED_RISK_SCORE');
  }

  if (
    riskLevel === 'high' ||
    riskLevel === 'medium' ||
    categories.some((category) => HIGH_RISK_CATEGORIES.has(category)) ||
    (riskScore !== null && riskScore >= 50)
  ) {
    return {
      decision: 'MANUAL_REVIEW',
      outcome: 'REVIEW',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: ['ELEVATED_RISK_REQUIRES_COMPLIANCE_REVIEW'],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  if (riskLevel === 'low' || riskLevel === 'none' || (riskScore !== null && riskScore < 50)) {
    return {
      decision: 'APPROVED',
      outcome: 'APPROVED',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: ['KYT_CLEAR'],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  return unavailable(providerName, 'KYT_UNRECOGNIZED_RISK_LEVEL');
}


const DIDIT_KYT_POLICY_VERSION = 'didit-kyt-2026-12-21' as const;
const DIDIT_KYT_CONTRACT_VERSION = 'didit-transaction-monitoring-v3' as const;
const DIDIT_KYT_MAX_PARTICIPANT_SCREENS = 4; // 4 x $0.15 + 4 x $0.001 = $0.604 maximum.

function diditUnavailable(reason: string, retryAfterSeconds: number | null = null): KytScreeningEvaluation {
  return {
    ...unavailable('didit', reason, retryAfterSeconds),
    policyVersion: DIDIT_KYT_POLICY_VERSION,
    providerContractVersion: DIDIT_KYT_CONTRACT_VERSION,
  };
}

function diditTransactionId(request: KytScreeningRequest, address: string): string {
  const timeBucket = Math.floor(Date.now() / 300_000);
  const material = [
    request.userId,
    request.direction,
    request.networkCode,
    request.asset,
    request.txHash ?? '',
    request.blockHash ?? '',
    request.blockNumber ?? '',
    request.transactionFocusAddress ?? '',
    address,
    request.amountNative ?? '',
    timeBucket,
  ].join('|');
  return 'wayones-kyt-' + createHash('sha256').update(material).digest('hex').slice(0, 48);
}

function diditRiskCategories(payload: Record<string, unknown>): string[] {
  const values: string[] = [];
  const walletSanctioned = payload.wallet_sanctioned === true;
  const normalizeCategory = (value: string): string => {
    const category = value.trim().toLowerCase();
    if (!walletSanctioned && ['sanction', 'sanctions', 'sanctioned', 'ofac'].includes(category)) {
      return 'sanctions_exposure';
    }
    return category;
  };
  const groups = [payload.risk_factors, payload.source_of_funds, payload.destination_of_funds];
  if (typeof payload.dominant_risk_category === 'string' && payload.dominant_risk_category.trim()) {
    values.push(normalizeCategory(payload.dominant_risk_category));
  }
  for (const entries of groups) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const category = entry.category ?? entry.entity_subtype ?? entry.entity_type;
      if (typeof category === 'string' && category.trim()) values.push(normalizeCategory(category));
      if (entry.is_high_risk === true) values.push('high_risk_exposure');
    }
  }
  if (walletSanctioned) values.push('sanctions');
  else if (payload.sanctions_hit === true) values.push('sanctions_exposure');
  return [...new Set(values)].slice(0, 40);
}

async function screenDiditLtcParticipant(
  request: KytScreeningRequest,
  address: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<KytScreeningEvaluation> {
  const config = getDiditKytServerConfig(env);
  if (!config) return diditUnavailable('DIDIT_KYT_NOT_CONFIGURED');

  const parsedNativeAmount = parseStrictDecimalAmount(request.amountNative?.trim() ?? '', { maxDecimals: 8, maxIntegerDigits: 18 });
  if (!parsedNativeAmount) {
    return diditUnavailable('DIDIT_KYT_NATIVE_AMOUNT_REQUIRED');
  }
  const amountNative = parsedNativeAmount.decimal;

  const isPostTransferDeposit = request.direction === 'deposit' && Boolean(request.txHash);
  if (isPostTransferDeposit) {
    const evidence = request.verifiedTransactionEvidence;
    const requestedParticipants = [...new Set((request.addresses?.length ? request.addresses : [request.address])
      .map((value) => value.trim()).filter(Boolean))].sort();
    const evidenceParticipants = [...new Set(evidence?.participantAddresses ?? [])].sort();
    const evidenceMatches = Boolean(
      evidence &&
      evidence.verificationMethod === 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' &&
      normalizeTransactionHash(evidence.txHash) === normalizeTransactionHash(request.txHash) &&
      evidence.blockNumber === request.blockNumber &&
      evidence.blockHash.trim().toLowerCase() === request.blockHash?.trim().toLowerCase() &&
      evidence.focusAddress === request.transactionFocusAddress?.trim() &&
      (evidence.tokenContract ?? null) === (request.tokenContract ?? null) &&
      requestedParticipants.length > 0 &&
      requestedParticipants.length === evidenceParticipants.length &&
      requestedParticipants.every((value, index) => value === evidenceParticipants[index])
    );
    if (
      !request.transactionFocusAddress?.trim() ||
      !normalizeTransactionHash(request.txHash) ||
      !Number.isSafeInteger(request.blockNumber) ||
      (request.blockNumber ?? 0) <= 0 ||
      !/^[0-9a-f]{64}$/i.test(request.blockHash?.trim() ?? '') ||
      !evidenceMatches
    ) {
      return diditUnavailable('DIDIT_KYT_VERIFIED_UTXO_EVIDENCE_MISMATCH');
    }
  }

  const transactionId = diditTransactionId(request, address);
  const isInbound = request.direction === 'deposit';
  const transactionDetails: Record<string, unknown> = {
    direction: isInbound ? 'INBOUND' : 'OUTBOUND',
    amount: amountNative,
    currency: 'LTC',
    currency_kind: 'crypto',
    action_type: isInbound ? 'deposit' : 'withdrawal',
    crypto_params: { crypto_chain: 'LTC' },
    ...(isPostTransferDeposit ? { payment_reference_id: request.txHash!.trim() } : {}),
  };
  const subject: Record<string, unknown> = {
    entity_type: 'individual',
    vendor_data: request.userId,
    full_name: 'Wayones account holder',
    ...(isPostTransferDeposit ? {
      payment_method: {
        method_type: 'crypto_wallet',
        account_id: request.transactionFocusAddress!.trim(),
      },
    } : {}),
  };
  const counterparty: Record<string, unknown> = {
    entity_type: 'unhostedWallet',
    full_name: 'External wallet',
    ...(!isPostTransferDeposit ? {
      payment_method: {
        method_type: 'crypto_wallet',
        account_id: address,
      },
    } : {}),
  };
  const payload = {
    transaction_id: transactionId,
    transaction_category: 'finance',
    include_crypto_screening: true,
    transaction_details: transactionDetails,
    subject,
    counterparty,
  };

  try {
    const response = await fetchImpl(new URL('/v3/transactions/', config.apiBaseUrl).toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.apiKey },
      body: JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) {
      const retryAfterSeconds = response.status === 429 ? parseRetryAfterSeconds(response.headers) : null;
      const reason = response.status === 402 || response.status === 403
        ? 'DIDIT_KYT_CREDIT_OR_PERMISSION_UNAVAILABLE'
        : response.status === 409 || response.status === 400
          ? 'DIDIT_KYT_DUPLICATE_OR_INVALID_TRANSACTION'
          : response.status === 429
            ? 'DIDIT_KYT_RATE_LIMITED'
            : 'DIDIT_KYT_HTTP_ERROR_' + response.status;
      return diditUnavailable(reason, retryAfterSeconds);
    }

    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.provider_results)) {
      return diditUnavailable('DIDIT_KYT_MALFORMED_PROVIDER_RESPONSE');
    }
    const customValues = isRecord(body.custom_values) ? body.custom_values : null;
    if (customValues?.aml_screening_status !== 'COMPLETED') {
      return diditUnavailable('DIDIT_KYT_SCREENING_NOT_COMPLETED');
    }

    const expectedResultType = isPostTransferDeposit ? 'TRANSACTION_SCREENING' : 'WALLET_SCREENING';
    const providerResult = body.provider_results.find((item): item is Record<string, unknown> =>
      isRecord(item) && item.result_type === expectedResultType && item.status === 'SCREENED'
    );
    if (!providerResult || !isRecord(providerResult.payload)) {
      return diditUnavailable( 'DIDIT_KYT_SCREENING_RESULT_MISSING');
    }

    if (providerResult.provider !== 'merklescience') {
      return diditUnavailable('DIDIT_KYT_UNTRUSTED_PROVIDER');
    }

    const providerPayload = providerResult.payload;
    if (providerPayload.blockchain !== 'LTC') {
      return diditUnavailable( 'DIDIT_KYT_CHAIN_MISMATCH');
    }
    if (isPostTransferDeposit) {
      if (normalizeTransactionHash(providerPayload.transaction_hash) !== normalizeTransactionHash(request.txHash)) {
        return diditUnavailable( 'DIDIT_KYT_TRANSACTION_HASH_MISMATCH');
      }
    } else if (providerPayload.wallet_address !== address) {
      return diditUnavailable( 'DIDIT_KYT_WALLET_ADDRESS_MISMATCH');
    }

    const score = validProviderScore(providerResult.score ?? providerPayload.risk_score);
    const severityRaw = providerResult.severity ?? providerPayload.severity;
    const severity = typeof severityRaw === 'string' ? severityRaw.trim().toLowerCase() : '';
    if (score === null || score === undefined || !severity || severity === 'unknown') {
      return diditUnavailable( 'DIDIT_KYT_UNSCORABLE_PROVIDER_RESULT');
    }
    const sanctionsHit = customValues.sanctions_hit;
    const walletSanctioned = customValues.wallet_sanctioned;
    if (typeof sanctionsHit !== 'boolean' || typeof walletSanctioned !== 'boolean') {
      return diditUnavailable('DIDIT_KYT_SANCTIONS_RESULT_MISSING');
    }
    if (typeof providerPayload.sanctions_hit === 'boolean' && providerPayload.sanctions_hit !== sanctionsHit) {
      return diditUnavailable('DIDIT_KYT_SANCTIONS_RESULT_MISMATCH');
    }
    const riskPayload = { ...providerPayload, sanctions_hit: sanctionsHit, wallet_sanctioned: walletSanctioned };

    const normalized = evaluateKytRiskPolicy({
      riskLevel: severity,
      riskScore: score,
      riskScored: true,
      sanctioned: walletSanctioned,
      categories: diditRiskCategories(riskPayload),
      screeningId: typeof providerResult.uuid === 'string' ? providerResult.uuid : undefined,
    }, 'didit');

    const transactionStatus = typeof body.status === 'string' ? body.status.toUpperCase() : '';
    let decision = normalized.decision;
    let reasonCodes = [...normalized.reasonCodes];
    if (transactionStatus === 'DECLINED') {
      decision = 'REJECTED';
      reasonCodes = [...reasonCodes, 'DIDIT_TRANSACTION_DECLINED'];
    } else if (['IN_REVIEW', 'AWAITING_USER', 'UNCONFIRMED_OWNERSHIP'].includes(transactionStatus)) {
      if (decision !== 'REJECTED') decision = 'MANUAL_REVIEW';
      reasonCodes = [...reasonCodes, 'DIDIT_TRANSACTION_' + transactionStatus];
    } else if (transactionStatus !== 'APPROVED') {
      return diditUnavailable( 'DIDIT_KYT_UNKNOWN_TRANSACTION_STATUS');
    }

    const rawResponseSha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const providerUuid = typeof body.uuid === 'string' ? body.uuid :
      (typeof providerResult.uuid === 'string' ? providerResult.uuid : null);
    return {
      ...normalized,
      decision,
      outcome: toCanonicalKytOutcome(decision),
      policyVersion: DIDIT_KYT_POLICY_VERSION,
      providerContractVersion: DIDIT_KYT_CONTRACT_VERSION,
      reasonCodes: [...new Set(reasonCodes)],
      warnings: [],
      partialEvidence: false,
      deprecatedEndpointDetected: false,
      participantAddresses: isPostTransferDeposit && request.addresses?.length
        ? [...new Set(request.addresses.map((value) => value.trim()).filter(Boolean))]
        : [address],
      rawResponseSha256,
      sanitizedEvidence: {
        provider: 'didit',
        managedScreeningProvider: providerResult.provider,
        resultType: expectedResultType,
        providerStatus: providerResult.status,
        transactionStatus,
        blockchain: 'LTC',
        riskScore: score,
        severity,
        sanctionsHit,
        walletSanctioned,
        riskCategories: diditRiskCategories(providerPayload),
        transactionHashMatched: isPostTransferDeposit,
        walletAddressMatched: !isPostTransferDeposit,
      },
      blockHash: request.blockHash ?? null,
      tokenContract: request.tokenContract ?? null,
      expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
      screeningId: providerUuid,
      riskScore: score,
      providerName: 'didit',
      evaluatedAtIso: new Date().toISOString(),
      transactionScreeningReference: isPostTransferDeposit ? providerUuid : null,
      transactionRiskScore: score,
      transactionRiskLevel: severity,
      transactionDecision: decision === 'APPROVED' ? 'allow' : decision === 'MANUAL_REVIEW' ? 'review' : 'block',
      transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
      transactionFocusAddress: request.transactionFocusAddress ?? null,
    };
  } catch {
    return diditUnavailable( 'DIDIT_KYT_TIMEOUT_OR_NETWORK_ERROR');
  }
}

async function screenDiditLtcOperation(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<KytScreeningEvaluation> {
  const config = getDiditKytServerConfig(env);
  if (!config) return diditUnavailable( 'DIDIT_KYT_NOT_CONFIGURED');
  if (request.txHash) {
    return screenDiditLtcParticipant(request, request.address.trim(), env, fetchImpl);
  }

  const addresses = [...new Set((request.addresses?.length ? request.addresses : [request.address])
    .map((address) => address.trim()).filter(Boolean))];
  if (addresses.length === 0) return diditUnavailable( 'DIDIT_KYT_NO_PARTICIPANTS');
  if (addresses.length > DIDIT_KYT_MAX_PARTICIPANT_SCREENS) {
    return diditUnavailable( 'DIDIT_KYT_PARTICIPANT_LIMIT_EXCEEDED');
  }

  const evaluations: KytScreeningEvaluation[] = [];
  for (const address of addresses) {
    const evaluation = await screenDiditLtcParticipant(request, address, env, fetchImpl);
    if (evaluation.decision === 'SCREENING_UNAVAILABLE') return evaluation;
    evaluations.push(evaluation);
  }

  const rejected = evaluations.find((item) => item.decision === 'REJECTED');
  const reviewed = evaluations.find((item) => item.decision === 'MANUAL_REVIEW');
  const decision: KytRiskDecision = rejected ? 'REJECTED' : reviewed ? 'MANUAL_REVIEW' : 'APPROVED';
  const riskScores = evaluations.map((item) => item.riskScore).filter((score): score is number => typeof score === 'number');
  const riskScore = riskScores.length ? Math.max(...riskScores) : null;
  const reasonCodes = [...new Set(evaluations.flatMap((item) => item.reasonCodes))];
  const rawResponseSha256 = createHash('sha256').update(evaluations.map((item) => item.rawResponseSha256 || '').join('|')).digest('hex');
  return {
    decision,
    outcome: toCanonicalKytOutcome(decision),
    policyVersion: DIDIT_KYT_POLICY_VERSION,
    providerContractVersion: DIDIT_KYT_CONTRACT_VERSION,
    reasonCodes,
    warnings: ['DIDIT_LTC_ALL_PARTICIPANTS_SCREENED'],
    partialEvidence: false,
    deprecatedEndpointDetected: false,
    participantAddresses: addresses,
    rawResponseSha256,
    sanitizedEvidence: {
      provider: 'didit',
      resultType: 'WALLET_SCREENING',
      blockchain: 'LTC',
      screenedAddressCount: addresses.length,
      riskScore,
      decisions: evaluations.map((item) => item.decision),
    },
    blockHash: request.blockHash ?? null,
    tokenContract: request.tokenContract ?? null,
    expiresAtIso: new Date(Date.now() + 300_000).toISOString(),
    screeningId: evaluations.map((item) => item.screeningId).filter(Boolean).join(',').slice(0, 128) || null,
    riskScore,
    providerName: 'didit',
    evaluatedAtIso: new Date().toISOString(),
    transactionScreeningReference: null,
    transactionRiskScore: riskScore,
    transactionRiskLevel: evaluations.map((item) => item.transactionRiskLevel).find((value) => Boolean(value)) ?? null,
    transactionDecision: decision === 'APPROVED' ? 'allow' : decision === 'MANUAL_REVIEW' ? 'review' : 'block',
    transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
    transactionFocusAddress: request.transactionFocusAddress ?? null,
  };
}

const DEFAULT_KYT_CACHE_TTL_MS = 300_000;
const MAX_KYT_CACHE_ENTRIES = 1000;
const kytInFlightRequests = new Map<string, Promise<KytScreeningEvaluation>>();
const kytResultCache = new Map<string, { expiresAtMs: number; result: KytScreeningEvaluation }>();

export function clearKytScreeningCacheForTests(): void {
  kytInFlightRequests.clear();
  kytResultCache.clear();
  resetPublicAmlAggregatorRuntimeForTests();
}

function buildKytCacheKey(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const endpoint = env.KYT_SCREENING_API_URL?.trim() || PUBLICAML_BASE_URL;
  const sortedAddrs = [...(request.addresses?.length ? request.addresses : [request.address])]
    .map((a) => a.trim())
    .sort();
  return JSON.stringify([
    request.direction,
    request.networkCode,
    request.asset,
    sortedAddrs,
    normalizeTransactionHash(request.txHash),
    request.blockNumber ?? null,
    request.blockHash ?? null,
    request.tokenContract ?? null,
    request.transactionFocusAddress?.trim() ?? null,
    request.verifiedTransactionEvidence ?? null,
    request.strictNonDeprecatedTxApproval ?? true,
    endpoint,
    env.NODE_ENV ?? '',
    env.DIDIT_KYT_ENABLED ?? '',
    env.DIDIT_KYT_PROVIDER_CONFIGURED ?? '',
    env.DIDIT_API_URL ?? '',
  ]);
}

async function executeScreenOnchainOperationUncached(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<KytScreeningEvaluation> {
  // Enforce the source-controlled production release interlock before provider
  // dispatch. This applies equally to Litecoin's Didit adapter and PublicAML;
  // provider environment flags are configuration, never release authorization.
  if (!isProductionCapabilityReleased('onchainScreening', env)) {
    return unavailable(env.KYT_PROVIDER_NAME?.trim() || 'kyt', 'ONCHAIN_SCREENING_RELEASE_DISABLED');
  }

  if (!request.address?.trim() || !Number.isFinite(request.amountUsd) || request.amountUsd < 0) {
    return unavailable(env.KYT_PROVIDER_NAME?.trim() || 'publicaml', 'KYT_INVALID_REQUEST');
  }

  // Litecoin uses Didit's managed KYT provider. Other supported networks
  // continue through the existing PublicAML evidence aggregator.
  if (request.networkCode === 'LTC') {
    return screenDiditLtcOperation(request, env, fetchImpl);
  }

  const aggregated = await screenTransactionWithEvidenceAggregator(
    {
      direction: request.direction,
      asset: request.asset,
      networkCode: request.networkCode,
      addresses: request.addresses?.length ? request.addresses : [request.address],
      txHash: request.txHash,
      blockNumber: request.blockNumber,
      blockHash: request.blockHash,
      tokenContract: request.tokenContract,
      focusAddress: request.transactionFocusAddress,
      counterpartyAddresses: request.addresses?.length ? request.addresses : [request.address],
      verifiedTransactionEvidence: request.verifiedTransactionEvidence,
      userId: request.userId,
      includeRiskPathTrace: request.includeRiskPathTrace,
      riskPathSources: request.riskPathSources,
      includeSwapThroughCheck: request.includeSwapThroughCheck,
      strictNonDeprecatedTxApproval: request.strictNonDeprecatedTxApproval ?? true,
      evidenceTtlMs: request.evidenceTtlMs,
    },
    env,
    fetchImpl,
  );

  // If the first call returned non-APPROVED on address checks when transactionFocusAddress was omitted,
  // or returned APPROVED/REVIEW/BLOCKED/UNAVAILABLE across address+tx checks, expose unified contract.
  return {
    decision: aggregated.legacyDecision,
    outcome: aggregated.outcome,
    policyVersion: aggregated.policyVersion,
    providerContractVersion: PUBLICAML_CONTRACT_VERSION,
    retryAfterSeconds: aggregated.retryAfterSeconds,
    reasonCodes: aggregated.reasonCodes,
    warnings: aggregated.warnings,
    partialEvidence: aggregated.partialEvidence,
    deprecatedEndpointDetected: aggregated.deprecatedEndpointDetected,
    riskPathStatus: aggregated.riskPathStatus,
    participantAddresses: aggregated.participantAddresses,
    rawResponseSha256: aggregated.rawResponseSha256,
    sanitizedEvidence: aggregated.sanitizedEvidence,
    blockHash: request.blockHash ?? null,
    tokenContract: request.tokenContract ?? null,
    expiresAtIso: aggregated.expiresAtIso,
    screeningId: aggregated.screeningId,
    riskScore: aggregated.riskScore,
    providerName: aggregated.providerName,
    evaluatedAtIso: aggregated.evaluatedAtIso,
    transactionScreeningReference: aggregated.transactionScreeningReference,
    transactionRiskScore: aggregated.transactionRiskScore,
    transactionRiskLevel: aggregated.transactionRiskLevel,
    transactionDecision: aggregated.transactionDecision,
    transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
    transactionFocusAddress: request.transactionFocusAddress ?? null,
  };
}

/**
 * Screens the counterparty address set first. Deposits that provide the exact
 * verified receiving wallet, transaction hash and block must also pass the
 * transaction-level provider check before they can be credited.
 *
 * Uses bounded TTL freshness caching and single-flight request deduplication
 * when invoked with the runtime fetcher (or explicit `options.useCache`).
 */
export async function screenOnchainOperation(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
  options?: KytScreeningExecutionOptions,
): Promise<KytScreeningEvaluation> {
  const useCache = options?.useCache ?? fetchImpl === fetch;
  if (!useCache) {
    return executeScreenOnchainOperationUncached(request, env, fetchImpl);
  }

  const key = buildKytCacheKey(request, env);
  const nowMs = Date.now();
  const cached = kytResultCache.get(key);
  if (cached && cached.expiresAtMs > nowMs) {
    return cached.result;
  }
  if (cached) {
    kytResultCache.delete(key);
  }

  const existingFlight = kytInFlightRequests.get(key);
  if (existingFlight) {
    return existingFlight;
  }

  const ttlMs = Math.max(1_000, Math.min(3_600_000, options?.ttlMs ?? DEFAULT_KYT_CACHE_TTL_MS));
  const flightPromise = (async () => {
    try {
      const result = await executeScreenOnchainOperationUncached(request, env, fetchImpl);
      // Only cache conclusive decisions; transient outages fail closed and retry on next call.
      if (result.decision !== 'SCREENING_UNAVAILABLE') {
        if (kytResultCache.size >= MAX_KYT_CACHE_ENTRIES) {
          const oldestKey = kytResultCache.keys().next().value;
          if (oldestKey !== undefined) kytResultCache.delete(oldestKey);
        }
        kytResultCache.set(key, { expiresAtMs: Date.now() + ttlMs, result });
      }
      return result;
    } finally {
      kytInFlightRequests.delete(key);
    }
  })();

  kytInFlightRequests.set(key, flightPromise);
  return flightPromise;
}
