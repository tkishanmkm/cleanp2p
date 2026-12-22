import 'server-only';
import { createHash } from 'node:crypto';

export type DiditKytDecision = 'APPROVED' | 'MANUAL_REVIEW' | 'REJECTED' | 'SCREENING_UNAVAILABLE';
export type DiditKytTransactionDecision = 'allow' | 'review' | 'block';
export type DiditKytRiskLevel = 'low' | 'medium' | 'high' | 'critical' | 'none';
export type DiditKytEvaluation = {
  decision: DiditKytDecision;
  outcome: 'APPROVED' | 'REVIEW' | 'BLOCKED' | 'UNAVAILABLE';
  providerName: 'didit';
  rawResponseSha256: string | null;
  screeningId: string | null;
  transactionScreeningReference: string | null;
  transactionRiskScore: number | null;
  transactionRiskLevel: DiditKytRiskLevel | null;
  transactionDecision: DiditKytTransactionDecision | null;
  transactionBlockNumber: number | null;
  transactionFocusAddress: string | null;
  reasonCodes: string[];
  evaluatedAtIso: string;
};

export type DiditLtcTransactionRequest = {
  /** Stable internal transaction ID; reuse this exact value for retries. */
  transactionId: string;
  /** Persisted Didit UUID: retrieve the existing result instead of POSTing a duplicate. */
  existingScreeningId?: string | null;
  direction: 'deposit' | 'withdrawal';
  txHash: string;
  /** Canonical block facts must come from Wayones' own chain verifier. */
  blockNumber: number;
  focusAddress: string;
  userId: string;
  amountLtc: string;
  /** The Wayones-owned deposit address for deposits; recipient for withdrawals. */
  walletAddress: string;
};

type DiditTransactionExpectation = Pick<
  DiditLtcTransactionRequest,
  'transactionId' | 'direction' | 'txHash' | 'blockNumber' | 'focusAddress'
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizedHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hash = value.trim().toLowerCase().replace(/^0x/, '');
  return /^[a-f0-9]{64}$/.test(hash) ? hash : null;
}

function unavailable(reason: string, expected: DiditTransactionExpectation): DiditKytEvaluation {
  return {
    decision: 'SCREENING_UNAVAILABLE',
    outcome: 'UNAVAILABLE',
    providerName: 'didit',
    rawResponseSha256: null,
    screeningId: null,
    transactionScreeningReference: null,
    transactionRiskScore: null,
    transactionRiskLevel: null,
    transactionDecision: null,
    transactionBlockNumber: Number.isSafeInteger(expected.blockNumber) ? expected.blockNumber : null,
    transactionFocusAddress: expected.focusAddress || null,
    reasonCodes: [reason],
    evaluatedAtIso: new Date().toISOString(),
  };
}

function validAmount(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32) return false;
  const parts = value.split('.');
  if (parts.length > 2) return false;
  const whole = parts[0];
  const fraction = parts[1];
  if (!whole || (whole.length > 1 && whole[0] === '0')) return false;
  const isDigits = (part: string) => {
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code < 48 || code > 57) return false;
    }
    return part.length > 0;
  };
  if (!isDigits(whole)) return false;
  if (fraction !== undefined && (!isDigits(fraction) || fraction.length > 8)) return false;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0;
}

/** Construct the documented Didit post-transfer KYT payload. */
export function buildDiditLtcTransactionPayload(request: DiditLtcTransactionRequest) {
  if (!request.transactionId.trim() || request.transactionId.length > 128) {
    throw new Error('DIDIT_KYT_INVALID_TRANSACTION_ID');
  }
  if (!normalizedHash(request.txHash) || !validAmount(request.amountLtc)) {
    throw new Error('DIDIT_KYT_INVALID_CHAIN_TRANSACTION');
  }
  if (!request.userId.trim() || !request.walletAddress.trim() || !request.focusAddress.trim()) {
    throw new Error('DIDIT_KYT_MISSING_PARTICIPANT');
  }

  const transaction_details: Record<string, unknown> = {
    direction: request.direction === 'deposit' ? 'INBOUND' : 'OUTBOUND',
    amount: request.amountLtc,
    currency: 'LTC',
    currency_kind: 'crypto',
    crypto_params: { crypto_chain: 'LTC' },
    action_type: request.direction === 'deposit' ? 'deposit' : 'withdrawal',
    payment_reference_id: request.txHash.trim().toLowerCase(),
  };
  const walletParty = {
    method_type: 'crypto_wallet',
    account_id: request.walletAddress.trim(),
  };

  return {
    transaction_id: request.transactionId,
    transaction_category: 'finance',
    include_crypto_screening: true,
    transaction_details,
    subject: request.direction === 'deposit'
      ? { entity_type: 'individual', vendor_data: request.userId, payment_method: walletParty }
      : { entity_type: 'individual', vendor_data: request.userId },
    counterparty: request.direction === 'deposit'
      ? { entity_type: 'unhosted_wallet' }
      : { entity_type: 'unhosted_wallet', payment_method: walletParty },
  };
}

/**
 * Didit API response validator. APPROVED by the rules engine is not enough:
 * a unique completed TRANSACTION_SCREENING provider result must also exist.
 */
export function evaluateDiditLtcTransactionResponse(
  raw: unknown,
  expected: DiditTransactionExpectation,
): DiditKytEvaluation {
  const rawRecord = isRecord(raw) ? raw : null;
  const transactionReference = rawRecord && typeof rawRecord.uuid === 'string' && rawRecord.uuid.length <= 128
    ? rawRecord.uuid
    : null;
  const responseHash = rawRecord ? createHash('sha256').update(JSON.stringify(rawRecord)).digest('hex') : null;
  const fail = (reason: string): DiditKytEvaluation => ({
    ...unavailable(reason, expected),
    rawResponseSha256: responseHash,
    transactionScreeningReference: transactionReference,
  });
  const wantedHash = normalizedHash(expected.txHash);
  if (
    !expected.transactionId?.trim() ||
    !wantedHash ||
    !Number.isSafeInteger(expected.blockNumber) ||
    expected.blockNumber <= 0 ||
    !expected.focusAddress?.trim() ||
    expected.focusAddress.length > 256
  ) return fail('DIDIT_KYT_INVALID_EXPECTATION');

  if (!rawRecord) return fail('DIDIT_KYT_MALFORMED_RESPONSE');
  if (!transactionReference) return fail('DIDIT_KYT_TRANSACTION_REFERENCE_MISSING');
  if (rawRecord.environment !== undefined && rawRecord.environment !== 'live') return fail('DIDIT_KYT_NON_LIVE_RESULT');
  if (rawRecord.source !== undefined && rawRecord.source !== 'LIVE') return fail('DIDIT_KYT_NON_LIVE_SOURCE');
  if (rawRecord.txn_id !== expected.transactionId) return fail('DIDIT_KYT_TRANSACTION_ID_MISMATCH');
  if (String(rawRecord.currency ?? '').toUpperCase() !== 'LTC') return fail('DIDIT_KYT_NOT_LTC_CURRENCY');
  const wantedDirection = expected.direction === 'deposit' ? 'INBOUND' : 'OUTBOUND';
  if (String(rawRecord.direction ?? '').toUpperCase() !== wantedDirection) return fail('DIDIT_KYT_DIRECTION_MISMATCH');

  // The documented transaction response exposes payment methods separately
  // from request parties. Bind the response to the exact wallet being screened.
  const paymentMethods = Array.isArray(rawRecord.payment_methods) ? rawRecord.payment_methods : [];
  const focusAddress = expected.focusAddress.trim();
  // Both deposit and withdrawal post-transfer screening must be bound to
  // the destination side of the transfer, not merely any participant wallet.
  // Match Didit's documented response fields exactly.
  const hasExpectedWallet = paymentMethods.some((item) =>
    isRecord(item) &&
    String(item.role ?? '').toUpperCase() === 'DESTINATION' &&
    String(item.payment_method_type ?? '').toLowerCase() === 'crypto_wallet' &&
    typeof item.account_id === 'string' &&
    (/^ltc1/i.test(focusAddress)
      ? item.account_id.trim().toLowerCase() === focusAddress.toLowerCase()
      : item.account_id.trim() === focusAddress),
  );
  if (!hasExpectedWallet) return fail('DIDIT_KYT_FOCUS_WALLET_MISMATCH');

  const status = String(rawRecord.status ?? '').toUpperCase();
  if (status === 'DECLINED') {
    return { ...fail('DIDIT_KYT_TRANSACTION_DECLINED'), decision: 'REJECTED', outcome: 'BLOCKED', transactionDecision: 'block' };
  }
  if (status === 'IN_REVIEW' || status === 'AWAITING_USER') {
    return { ...fail('DIDIT_KYT_TRANSACTION_REQUIRES_REVIEW'), decision: 'MANUAL_REVIEW', outcome: 'REVIEW', transactionDecision: 'review' };
  }
  if (status !== 'APPROVED') return fail('DIDIT_KYT_UNKNOWN_TRANSACTION_STATUS');

  const customValues = isRecord(rawRecord.custom_values) ? rawRecord.custom_values : null;
  const amlStatus = String(customValues?.aml_screening_status ?? '').toUpperCase();
  if (amlStatus === 'PENDING') {
    return { ...fail('DIDIT_KYT_SCREENING_PENDING'), decision: 'MANUAL_REVIEW', outcome: 'REVIEW', transactionDecision: 'review' };
  }
  if (amlStatus !== 'COMPLETED') return fail('DIDIT_KYT_SCREENING_NOT_COMPLETED');

  if (!Array.isArray(rawRecord.provider_results)) return fail('DIDIT_KYT_PROVIDER_RESULTS_MISSING');
  const candidates = rawRecord.provider_results.filter((item) =>
    isRecord(item) && String(item.result_type ?? '').toUpperCase() === 'TRANSACTION_SCREENING',
  );
  if (candidates.length !== 1) return fail('DIDIT_KYT_TRANSACTION_SCREENING_NOT_UNIQUE');

  const result = candidates[0] as Record<string, unknown>;
  if (typeof result.uuid !== 'string' || !result.uuid.trim() || result.uuid.length > 128) return fail('DIDIT_KYT_PROVIDER_SCREENING_REFERENCE_MISSING');
  if (String(result.status ?? '').toUpperCase() !== 'SCREENED') return fail('DIDIT_KYT_PROVIDER_SCREENING_NOT_COMPLETE');
  if (!isRecord(result.payload)) return fail('DIDIT_KYT_PROVIDER_PAYLOAD_MISSING');
  const payload = result.payload;
  if (normalizedHash(payload.transaction_hash) !== wantedHash) return fail('DIDIT_KYT_PROVIDER_HASH_MISMATCH');
  if (String(payload.blockchain ?? '').trim().toUpperCase() !== 'LTC') return fail('DIDIT_KYT_PROVIDER_CHAIN_MISMATCH');
  if (typeof payload.sanctions_hit !== 'boolean') return fail('DIDIT_KYT_SANCTIONS_RESULT_MISSING');

  const score = result.score;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100) {
    return fail('DIDIT_KYT_PROVIDER_SCORE_MISSING_OR_INVALID');
  }
  const rawSeverity = String(result.severity ?? '').toUpperCase();
  const expectedSeverity = score < 10 ? 'UNKNOWN' : score < 40 ? 'LOW' : score < 70 ? 'MEDIUM' : score < 90 ? 'HIGH' : 'CRITICAL';
  if (rawSeverity !== expectedSeverity) return fail('DIDIT_KYT_PROVIDER_SEVERITY_SCORE_MISMATCH');

  const reasons: string[] = [];
  let decision: DiditKytDecision = 'APPROVED';
  if (rawSeverity === 'UNKNOWN') {
    decision = 'MANUAL_REVIEW';
    reasons.push('DIDIT_KYT_PROVIDER_SEVERITY_UNKNOWN');
  }
  if (payload.sanctions_hit === true) {
    decision = 'REJECTED';
    reasons.push('DIDIT_KYT_SANCTIONS_MATCH');
  }
  if (rawSeverity === 'CRITICAL' || score >= 90) {
    decision = 'REJECTED';
    reasons.push('DIDIT_KYT_CRITICAL_RISK');
  } else if (rawSeverity === 'HIGH' || rawSeverity === 'MEDIUM' || score >= 25) {
    if (decision !== 'REJECTED') decision = 'MANUAL_REVIEW';
    reasons.push('DIDIT_KYT_ELEVATED_RISK');
  }
  if (reasons.length === 0) reasons.push('DIDIT_KYT_CLEAR');
  const outcome = decision === 'APPROVED' ? 'APPROVED'
    : decision === 'MANUAL_REVIEW' ? 'REVIEW'
      : decision === 'REJECTED' ? 'BLOCKED' : 'UNAVAILABLE';

  return {
    decision,
    outcome,
    providerName: 'didit',
    rawResponseSha256: responseHash,
    screeningId: typeof result.uuid === 'string' ? result.uuid.slice(0, 128) : null,
    transactionScreeningReference: transactionReference,
    transactionRiskScore: score,
    transactionRiskLevel: rawSeverity === 'UNKNOWN' ? 'none' : rawSeverity.toLowerCase() as DiditKytRiskLevel,
    transactionDecision: decision === 'APPROVED' ? 'allow'
      : decision === 'MANUAL_REVIEW' ? 'review' : 'block',
    transactionBlockNumber: expected.blockNumber,
    transactionFocusAddress: focusAddress,
    reasonCodes: reasons,
    evaluatedAtIso: new Date().toISOString(),
  };
}

/** Server-side Didit transaction submission. A duplicate is not retried blindly. */
export async function screenDiditLtcTransaction(
  request: DiditLtcTransactionRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<DiditKytEvaluation> {
  const expectation: DiditTransactionExpectation = {
    transactionId: request.transactionId,
    direction: request.direction,
    txHash: request.txHash,
    blockNumber: request.blockNumber,
    focusAddress: request.focusAddress,
  };
  const apiKey = env.DIDIT_API_KEY?.trim();
  if (!apiKey || apiKey.length < 16 || /\s/.test(apiKey)) {
    return unavailable('DIDIT_KYT_API_KEY_MISSING_OR_INVALID', expectation);
  }
  if (env.DIDIT_ENVIRONMENT?.trim().toLowerCase() !== 'live') {
    return unavailable('DIDIT_KYT_LIVE_ENVIRONMENT_REQUIRED', expectation);
  }

  let body: ReturnType<typeof buildDiditLtcTransactionPayload>;
  try {
    body = buildDiditLtcTransactionPayload(request);
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : 'DIDIT_KYT_INVALID_REQUEST', expectation);
  }

  const existingId = request.existingScreeningId?.trim();
  let response: Response;
  try {
    response = await fetchImpl(
      existingId
        ? `https://verification.didit.me/v3/transactions/${encodeURIComponent(existingId)}/`
        : 'https://verification.didit.me/v3/transactions/',
      {
        method: existingId ? 'GET' : 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(!existingId ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(12_000),
        cache: 'no-store',
      },
    );
  } catch {
    return unavailable('DIDIT_KYT_PROVIDER_REQUEST_FAILED', expectation);
  }

  if (!response.ok) {
    // Do not blindly retry: Didit rejects duplicate transaction_id with 400/409.
    return unavailable(response.status === 400 || response.status === 409
      ? 'DIDIT_KYT_DUPLICATE_OR_INVALID_TRANSACTION_ID_RECONCILIATION_REQUIRED'
      : response.status === 429 ? 'DIDIT_KYT_RATE_LIMITED'
        : 'DIDIT_KYT_PROVIDER_HTTP_ERROR', expectation);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return unavailable('DIDIT_KYT_PROVIDER_INVALID_JSON', expectation);
  }
  if (existingId && (!isRecord(payload) || payload.uuid !== existingId)) {
    return unavailable('DIDIT_KYT_EXISTING_TRANSACTION_UUID_MISMATCH', expectation);
  }
  return evaluateDiditLtcTransactionResponse(payload, expectation);
}
