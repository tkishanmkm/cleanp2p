import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';

export type KytDirection = 'deposit' | 'withdrawal';
export type KytRiskDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';

export interface KytScreeningRequest {
  direction: KytDirection;
  asset: 'BTC' | 'LTC' | 'ETH' | 'USDT';
  networkCode: 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON';
  address: string;
  /** All independently verified input/source addresses for multi-input UTXO transactions. */
  addresses?: string[];
  txHash?: string;
  amountUsd: number;
  userId: string;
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
  reasonCodes: string[];
  screeningId: string | null;
  riskScore: number | null;
  providerName: string;
  evaluatedAtIso: string;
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

const PUBLICAML_BASE_URL = 'https://intelapi.publicaml.org/v2/enrich';

function unavailable(providerName: string, reason: string): KytScreeningEvaluation {
  return {
    decision: 'SCREENING_UNAVAILABLE',
    reasonCodes: [reason],
    screeningId: null,
    riskScore: null,
    providerName,
    evaluatedAtIso: new Date().toISOString(),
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

  const issuerFreezeSignal = controlCategory === 'issuer-freeze' || issuers.length > 0 || frozenAssets.length > 0;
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
      reasonCodes: ['KYT_CLEAR'],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  return unavailable(providerName, 'KYT_UNRECOGNIZED_RISK_LEVEL');
}

/**
 * PublicAML address-risk adapter. The free public /v2/enrich endpoint does not
 * require credentials; an optional X-API-Key raises the provider's rate limit.
 * This screens the supplied wallet address, not the transaction hash itself.
 */
export async function screenOnchainOperation(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  const providerName = env.KYT_PROVIDER_NAME?.trim() || 'publicaml';

  if (!isProductionCapabilityReleased('onchainScreening', env)) {
    return unavailable(providerName, 'ONCHAIN_SCREENING_RELEASE_DISABLED');
  }

  if (!request.address?.trim() || !Number.isFinite(request.amountUsd) || request.amountUsd < 0) {
    return unavailable(providerName, 'KYT_INVALID_REQUEST');
  }

  const addresses = Array.from(new Set(
    (request.addresses?.length ? request.addresses : [request.address])
      .filter((address): address is string => typeof address === 'string')
      .map((address) => address.trim())
      .filter(Boolean),
  ));
  if (addresses.length === 0 || addresses.length > 100 || addresses.some((address) => address.length > 256)) {
    return unavailable(providerName, 'KYT_INVALID_ADDRESS_BATCH');
  }

  const chain = publicAmlChain(request.networkCode);
  if (!chain) {
    return unavailable(providerName, 'KYT_PROVIDER_UNSUPPORTED_NETWORK');
  }

  const endpointRaw = env.KYT_SCREENING_API_URL?.trim() || PUBLICAML_BASE_URL;
  let endpoint: URL;
  try {
    endpoint = new URL(endpointRaw);
  } catch {
    return unavailable(providerName, 'KYT_ENDPOINT_INVALID');
  }

  if (
    endpoint.protocol !== 'https:' ||
    endpoint.hostname !== 'intelapi.publicaml.org' ||
    endpoint.pathname !== '/v2/enrich' ||
    endpoint.username ||
    endpoint.password
  ) {
    return unavailable(providerName, 'KYT_PUBLICAML_ENDPOINT_NOT_ALLOWED');
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = env.KYT_SCREENING_API_KEY?.trim();
  if (apiKey) headers['X-API-Key'] = apiKey;

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        addresses: addresses.map((wallet_address) => ({ wallet_address, chain })),
        include: ['risk', 'axes'],
      }),
      signal: AbortSignal.timeout(8_000),
      cache: 'no-store',
      redirect: 'error',
    });

    if (!response.ok) {
      return unavailable(providerName, `KYT_HTTP_ERROR_${response.status}`);
    }

    const body: unknown = await response.json();
    const normalizedResults = addresses.map((address) =>
      normalizePublicAmlResponse(body, address, chain, request.asset),
    );
    // A partial batch response is not a clean result: every transaction input
    // must have a scored entity before any deposit can be credited.
    if (normalizedResults.some((item) => item === null)) {
      return unavailable(providerName, 'KYT_ADDRESS_NOT_FOUND_IN_PROVIDER_GRAPH');
    }

    const evaluations = normalizedResults.map((item) => evaluateKytRiskPolicy(item, providerName));
    const decisions = evaluations.map((item) => item.decision);
    const decision: KytRiskDecision = decisions.includes('REJECTED')
      ? 'REJECTED'
      : decisions.includes('MANUAL_REVIEW')
        ? 'MANUAL_REVIEW'
        : decisions.includes('SCREENING_UNAVAILABLE')
          ? 'SCREENING_UNAVAILABLE'
          : 'APPROVED';
    const scores = evaluations
      .map((item) => item.riskScore)
      .filter((score): score is number => typeof score === 'number' && Number.isFinite(score));
    const bodyRecord = isRecord(body) ? body : {};
    const requestId = typeof bodyRecord.request_id === 'string' ? bodyRecord.request_id.trim().slice(0, 128) : null;

    return {
      decision,
      reasonCodes: Array.from(new Set(evaluations.flatMap((item) => item.reasonCodes))),
      screeningId: requestId || evaluations.find((item) => item.screeningId)?.screeningId || null,
      riskScore: scores.length ? Math.max(...scores) : null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  } catch {
    return unavailable(providerName, 'KYT_TIMEOUT_OR_NETWORK_ERROR');
  }
}
