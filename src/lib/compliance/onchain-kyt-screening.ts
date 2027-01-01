import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';
import { screenLitecoinWithGraphSense } from '@/lib/compliance/graphsense-litecoin-kyt';
import { screenDiditLtcTransaction } from '@/lib/compliance/didit-kyt-adapter';
import { screenDiditLtcWallet } from '@/lib/compliance/didit-ltc-wallet-screening';
import type { OfacSdnScreeningEvaluation } from '@/lib/compliance/ofac-sdn-screening';
import {
  PUBLICAML_CONTRACT_VERSION,
  PUBLICAML_ENDPOINTS,
  resetPublicAmlAggregatorRuntimeForTests,
  screenTransactionWithEvidenceAggregator,
} from '@/lib/compliance/publicaml-evidence-aggregator';

export type KytDirection = 'deposit' | 'withdrawal';
export type KytRiskDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
export type CanonicalKytOutcome = 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';

export const KYT_POLICY_VERSION = 'publicaml-kyt-composite-2026-12-31' as const;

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
  /** All independently verified transaction participants, including every value-bearing UTXO output. */
  addresses?: string[];
  /** Transfer senders/counterparties, distinct from the focus wallet. */
  counterpartyAddresses?: string[];
  txHash?: string;
  amountUsd: number;
  userId: string;
  /** Set only when the exact on-chain transaction must also be screened. */
  transactionFocusAddress?: string;
  /** Verified chain block containing txHash; sent to providers that require it. */
  blockNumber?: number;
  /** Verified chain block hash containing txHash for reorg binding. */
  blockHash?: string;
  /** Canonical token contract address verified on-chain (null for native assets). */
  tokenContract?: string | null;
  /** Exact amount from the verified chain transfer, in native asset units. */
  amountNative?: string;
  operationId?: string;
  existingDiditTransactionUuid?: string;
  verifiedTransactionEvidence?: {
    verificationMethod: 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' | 'CHAIN_RECEIPT_AND_TRANSFER_EVENT';
    txHash: string; blockNumber: number; blockHash: string;
    focusAddress: string; participantAddresses: string[];
    participantCoverageComplete: true; tokenContract?: string | null;
  };
  includeRiskPathTrace?: boolean;
  riskPathSources?: Array<{ src: string; direction: 'in' | 'out' }>;
  includeSwapThroughCheck?: boolean;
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
  ofacScreening: (args: {
    networkCode: KytScreeningRequest['networkCode'];
    addresses: string[];
  }) => Promise<OfacSdnScreeningEvaluation>;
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


function normalizeTransactionHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/^0x/, '');
  return normalized.length >= 32 && normalized.length <= 128 && /^[a-f0-9]+$/.test(normalized)
    ? normalized
    : null;
}

/**
 * Chain-verified transaction KYT using the non-deprecated PublicAML v2 address-risk API.
 * Transaction identity/participants must come from the internal canonical chain verifier;
 * missing evidence fails closed. The deprecated /v1/tx-enrich endpoint is never called.
 */
export async function screenPublicAmlTransaction(
  input: {
    direction: KytDirection;
    asset?: KytScreeningRequest['asset'];
    networkCode: KytScreeningRequest['networkCode'];
    txHash: string;
    blockNumber: number;
    blockHash: string;
    focusAddress: string;
    addresses?: string[];
    counterpartyAddresses?: string[];
    tokenContract?: string | null;
    verifiedTransactionEvidence?: KytScreeningRequest['verifiedTransactionEvidence'];
  },
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  const result = await screenTransactionWithEvidenceAggregator({
    direction: input.direction,
    asset: input.asset ?? 'USDT',
    networkCode: input.networkCode,
    addresses: input.addresses ?? input.verifiedTransactionEvidence?.participantAddresses ?? [],
    counterpartyAddresses: input.counterpartyAddresses ?? [],
    txHash: input.txHash,
    blockNumber: input.blockNumber,
    blockHash: input.blockHash,
    focusAddress: input.focusAddress,
    tokenContract: input.tokenContract ?? null,
    verifiedTransactionEvidence: input.verifiedTransactionEvidence,
    requireFullTransactionScreening: true,
  }, env, fetchImpl);

  const decision: KytRiskDecision = result.outcome === 'APPROVED' ? 'APPROVED'
    : result.outcome === 'BLOCKED' ? 'REJECTED'
    : result.outcome === 'REVIEW' ? 'MANUAL_REVIEW'
    : 'SCREENING_UNAVAILABLE';
  return {
    decision,
    outcome: result.outcome,
    policyVersion: result.policyVersion,
    providerContractVersion: result.providerContractVersion,
    retryAfterSeconds: result.retryAfterSeconds,
    reasonCodes: result.reasonCodes,
    warnings: result.warnings,
    partialEvidence: result.partialEvidence,
    deprecatedEndpointDetected: result.deprecatedEndpointDetected,
    riskPathStatus: result.riskPathStatus,
    participantAddresses: result.participantAddresses,
    rawResponseSha256: result.rawResponseSha256,
    sanitizedEvidence: result.sanitizedEvidence,
    blockHash: input.blockHash ?? null,
    tokenContract: input.tokenContract ?? null,
    expiresAtIso: result.expiresAtIso,
    screeningId: result.screeningId,
    riskScore: result.riskScore,
    providerName: result.providerName,
    evaluatedAtIso: result.evaluatedAtIso,
    transactionScreeningReference: result.transactionScreeningReference,
    transactionRiskScore: result.transactionRiskScore,
    transactionRiskLevel: result.transactionRiskLevel,
    transactionDecision: result.transactionDecision,
    transactionBlockNumber: input.blockNumber,
    transactionFocusAddress: input.focusAddress,
  };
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

  if (
    sanctioned ||
    issuerFrozen ||
    riskLevel === 'severe' ||
    riskLevel === 'critical' ||
    categories.some((category) => SANCTIONS_CATEGORIES.has(category)) ||
    (riskScore !== null && riskScore >= 90)
  ) {
    return {
      decision: 'REJECTED',
      outcome: 'BLOCKED',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: [
        ...(sanctioned ? ['SANCTIONS_MATCH'] : []),
        ...(issuerFrozen ? ['TOKEN_ISSUER_FREEZE_MATCH'] : []),
        ...(!sanctioned && !issuerFrozen ? ['SEVERE_ILLICIT_EXPOSURE'] : []),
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
  const litecoinEndpoint = env.KYT_GRAPHSENSE_API_URL?.trim() || '';
  const sortedAddrs = [...(request.addresses?.length ? request.addresses : [request.address])]
    .map((a) => a.trim())
    .sort();
  return JSON.stringify([
    request.direction,
    request.networkCode,
    request.asset,
    sortedAddrs,
    [...(request.counterpartyAddresses ?? [])].map((address) => address.trim()).sort(),
    normalizeTransactionHash(request.txHash),
    request.blockNumber ?? null,
    request.blockHash ?? null,
    request.tokenContract ?? null,
    request.transactionFocusAddress?.trim() ?? null,
    request.operationId ?? null, request.existingDiditTransactionUuid ?? null,
    request.amountNative ?? null, request.verifiedTransactionEvidence ?? null,
    Boolean(env.DIDIT_API_KEY?.trim()), env.DIDIT_ENVIRONMENT ?? '',
    endpoint,
    litecoinEndpoint,
    env.NODE_ENV ?? '',
  ]);
}

async function executeScreenOnchainOperationUncached(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
): Promise<KytScreeningEvaluation> {
  if (!request.address?.trim() || !Number.isFinite(request.amountUsd) || request.amountUsd < 0) {
    return unavailable(env.KYT_PROVIDER_NAME?.trim() || 'publicaml', 'KYT_INVALID_REQUEST');
  }

  if (request.asset === 'LTC' || request.networkCode === 'LTC') {
    if (request.asset !== 'LTC' || request.networkCode !== 'LTC') {
      return unavailable(env.KYT_PROVIDER_NAME?.trim() || 'kyt', 'KYT_LITECOIN_ASSET_NETWORK_MISMATCH');
    }
    if (!isProductionCapabilityReleased('ltcOnchainScreening', env)) {
      return unavailable('kyt', 'KYT_LTC_PROVIDER_NOT_RELEASED');
    }
  }

  if (request.asset === 'LTC' && request.networkCode === 'LTC' && env.DIDIT_API_KEY?.trim()) {
    if (!isProductionCapabilityReleased('onchainScreening', env)) {
      return { ...unavailable('didit', 'ONCHAIN_SCREENING_RELEASE_DISABLED'), policyVersion: 'didit-ltc-kyt-2026-12-22' };
    }
    const expiresAtIso = new Date(Date.now() + 15 * 60_000).toISOString();
    if (request.direction === 'withdrawal') {
      const wallet = await screenDiditLtcWallet({ walletAddress: request.address, direction: 'withdrawal' }, env, fetchImpl);
      return {
        decision: wallet.decision, outcome: wallet.outcome,
        policyVersion: 'didit-ltc-kyt-2026-12-22', providerContractVersion: 'didit-managed-crypto-screening-2026-12-17',
        retryAfterSeconds: null, reasonCodes: wallet.reasonCodes, warnings: [], partialEvidence: false,
        deprecatedEndpointDetected: false, riskPathStatus: null, participantAddresses: [request.address],
        rawResponseSha256: wallet.rawResponseSha256,
        sanitizedEvidence: { provider: 'didit', screeningType: 'WALLET_SCREENING', blockchain: 'LTC' },
        blockHash: null, tokenContract: null, expiresAtIso, screeningId: wallet.screeningReference,
        riskScore: wallet.riskScore, providerName: 'didit', evaluatedAtIso: wallet.evaluatedAtIso,
        transactionScreeningReference: null, transactionRiskScore: null, transactionRiskLevel: null,
        transactionDecision: null, transactionBlockNumber: null, transactionFocusAddress: null,
      };
    }
    const evidence = request.verifiedTransactionEvidence;
    const expectedHash = typeof request.txHash === 'string' ? request.txHash.trim().toLowerCase().replace(/^0x/, '') : '';
    const evidenceHash = evidence?.txHash?.trim().toLowerCase().replace(/^0x/, '') ?? '';
    const expectedAddress = request.transactionFocusAddress?.trim() ?? '';
    const evidenceAddress = evidence?.focusAddress?.trim() ?? '';
    const normalizeLtcAddress = (value: string) => /^ltc1/i.test(value) ? value.toLowerCase() : value;
    const participantBound = Boolean(evidence?.participantAddresses?.some((value) => normalizeLtcAddress(value.trim()) === normalizeLtcAddress(expectedAddress)));
    if (!evidence || evidence.verificationMethod !== 'UTXO_CANONICAL_TRANSACTION_AND_OUTPUT' ||
      evidence.participantCoverageComplete !== true || !Array.isArray(evidence.participantAddresses) ||
      evidence.participantAddresses.length < 2 || evidence.participantAddresses.length > 100 ||
      !request.operationId?.trim() || !request.userId?.trim() || !request.amountNative ||
      !expectedHash || expectedHash !== evidenceHash || !Number.isSafeInteger(request.blockNumber) || request.blockNumber! <= 0 ||
      evidence.blockNumber !== request.blockNumber || !request.blockHash || evidence.blockHash.toLowerCase() !== request.blockHash.toLowerCase() ||
      !expectedAddress || normalizeLtcAddress(expectedAddress) !== normalizeLtcAddress(evidenceAddress) || !participantBound) {
      return { ...unavailable('didit', 'DIDIT_KYT_VERIFIED_LTC_TRANSACTION_REQUIRED'), policyVersion: 'didit-ltc-kyt-2026-12-22' };
    }
    const transaction = await screenDiditLtcTransaction({
      transactionId: `wayones-deposit-${request.operationId}`, existingScreeningId: request.existingDiditTransactionUuid,
      direction: 'deposit', txHash: request.txHash!, blockNumber: request.blockNumber!,
      focusAddress: expectedAddress, userId: request.userId, amountLtc: request.amountNative, walletAddress: expectedAddress,
    }, env, fetchImpl);
    return {
      decision: transaction.decision, outcome: transaction.outcome,
      policyVersion: 'didit-ltc-kyt-2026-12-22', providerContractVersion: 'didit-managed-crypto-screening-2026-12-17',
      retryAfterSeconds: null, reasonCodes: transaction.reasonCodes, warnings: [], partialEvidence: false,
      deprecatedEndpointDetected: false, riskPathStatus: null, participantAddresses: evidence.participantAddresses,
      rawResponseSha256: transaction.rawResponseSha256,
      sanitizedEvidence: { provider: 'didit', screeningType: 'TRANSACTION_SCREENING', blockchain: 'LTC', verificationMethod: evidence.verificationMethod },
      blockHash: evidence.blockHash, tokenContract: null, expiresAtIso, screeningId: transaction.screeningId,
      riskScore: transaction.transactionRiskScore, providerName: 'didit', evaluatedAtIso: transaction.evaluatedAtIso,
      transactionScreeningReference: transaction.transactionScreeningReference,
      transactionRiskScore: transaction.transactionRiskScore, transactionRiskLevel: transaction.transactionRiskLevel,
      transactionDecision: transaction.transactionDecision, transactionBlockNumber: transaction.transactionBlockNumber,
      transactionFocusAddress: transaction.transactionFocusAddress,
    };
  }

  if (request.asset === 'LTC' || request.networkCode === 'LTC') {
    if (request.asset !== 'LTC' || request.networkCode !== 'LTC') {
      return unavailable(env.KYT_PROVIDER_NAME?.trim() || 'kyt', 'KYT_LITECOIN_ASSET_NETWORK_MISMATCH');
    }
    // Retain the explicit unsupported-network contract until an operator
    // provisions the optional GraphSense service and API credential.
    if (env.KYT_GRAPHSENSE_API_URL?.trim() || env.KYT_GRAPHSENSE_API_KEY?.trim()) {
      return screenLitecoinWithGraphSense(request, env, fetchImpl);
    }
  }

  const aggregated = await screenTransactionWithEvidenceAggregator(
    {
      direction: request.direction,
      asset: request.asset,
      networkCode: request.networkCode,
      addresses: Array.from(new Set([
        ...(request.addresses?.length ? request.addresses : [request.address]),
        ...(request.transactionFocusAddress ? [request.transactionFocusAddress] : []),
      ])),
      txHash: request.txHash,
      blockNumber: request.blockNumber,
      blockHash: request.blockHash,
      tokenContract: request.tokenContract,
      focusAddress: request.transactionFocusAddress,
      counterpartyAddresses: request.counterpartyAddresses?.length
        ? request.counterpartyAddresses
        : request.addresses?.length ? request.addresses : [request.address],
      verifiedTransactionEvidence: request.verifiedTransactionEvidence,
      userId: request.userId,
      includeRiskPathTrace: request.includeRiskPathTrace,
      riskPathSources: request.riskPathSources,
      includeSwapThroughCheck: request.includeSwapThroughCheck,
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
  const ofacAddresses = Array.from(
    new Set([
      ...(request.addresses?.length ? request.addresses : [request.address]),
      ...(request.counterpartyAddresses ?? []),
      ...(request.transactionFocusAddress ? [request.transactionFocusAddress] : []),
    ].map((addr) => addr.trim()).filter(Boolean)),
  );

  // Sanctions screening is a mandatory first gate. Never contact the external KYT
  // provider when the OFAC adapter is missing, unavailable, or throws.
  if (!options?.ofacScreening) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      outcome: 'UNAVAILABLE',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: ['OFAC_SDN_SCREENING_UNAVAILABLE'],
      participantAddresses: ofacAddresses,
      screeningId: null,
      riskScore: null,
      providerName: 'ofac_sdn',
      evaluatedAtIso: new Date().toISOString(),
      transactionScreeningReference: null,
      transactionRiskScore: null,
      transactionRiskLevel: null,
      transactionDecision: null,
      transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
      transactionFocusAddress: request.transactionFocusAddress ?? null,
    };
  }

  let ofacResult: OfacSdnScreeningEvaluation;
  try {
    ofacResult = await options.ofacScreening({
      networkCode: request.networkCode,
      addresses: ofacAddresses,
    });
  } catch {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      outcome: 'UNAVAILABLE',
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: ['OFAC_SDN_SCREENING_UNAVAILABLE'],
      participantAddresses: ofacAddresses,
      screeningId: null,
      riskScore: null,
      providerName: 'ofac_sdn',
      evaluatedAtIso: new Date().toISOString(),
      transactionScreeningReference: null,
      transactionRiskScore: null,
      transactionRiskLevel: null,
      transactionDecision: null,
      transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
      transactionFocusAddress: request.transactionFocusAddress ?? null,
    };
  }

  if (ofacResult.decision !== 'APPROVED') {
    return {
      decision: ofacResult.decision,
      outcome: ofacResult.outcome,
      policyVersion: KYT_POLICY_VERSION,
      reasonCodes: ofacResult.reasonCodes,
      participantAddresses: ofacAddresses,
      screeningId: ofacResult.feedVersionId,
      riskScore: ofacResult.decision === 'REJECTED' ? 100 : null,
      providerName: ofacResult.providerName,
      evaluatedAtIso: ofacResult.evaluatedAtIso,
      transactionScreeningReference: null,
      transactionRiskScore: null,
      transactionRiskLevel: null,
      transactionDecision: ofacResult.decision === 'REJECTED' ? 'block' : null,
      transactionBlockNumber: Number.isSafeInteger(request.blockNumber) ? request.blockNumber! : null,
      transactionFocusAddress: request.transactionFocusAddress ?? null,
    };
  }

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
