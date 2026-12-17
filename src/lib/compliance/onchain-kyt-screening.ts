import { createHmac } from 'node:crypto';
import { isProductionCapabilityReleased } from '@/lib/security/production-funds-readiness';

export type KytDirection = 'deposit' | 'withdrawal';
export type KytRiskDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';

export interface KytScreeningRequest {
  direction: KytDirection;
  asset: 'BTC' | 'LTC' | 'ETH' | 'USDT';
  networkCode: 'BTC' | 'LTC' | 'ERC20' | 'BEP20' | 'TRC20';
  address: string;
  txHash?: string;
  amountUsd: number;
  userId: string;
}

export interface KytProviderRawResponse {
  riskLevel?: unknown;
  riskScore?: unknown;
  sanctioned?: unknown;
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

const SANCTIONS_CATEGORIES = new Set([
  'sanctions',
  'ofac',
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
]);

/**
 * Evaluates raw KYT vendor risk output using WAYONES's fail-closed compliance policy:
 * - Sanctioned / stolen / critical risk -> REJECTED
 * - High risk score (>= 70) or elevated category -> MANUAL_REVIEW
 * - Missing, NaN, malformed, or unrecognized response -> SCREENING_UNAVAILABLE
 */
export function evaluateKytRiskPolicy(
  raw: unknown,
  providerName = 'kyt_policy_engine',
): KytScreeningEvaluation {
  const evaluatedAtIso = new Date().toISOString();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_MALFORMED_RESPONSE'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso,
    };
  }

  const record = raw as KytProviderRawResponse;
  const screeningId = typeof record.screeningId === 'string' && record.screeningId.trim()
    ? record.screeningId.trim().slice(0, 128)
    : null;
  const hasProvidedScore = record.riskScore !== undefined && record.riskScore !== null;
  const riskScore =
    typeof record.riskScore === 'number' && Number.isFinite(record.riskScore) && record.riskScore >= 0 && record.riskScore <= 100
      ? record.riskScore
      : null;
  const hasMalformedScore = hasProvidedScore && riskScore === null;
  const riskLevel = typeof record.riskLevel === 'string' ? record.riskLevel.trim().toLowerCase() : '';
  const sanctioned = record.sanctioned === true;
  const categories = Array.isArray(record.categories)
    ? record.categories
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().toLowerCase())
    : [];

  if (!screeningId || (!riskLevel && riskScore === null)) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_INCOMPLETE_EVIDENCE'],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  if (
    sanctioned ||
    riskLevel === 'severe' ||
    riskLevel === 'critical' ||
    categories.some((category) => SANCTIONS_CATEGORIES.has(category)) ||
    (riskScore !== null && riskScore >= 90)
  ) {
    return {
      decision: 'REJECTED',
      reasonCodes: sanctioned ? ['SANCTIONS_MATCH'] : ['SEVERE_ILLICIT_EXPOSURE'],
      screeningId,
      riskScore,
      providerName,
      evaluatedAtIso,
    };
  }

  if (hasMalformedScore) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_MALFORMED_RISK_SCORE'],
      screeningId,
      riskScore: null,
      providerName,
      evaluatedAtIso,
    };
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

  return {
    decision: 'SCREENING_UNAVAILABLE',
    reasonCodes: ['KYT_UNRECOGNIZED_RISK_LEVEL'],
    screeningId,
    riskScore,
    providerName,
    evaluatedAtIso,
  };
}

/**
 * External HTTP KYT vendor adapter (fail closed on timeout, missing capability, or invalid data).
 */
export async function screenOnchainOperation(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  const providerName = env.KYT_PROVIDER_NAME?.trim() || 'unconfigured_kyt_provider';

  if (!isProductionCapabilityReleased('onchainScreening', env)) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['ONCHAIN_SCREENING_RELEASE_DISABLED'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  const endpointRaw = env.KYT_SCREENING_API_URL?.trim() || '';
  const apiKey = env.KYT_SCREENING_API_KEY?.trim() || '';
  if (!endpointRaw || !apiKey) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_CREDENTIALS_MISSING'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  let endpoint: URL;
  try {
    endpoint = new URL(endpointRaw);
  } catch {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_ENDPOINT_INVALID'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_INSECURE_ENDPOINT'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  if (!request.address?.trim() || !Number.isFinite(request.amountUsd) || request.amountUsd < 0) {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_INVALID_REQUEST'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }

  const payload = JSON.stringify({
    direction: request.direction,
    asset: request.asset,
    networkCode: request.networkCode,
    address: request.address.trim(),
    txHash: request.txHash?.trim() || null,
    amountUsd: request.amountUsd,
    userId: request.userId,
  });

  const timestamp = String(Math.floor(Date.now() / 1000));
  const requestSignature = createHmac('sha256', apiKey)
    .update(`${timestamp}.${payload}`)
    .digest('hex');

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'X-Wayones-Kyt-Timestamp': timestamp,
        'X-Wayones-Kyt-Signature': requestSignature,
      },
      body: payload,
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      return {
        decision: 'SCREENING_UNAVAILABLE',
        reasonCodes: [`KYT_HTTP_ERROR_${response.status}`],
        screeningId: null,
        riskScore: null,
        providerName,
        evaluatedAtIso: new Date().toISOString(),
      };
    }

    const body = await response.json();
    return evaluateKytRiskPolicy(body, providerName);
  } catch {
    return {
      decision: 'SCREENING_UNAVAILABLE',
      reasonCodes: ['KYT_TIMEOUT_OR_NETWORK_ERROR'],
      screeningId: null,
      riskScore: null,
      providerName,
      evaluatedAtIso: new Date().toISOString(),
    };
  }
}
