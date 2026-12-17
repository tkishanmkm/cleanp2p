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
  /** Set only when the exact on-chain transaction must also be screened. */
  transactionFocusAddress?: string;
  /** Verified chain block containing txHash; sent to providers that require it. */
  blockNumber?: number;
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
  transactionScreeningReference?: string | null;
  transactionRiskScore?: number | null;
  transactionRiskLevel?: string | null;
  transactionDecision?: string | null;
  transactionBlockNumber?: number | null;
  transactionFocusAddress?: string | null;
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
 * Transaction-hash KYT using PublicAML's still-supported /v1/tx-enrich contract.
 * PublicAML currently marks this endpoint deprecated, but returns no sunset date.
 * Missing, mismatched, partial or unscored responses fail closed.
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
      return fail(response.status === 429
        ? 'KYT_TRANSACTION_RATE_LIMITED'
        : 'KYT_TRANSACTION_HTTP_ERROR_' + response.status);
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
    if (Array.isArray(body.warnings) && body.warnings.length > 0) {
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
    const matchingTransfer = body.transfers.some((item) => {
      if (!isRecord(item) || Number(item.block_number) !== input.blockNumber) return false;
      const isFocusTransfer = input.direction === 'deposit'
        ? walletMatches(chain, item.to_address, input.focusAddress.trim())
        : walletMatches(chain, item.from_address, input.focusAddress.trim());
      if (!isFocusTransfer) return false;
      // For inbound deposits, require the indexed transaction's sender to be
      // in the exact independently verified and address-screened source set.
      if (input.direction === 'deposit' && counterpartyAddresses.length > 0) {
        return counterpartyAddresses.some((source) => walletMatches(chain, item.from_address, source));
      }
      return true;
    });
    if (!matchingTransfer) return fail('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH');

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
 * require credentials; an X-API-Key removes the anonymous IP limit, subject to
 * any quota assigned to that provider-issued key. This screens the supplied
 * wallet address, not the transaction hash itself.
 */
async function screenPublicAmlAddresses(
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


/**
 * Screens the counterparty address set first. Deposits that provide the exact
 * verified receiving wallet, transaction hash and block must also pass the
 * transaction-level provider check before they can be credited.
 */
export async function screenOnchainOperation(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  const addressResult = await screenPublicAmlAddresses(request, env, fetchImpl);
  if (!request.transactionFocusAddress) return addressResult;
  if (addressResult.decision !== 'APPROVED') return addressResult;

  const transactionResult = await screenPublicAmlTransaction({
    direction: request.direction,
    networkCode: request.networkCode,
    txHash: request.txHash || '',
    blockNumber: request.blockNumber ?? Number.NaN,
    focusAddress: request.transactionFocusAddress,
    counterpartyAddresses: request.addresses?.length ? request.addresses : [request.address],
  }, env, fetchImpl);

  const priority: Record<KytRiskDecision, number> = {
    APPROVED: 0,
    MANUAL_REVIEW: 1,
    SCREENING_UNAVAILABLE: 2,
    REJECTED: 3,
  };
  const decision = priority[transactionResult.decision] > priority[addressResult.decision]
    ? transactionResult.decision
    : addressResult.decision;
  const scores = [addressResult.riskScore, transactionResult.riskScore]
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

  return {
    decision,
    reasonCodes: Array.from(new Set([...addressResult.reasonCodes, ...transactionResult.reasonCodes])),
    screeningId: addressResult.screeningId,
    riskScore: scores.length ? Math.max(...scores) : null,
    providerName: addressResult.providerName,
    evaluatedAtIso: new Date().toISOString(),
    transactionScreeningReference: transactionResult.transactionScreeningReference ?? transactionResult.screeningId,
    transactionRiskScore: transactionResult.transactionRiskScore ?? transactionResult.riskScore,
    transactionRiskLevel: transactionResult.transactionRiskLevel ?? null,
    transactionDecision: transactionResult.transactionDecision ?? null,
    transactionBlockNumber: transactionResult.transactionBlockNumber ?? null,
    transactionFocusAddress: transactionResult.transactionFocusAddress ?? request.transactionFocusAddress,
  };
}
