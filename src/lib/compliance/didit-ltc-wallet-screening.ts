import 'server-only';
import { createHash } from 'node:crypto';

export type DiditWalletDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
export type DiditLtcWalletEvaluation = {
  decision: DiditWalletDecision;
  outcome: 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';
  providerName: 'didit';
  rawResponseSha256: string | null;
  screeningReference: string | null;
  walletAddress: string;
  blockchain: 'LTC';
  riskScore: number | null;
  severity: 'UNKNOWN' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  sanctionsHit: boolean | null;
  reasonCodes: string[];
  evaluatedAtIso: string;
};

export type DiditLtcWalletRequest = {
  walletAddress: string;
  direction?: 'inbound' | 'outbound' | 'deposit' | 'withdrawal';
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validLtcAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const address = value.trim();
  if (address.length < 26 || address.length > 90 || /\s/.test(address)) return false;
  if (/^ltc1/i.test(address)) return /^ltc1[ac-hj-np-z02-9]+$/i.test(address);
  return /^[LM3][1-9A-HJ-NP-Za-km-z]+$/.test(address);
}

function walletAddressMatches(actual: string, expected: string): boolean {
  const left = actual.trim(); const right = expected.trim();
  return /^ltc1/i.test(right) ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function unavailable(walletAddress: string, reason: string): DiditLtcWalletEvaluation {
  return {
    decision: 'SCREENING_UNAVAILABLE', outcome: 'UNAVAILABLE', providerName: 'didit',
    rawResponseSha256: null, screeningReference: null, walletAddress, blockchain: 'LTC', riskScore: null,
    severity: 'UNKNOWN', sanctionsHit: null,
    reasonCodes: [reason], evaluatedAtIso: new Date().toISOString(),
  };
}

export function buildDiditLtcWalletPayload(request: DiditLtcWalletRequest) {
  if (!validLtcAddress(request.walletAddress)) throw new Error('DIDIT_KYT_INVALID_LTC_WALLET_ADDRESS');
  const direction = request.direction;
  if (direction && !['inbound', 'outbound', 'deposit', 'withdrawal'].includes(direction)) {
    throw new Error('DIDIT_KYT_INVALID_WALLET_DIRECTION');
  }
  return {
    wallet_address: request.walletAddress.trim(),
    blockchain: 'LTC',
    ...(direction ? { direction: direction === 'deposit' ? 'inbound' : direction === 'withdrawal' ? 'outbound' : direction } : {}),
  };
}

export function evaluateDiditLtcWalletResponse(raw: unknown, expectedAddress: string): DiditLtcWalletEvaluation {
  const responseHash = isRecord(raw) ? createHash('sha256').update(JSON.stringify(raw)).digest('hex') : null;
  const fail = (reason: string) => ({ ...unavailable(expectedAddress, reason), rawResponseSha256: responseHash });
  if (!validLtcAddress(expectedAddress)) return fail('DIDIT_KYT_INVALID_LTC_WALLET_ADDRESS');
  if (!isRecord(raw)) return fail('DIDIT_KYT_WALLET_MALFORMED_RESPONSE');
  if (typeof raw.uuid !== 'string' || !raw.uuid.trim() || raw.uuid.length > 128) return fail('DIDIT_KYT_WALLET_SCREENING_REFERENCE_MISSING');
  if (String(raw.screening_type ?? '').toUpperCase() !== 'WALLET_SCREENING') return fail('DIDIT_KYT_WALLET_SCREENING_TYPE_MISMATCH');
  if (String(raw.status ?? '').toUpperCase() !== 'SCREENED') return fail('DIDIT_KYT_WALLET_SCREENING_NOT_COMPLETE');
  if (typeof raw.wallet_address !== 'string' || !walletAddressMatches(raw.wallet_address, expectedAddress)) {
    return fail('DIDIT_KYT_WALLET_ADDRESS_MISMATCH');
  }
  if (String(raw.blockchain ?? '').trim().toUpperCase() !== 'LTC') return fail('DIDIT_KYT_WALLET_CHAIN_MISMATCH');
  if (typeof raw.risk_score !== 'number' || !Number.isInteger(raw.risk_score) || raw.risk_score < 0 || raw.risk_score > 100) {
    return fail('DIDIT_KYT_WALLET_RISK_SCORE_INVALID');
  }
  if (typeof raw.sanctions_hit !== 'boolean') return fail('DIDIT_KYT_WALLET_SANCTIONS_RESULT_MISSING');
  const severity = String(raw.severity ?? '').toUpperCase() as DiditLtcWalletEvaluation['severity'];
  if (!['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(severity)) {
    return fail('DIDIT_KYT_WALLET_SEVERITY_INVALID');
  }
  const expectedSeverity = raw.risk_score < 10 ? 'UNKNOWN'
    : raw.risk_score < 40 ? 'LOW'
      : raw.risk_score < 70 ? 'MEDIUM'
        : raw.risk_score < 90 ? 'HIGH' : 'CRITICAL';
  if (severity !== expectedSeverity) return fail('DIDIT_KYT_WALLET_SEVERITY_SCORE_MISMATCH');

  let decision: DiditWalletDecision = 'APPROVED';
  const reasons: string[] = [];
  if (severity === 'UNKNOWN') { decision = 'MANUAL_REVIEW'; reasons.push('DIDIT_KYT_WALLET_SEVERITY_UNKNOWN'); }
  if (raw.sanctions_hit) { decision = 'REJECTED'; reasons.push('DIDIT_KYT_WALLET_SANCTIONS_MATCH'); }
  if (severity === 'CRITICAL' || raw.risk_score >= 90) { decision = 'REJECTED'; reasons.push('DIDIT_KYT_WALLET_CRITICAL_RISK'); }
  else if (severity === 'HIGH' || severity === 'MEDIUM' || raw.risk_score >= 25) {
    if (decision !== 'REJECTED') decision = 'MANUAL_REVIEW';
    reasons.push('DIDIT_KYT_WALLET_ELEVATED_RISK');
  }
  if (reasons.length === 0) reasons.push('DIDIT_KYT_WALLET_CLEAR');
  return {
    decision,
    outcome: decision === 'APPROVED' ? 'APPROVED' : decision === 'MANUAL_REVIEW' ? 'REVIEW' : 'BLOCKED',
    providerName: 'didit',
    rawResponseSha256: responseHash,
    screeningReference: typeof raw.uuid === 'string' ? raw.uuid.slice(0, 128) : null,
    walletAddress: expectedAddress.trim(), blockchain: 'LTC', riskScore: raw.risk_score,
    severity, sanctionsHit: raw.sanctions_hit,
    reasonCodes: reasons, evaluatedAtIso: new Date().toISOString(),
  };
}

/** Billable provider call. Call only for a verified counterparty address and never log credentials/raw payloads. */
export async function screenDiditLtcWallet(
  request: DiditLtcWalletRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<DiditLtcWalletEvaluation> {
  const address = typeof request.walletAddress === 'string' ? request.walletAddress.trim() : '';
  const apiKey = env.DIDIT_API_KEY?.trim();
  if (!apiKey || apiKey.length < 16 || /\s/.test(apiKey)) return unavailable(address, 'DIDIT_KYT_API_KEY_MISSING_OR_INVALID');
  if (env.DIDIT_ENVIRONMENT?.trim().toLowerCase() !== 'live') return unavailable(address, 'DIDIT_KYT_LIVE_ENVIRONMENT_REQUIRED');
  let body: ReturnType<typeof buildDiditLtcWalletPayload>;
  try { body = buildDiditLtcWalletPayload(request); }
  catch (error) { return unavailable(address, error instanceof Error ? error.message : 'DIDIT_KYT_INVALID_WALLET_REQUEST'); }
  let response: Response;
  try {
    response = await fetchImpl('https://verification.didit.me/v3/wallet-screening/', {
      method: 'POST', headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(12_000), cache: 'no-store',
    });
  } catch { return unavailable(address, 'DIDIT_KYT_WALLET_PROVIDER_REQUEST_FAILED'); }
  if (!response.ok) return unavailable(address, response.status === 409 ? 'DIDIT_KYT_WALLET_PROVIDER_NOT_CONFIGURED' : response.status === 429 ? 'DIDIT_KYT_WALLET_RATE_LIMITED' : 'DIDIT_KYT_WALLET_PROVIDER_HTTP_ERROR');
  let payload: unknown;
  try { payload = await response.json(); }
  catch { return unavailable(address, 'DIDIT_KYT_WALLET_PROVIDER_INVALID_JSON'); }
  return evaluateDiditLtcWalletResponse(payload, request.walletAddress);
}
