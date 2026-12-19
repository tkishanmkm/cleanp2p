import { createHash } from 'node:crypto';

type Direction = 'deposit' | 'withdrawal';
type NetworkCode = 'BTC' | 'LTC' | 'ETH' | 'ERC20' | 'BEP20' | 'BSC' | 'TRC20' | 'TRON';
type Asset = 'BTC' | 'LTC' | 'ETH' | 'BNB' | 'TRX' | 'USDT';
type TxChain = 'bitcoin' | 'ethereum' | 'bsc' | 'tron';

export interface PublicAmlTransactionHistoryInput {
  direction: Direction;
  networkCode: NetworkCode;
  asset: Asset;
  txHash: string;
  blockNumber: number;
  blockHash?: string | null;
  focusAddress: string;
  counterpartyAddresses?: string[];
  tokenContract?: string | null;
}

export interface PublicAmlTransactionHistoryResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown> | null;
  rawText: string;
  errorCode?: string;
  retryAfterSeconds: number | null;
  deprecatedHeader: boolean;
  sunsetHeader: string | null;
}

const PUBLICAML_HOST = 'intelapi.publicaml.org';
const HISTORY_URL = 'https://intelapi.publicaml.org/v1/address-transactions';
const ENRICH_URL = 'https://intelapi.publicaml.org/v2/enrich';
const MAX_PARTICIPANTS = 100;
const HISTORY_PAGE_SIZE = 100;
const MAX_HISTORY_PAGES = 10;
const MAX_HISTORY_ROWS = HISTORY_PAGE_SIZE * MAX_HISTORY_PAGES;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeHash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/^0x/, '');
  return normalized.length >= 32 && normalized.length <= 128 && /^[a-f0-9]+$/.test(normalized)
    ? normalized
    : null;
}

function chainForNetwork(networkCode: NetworkCode): { address: string; transaction: TxChain } | null {
  switch (networkCode) {
    case 'BTC': return { address: 'BTC', transaction: 'bitcoin' };
    case 'ETH':
    case 'ERC20': return { address: 'ETH', transaction: 'ethereum' };
    case 'BEP20':
    case 'BSC': return { address: 'BSC', transaction: 'bsc' };
    case 'TRC20':
    case 'TRON': return { address: 'TRON', transaction: 'tron' };
    case 'LTC':
    default: return null;
  }
}

function addressEquals(chain: TxChain, a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  return chain === 'ethereum' || chain === 'bsc'
    ? a.trim().toLowerCase() === b.trim().toLowerCase()
    : a.trim() === b.trim();
}

function validScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function parseRetryAfter(headers: Headers): number | null {
  const raw = headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(86_400, Math.ceil(seconds));
  const dateMs = Date.parse(raw);
  return Number.isFinite(dateMs) ? Math.max(0, Math.min(86_400, Math.ceil((dateMs - Date.now()) / 1000))) : null;
}

function failure(
  errorCode: string,
  status = 0,
  retryAfterSeconds: number | null = null,
  deprecatedHeader = false,
  sunsetHeader: string | null = null,
): PublicAmlTransactionHistoryResult {
  return {
    ok: false,
    status,
    body: null,
    rawText: '',
    errorCode,
    retryAfterSeconds,
    deprecatedHeader,
    sunsetHeader,
  };
}

async function postJson(
  url: string,
  payload: Record<string, unknown>,
  apiKey: string | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: true; body: Record<string, unknown>; rawText: string; status: number; deprecatedHeader: boolean; sunsetHeader: string | null } |
  { ok: false; status: number; errorCode: string; retryAfterSeconds: number | null; deprecatedHeader: boolean; sunsetHeader: string | null }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, status: 0, errorCode: 'KYT_PUBLICAML_ENDPOINT_INVALID', retryAfterSeconds: null, deprecatedHeader: false, sunsetHeader: null };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== PUBLICAML_HOST || parsed.username || parsed.password) {
    return { ok: false, status: 0, errorCode: 'KYT_PUBLICAML_ENDPOINT_NOT_ALLOWED', retryAfterSeconds: null, deprecatedHeader: false, sunsetHeader: null };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers['X-API-Key'] = apiKey;

  try {
    const response = await fetchImpl(parsed, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
      redirect: 'error',
    });
    const deprecatedHeader = response.headers.get('deprecation')?.trim().toLowerCase() === 'true';
    const sunsetHeader = response.headers.get('sunset')?.trim() || null;
    // PublicAML marks its still-listed /v1 history endpoint as deprecated and recommends v2,
    // but currently publishes no Sunset date or equivalent v2 history endpoint. Preserve this
    // evidence for manual review only; the aggregator will never auto-approve it.
    if (sunsetHeader) {
      return { ok: false, status: response.status, errorCode: 'KYT_PROVIDER_ENDPOINT_SUNSET', retryAfterSeconds: null, deprecatedHeader, sunsetHeader };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        errorCode: response.status === 429 ? 'KYT_RATE_LIMITED_429' : `KYT_HTTP_ERROR_${response.status}`,
        retryAfterSeconds: response.status === 429 ? parseRetryAfter(response.headers) : null,
        deprecatedHeader: false,
        sunsetHeader,
      };
    }
    const rawText = await response.text();
    let value: unknown;
    try {
      value = JSON.parse(rawText);
    } catch {
      return { ok: false, status: response.status, errorCode: 'KYT_MALFORMED_JSON_BODY', retryAfterSeconds: null, deprecatedHeader: false, sunsetHeader };
    }
    if (!isRecord(value)) {
      return { ok: false, status: response.status, errorCode: 'KYT_MALFORMED_JSON_BODY', retryAfterSeconds: null, deprecatedHeader: false, sunsetHeader };
    }
    return { ok: true, body: value, rawText, status: response.status, deprecatedHeader, sunsetHeader };
  } catch {
    return { ok: false, status: 0, errorCode: 'KYT_TIMEOUT_OR_NETWORK_ERROR', retryAfterSeconds: null, deprecatedHeader: false, sunsetHeader: null };
  }
}

function fieldString(record: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function addAddress(target: Set<string>, value: unknown, txHash: string): void {
  if (typeof value !== 'string') return;
  const address = value.trim();
  if (!address || normalizeHash(address) === txHash) return;
  target.add(address);
}

function riskCategoryIsSanctioned(value: unknown): boolean {
  return typeof value === 'string' &&
    ['sanction', 'sanctions', 'ofac', 'terrorism', 'terrorist_financing', 'csam', 'stolen_funds', 'ransomware'].includes(value.toLowerCase());
}

function scoreLevel(score: number): string {
  if (score >= 90) return 'critical';
  if (score >= 70) return 'high';
  if (score >= 25) return 'medium';
  return 'low';
}

function normalizeEntityAddress(entity: Record<string, unknown>): string | null {
  return typeof entity.wallet_address === 'string' && entity.wallet_address.trim()
    ? entity.wallet_address.trim()
    : null;
}

/**
 * Builds a transaction-specific risk signal from the currently published PublicAML history and
 * address-enrichment contracts. The history feed is cursor-paged (100 rows per page) until the
 * target transaction's contiguous transfer group is complete, with a strict ten-page cap.
 * Deprecation markers are preserved for the caller to demote to manual review; Sunset responses,
 * incomplete pages, unknown participants, feed degradation and identity mismatches fail closed.
 */
export async function screenPublicAmlTransactionHistory(
  input: PublicAmlTransactionHistoryInput,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<PublicAmlTransactionHistoryResult> {
  const chains = chainForNetwork(input.networkCode);
  const hash = normalizeHash(input.txHash);
  if (!chains) return failure('KYT_PROVIDER_UNSUPPORTED_NETWORK');
  if (!hash || !input.focusAddress?.trim() || input.focusAddress.length > 256) {
    return failure('KYT_TRANSACTION_INVALID_REQUEST');
  }
  if (!Number.isSafeInteger(input.blockNumber) || input.blockNumber <= 0) {
    return failure('KYT_TRANSACTION_BLOCK_NUMBER_REQUIRED');
  }

  const apiKey = env.KYT_SCREENING_API_KEY?.trim() || undefined;
  const allMatchingRows: Array<Record<string, unknown>> = [];
  const historyRequestIds: string[] = [];
  const historyPageBodies: Record<string, unknown>[] = [];
  const seenCursors = new Set<string>();
  let historyDeprecated = false;
  let historySunset: string | null = null;
  let historyStatus = 0;
  let sameHashOtherBlock = false;
  let historyComplete = false;
  let cursor: string | undefined;

  for (let pageIndex = 0; pageIndex < MAX_HISTORY_PAGES; pageIndex += 1) {
    const history = await postJson(
      HISTORY_URL,
      {
        address: input.focusAddress.trim(),
        chain: chains.address,
        direction: 'both',
        limit: HISTORY_PAGE_SIZE,
        include: ['counterparty_labels'],
        ...(cursor ? { cursor } : {}),
      },
      apiKey,
      fetchImpl,
      timeoutMs,
    );
    if (!history.ok) {
      return failure(
        history.errorCode,
        history.status,
        history.retryAfterSeconds,
        history.deprecatedHeader || historyDeprecated,
        history.sunsetHeader || historySunset,
      );
    }

    historyStatus = history.status;
    historyPageBodies.push(history.body);
    historyDeprecated ||= history.deprecatedHeader;
    historySunset ||= history.sunsetHeader;
    if (
      history.body.degraded === true ||
      (isRecord(history.body.degraded) && Object.values(history.body.degraded).some(Boolean)) ||
      (Array.isArray(history.body.warnings) && history.body.warnings.length > 0) ||
      typeof history.body.address !== 'string' ||
      !addressEquals(chains.transaction, history.body.address, input.focusAddress.trim()) ||
      typeof history.body.chain !== 'string' ||
      history.body.chain.toUpperCase() !== chains.address
    ) {
      return failure('KYT_TRANSACTION_HISTORY_IDENTITY_MISMATCH', history.status, null, historyDeprecated, historySunset);
    }

    if (typeof history.body.has_more !== 'boolean') {
      return failure('KYT_TRANSACTION_HISTORY_PAGINATION_MALFORMED', history.status, null, historyDeprecated, historySunset);
    }
    const rows = Array.isArray(history.body.transactions)
      ? history.body.transactions.filter(isRecord)
      : [];
    if (rows.length === 0) {
      return failure('KYT_TRANSACTION_HISTORY_EMPTY_OR_PARTIAL', history.status, null, historyDeprecated, historySunset);
    }
    if (rows.length > HISTORY_PAGE_SIZE + 2) {
      return failure('KYT_TRANSACTION_HISTORY_ROW_LIMIT_EXCEEDED', history.status, null, historyDeprecated, historySunset);
    }

    const matchesOnPage = rows.filter((row) =>
      normalizeHash(row.tx_hash) === hash && Number(row.block_number) === input.blockNumber,
    );
    for (const row of rows) {
      if (normalizeHash(row.tx_hash) === hash && Number(row.block_number) !== input.blockNumber) {
        sameHashOtherBlock = true;
      }
    }
    allMatchingRows.push(...matchesOnPage);
    if (typeof history.body.request_id === 'string' && history.body.request_id.trim()) {
      historyRequestIds.push(history.body.request_id.trim().slice(0, 48));
    }

    const historyCoverage = isRecord(history.body.coverage) ? history.body.coverage : null;
    if (
      (historyCoverage && typeof historyCoverage.status === 'string' && historyCoverage.status !== 'complete') ||
      (historyCoverage && Array.isArray(historyCoverage.gaps) && historyCoverage.gaps.length > 0)
    ) {
      return failure('KYT_TRANSACTION_HISTORY_PARTIAL', history.status, null, historyDeprecated, historySunset);
    }

    if (matchesOnPage.length === 0 && allMatchingRows.length > 0) {
      // The next cursor page begins with an older transaction, so the target
      // transaction's transfer group ended at the prior page boundary.
      historyComplete = true;
      break;
    }
    const lastRowHash = normalizeHash(rows[rows.length - 1]?.tx_hash);
    const targetAtPageBoundary = matchesOnPage.length > 0 && lastRowHash === hash;
    if (matchesOnPage.length > 0 && !targetAtPageBoundary) {
      // Provider history is newest-first and transaction rows are contiguous.
      // Once the page ends on a different transaction, this transaction's transfer set is closed.
      historyComplete = true;
      break;
    }
    if (!history.body.has_more) {
      if (matchesOnPage.length > 0) historyComplete = true;
      else historyComplete = true;
      break;
    }

    const nextCursor = typeof history.body.next_cursor === 'string' ? history.body.next_cursor.trim() : '';
    if (!nextCursor || seenCursors.has(nextCursor)) {
      return failure('KYT_TRANSACTION_HISTORY_PAGINATION_INCOMPLETE', history.status, null, historyDeprecated, historySunset);
    }
    seenCursors.add(nextCursor);

    // If the target's final row is exactly at the page boundary, read the next page
    // to ensure that every transfer in this transaction is captured before enrichment.
    cursor = nextCursor;
  }

  if (!historyComplete) {
    return failure('KYT_TRANSACTION_HISTORY_PAGE_LIMIT_EXCEEDED', historyStatus, null, historyDeprecated, historySunset);
  }
  if (allMatchingRows.length === 0) {
    return failure(
      sameHashOtherBlock ? 'KYT_TRANSACTION_BLOCK_MISMATCH' : 'KYT_TRANSACTION_NOT_FOUND_IN_ADDRESS_HISTORY',
      historyStatus,
      null,
      historyDeprecated,
      historySunset,
    );
  }
  if (allMatchingRows.length > MAX_HISTORY_ROWS) {
    return failure('KYT_TRANSACTION_HISTORY_ROW_LIMIT_EXCEEDED', historyStatus, null, historyDeprecated, historySunset);
  }
  const matchingRows = allMatchingRows;

  const participants = new Set<string>();
  addAddress(participants, input.focusAddress, hash);
  const transfers: Array<Record<string, unknown>> = [];
  let focusDirectionMatched = false;
  let matchingTokenTransfer = !input.tokenContract;

  for (const row of matchingRows) {
    const fromAddress = fieldString(row, 'from_address', 'from', 'sender');
    const toAddress = fieldString(row, 'to_address', 'to', 'recipient');
    const counterparty = fieldString(row, 'counterparty');
    addAddress(participants, fromAddress, hash);
    addAddress(participants, toAddress, hash);
    addAddress(participants, counterparty, hash);

    if (Array.isArray(row.counterparties)) {
      for (const item of row.counterparties) {
        if (isRecord(item)) addAddress(participants, fieldString(item, 'address', 'wallet_address', 'counterparty'), hash);
        else addAddress(participants, item, hash);
      }
    }
    if (Array.isArray(row.counterparty_labels)) {
      for (const item of row.counterparty_labels) {
        if (isRecord(item)) addAddress(participants, item.address, hash);
      }
    }

    const direction = typeof row.direction === 'string' ? row.direction.toLowerCase() : '';
    const isIncoming = addressEquals(chains.transaction, toAddress, input.focusAddress);
    const isOutgoing = addressEquals(chains.transaction, fromAddress, input.focusAddress);
    const hasExplicitEndpoints = Boolean(fromAddress || toAddress);
    if (input.direction === 'deposit'
      ? (hasExplicitEndpoints ? isIncoming : direction === 'in')
      : (hasExplicitEndpoints ? isOutgoing : direction === 'out')) {
      focusDirectionMatched = true;
    }
    if (input.blockHash) {
      const providerBlockHash = fieldString(row, 'block_hash', 'blockHash');
      if (providerBlockHash && providerBlockHash.toLowerCase() !== input.blockHash.toLowerCase()) {
        return failure('KYT_TRANSACTION_BLOCK_HASH_MISMATCH', historyStatus);
      }
    }

    let tokenContract: string | null = null;
    for (const key of ['token_contract', 'token_address', 'asset_contract']) {
      if (typeof row[key] === 'string') {
        tokenContract = String(row[key]).trim();
        break;
      }
    }
    if (input.tokenContract) {
      const expected = chains.transaction === 'ethereum' || chains.transaction === 'bsc'
        ? input.tokenContract.trim().toLowerCase()
        : input.tokenContract.trim();
      const actual = tokenContract
        ? (chains.transaction === 'ethereum' || chains.transaction === 'bsc' ? tokenContract.toLowerCase() : tokenContract)
        : null;
      if (actual === expected) matchingTokenTransfer = true;
    }

    let normalizedFrom = fromAddress;
    let normalizedTo = toAddress;
    if (!normalizedFrom || !normalizedTo) {
      if (counterparty && direction === 'in') {
        normalizedFrom = counterparty;
        normalizedTo = input.focusAddress.trim();
      } else if (counterparty && direction === 'out') {
        normalizedFrom = input.focusAddress.trim();
        normalizedTo = counterparty;
      }
    }
    if (normalizedFrom && normalizedTo) {
      transfers.push({
        from_address: normalizedFrom,
        to_address: normalizedTo,
        block_number: Number(row.block_number),
        ...(tokenContract ? { token_contract: tokenContract } : {}),
      });
    }
  }

  if (!focusDirectionMatched || transfers.length === 0) {
    return failure('KYT_TRANSACTION_FOCUS_TRANSFER_MISMATCH', historyStatus);
  }
  if (!matchingTokenTransfer) {
    return failure('KYT_TRANSACTION_TOKEN_CONTRACT_MISMATCH', historyStatus);
  }

  const expectedCounterparties = Array.from(new Set(
    (input.counterpartyAddresses ?? [])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter((value) => value && !addressEquals(chains.transaction, value, input.focusAddress)),
  ));
  for (const expected of expectedCounterparties) {
    if (![...participants].some((actual) => addressEquals(chains.transaction, actual, expected))) {
      return failure('KYT_TRANSACTION_EXPECTED_COUNTERPARTY_MISSING', historyStatus);
    }
  }

  const participantAddresses = Array.from(participants);
  if (participantAddresses.length < 2 || participantAddresses.length > MAX_PARTICIPANTS) {
    return failure('KYT_TRANSACTION_PARTICIPANT_SET_INVALID', historyStatus);
  }

  const enrichment = await postJson(
    ENRICH_URL,
    {
      addresses: participantAddresses.map((wallet_address) => ({
        wallet_address,
        chain: chains.address,
      })),
      include: ['risk', 'axes'],
    },
    apiKey,
    fetchImpl,
    timeoutMs,
  );
  if (!enrichment.ok) {
    return failure(enrichment.errorCode, enrichment.status, enrichment.retryAfterSeconds, enrichment.deprecatedHeader, enrichment.sunsetHeader);
  }
  if (
    enrichment.body.maintenance && isRecord(enrichment.body.maintenance) &&
      enrichment.body.maintenance.active === true ||
    enrichment.body.degraded === true ||
    (isRecord(enrichment.body.degraded) && Object.values(enrichment.body.degraded).some(Boolean)) ||
    (Array.isArray(enrichment.body.warnings) && enrichment.body.warnings.length > 0)
  ) {
    return failure('KYT_TRANSACTION_ENRICHMENT_DEGRADED', enrichment.status);
  }

  const notFound = Array.isArray(enrichment.body.not_found) ? enrichment.body.not_found : [];
  if (notFound.length > 0) return failure('KYT_TRANSACTION_PARTICIPANT_NOT_FOUND', enrichment.status);
  const entities = Array.isArray(enrichment.body.entities)
    ? enrichment.body.entities.filter(isRecord)
    : [];
  const assessed: Array<{
    address: string;
    score: number;
    level: string;
    sanctioned: boolean;
    riskReview: boolean;
  }> = [];

  for (const address of participantAddresses) {
    const entity = entities.find((candidate) => {
      const foundAddress = normalizeEntityAddress(candidate);
      return foundAddress !== null && addressEquals(chains.transaction, foundAddress, address) &&
        typeof candidate.chain === 'string' && candidate.chain.toUpperCase() === chains.address;
    });
    if (!entity || !isRecord(entity.risk) || !validScore(entity.risk.score) || entity.risk.scored === false) {
      return failure('KYT_TRANSACTION_PARTICIPANT_UNSCORABLE', enrichment.status);
    }
    const level = typeof entity.risk.level === 'string' ? entity.risk.level.toLowerCase() : '';
    if (!['critical', 'high', 'medium', 'low', 'none'].includes(level)) {
      return failure('KYT_TRANSACTION_PARTICIPANT_UNKNOWN_RISK_LEVEL', enrichment.status);
    }
    const axes = isRecord(entity.axes) ? entity.axes : {};
    const legal = isRecord(axes.legal_status) ? axes.legal_status : null;
    const legalCategory = typeof legal?.category === 'string' ? legal.category.toLowerCase() : '';
    const assetControl = isRecord(axes.asset_control) ? axes.asset_control : null;
    const assetControlCategory = typeof assetControl?.category === 'string' ? assetControl.category.toLowerCase() : '';
    const breakdown = isRecord(entity.risk.breakdown) ? entity.risk.breakdown : {};
    const propagated = Array.isArray(breakdown.propagated_sources) ? breakdown.propagated_sources : [];
    const propagatedSanction = propagated.some((source) =>
      isRecord(source) && riskCategoryIsSanctioned(source.category),
    );
    const frozenDirect = isRecord(breakdown.frozen_direct) ? breakdown.frozen_direct : null;
    const issuers = [
      ...(Array.isArray(assetControl?.issuers) ? assetControl.issuers : []),
      ...(Array.isArray(frozenDirect?.issuers) ? frozenDirect.issuers : []),
    ].filter((value): value is string => typeof value === 'string').map((value) => value.toLowerCase());
    const frozenTokens = [
      ...(Array.isArray(assetControl?.assets) ? assetControl.assets : []),
      ...(Array.isArray(frozenDirect?.tokens) ? frozenDirect.tokens : []),
    ].filter((value): value is string => typeof value === 'string').map((value) => value.toUpperCase());
    const freezeSignal = assetControlCategory === 'issuer-freeze' || Boolean(frozenDirect);
    const issuerFreezeMatchesAsset = input.asset === 'USDT' &&
      (issuers.includes('tether') || frozenTokens.includes('USDT'));
    const otherFreezeNeedsReview = freezeSignal && !issuerFreezeMatchesAsset;
    const business = isRecord(axes.business) ? axes.business : null;
    const actor = isRecord(axes.actor) ? axes.actor : null;
    const businessCategory = typeof business?.category === 'string' ? business.category.toLowerCase() : '';
    const actorCategory = typeof actor?.category === 'string' ? actor.category.toLowerCase() : '';
    const riskyIdentity = ['mixer', 'tumbler', 'darknet_market', 'fraud', 'scam', 'phishing', 'hack', 'ransomware', 'illicit_actor']
      .includes(businessCategory) || ['hacker', 'scammer', 'ransomware_operator', 'illicit_actor']
      .includes(actorCategory);
    assessed.push({
      address,
      score: entity.risk.score,
      level,
      sanctioned: riskCategoryIsSanctioned(legalCategory) || propagatedSanction || issuerFreezeMatchesAsset,
      riskReview: otherFreezeNeedsReview || riskyIdentity,
    });
  }

  const maxScore = Math.max(...assessed.map((item) => item.score));
  const hasSanctions = assessed.some((item) => item.sanctioned);
  const hasReviewSignal = assessed.some((item) => item.riskReview);
  const decision = hasSanctions || maxScore >= 90
    ? 'block'
    : hasReviewSignal || maxScore >= 25 || assessed.some((item) => item.level === 'high' || item.level === 'medium')
      ? 'review'
      : 'allow';
  const riskLevel = hasSanctions ? 'critical' : scoreLevel(maxScore);
  const riskList = assessed
    .filter((item) => item.sanctioned || item.riskReview || item.score >= 25 || item.level === 'high' || item.level === 'medium' || item.level === 'critical')
    .filter((item) => !addressEquals(chains.transaction, item.address, input.focusAddress));

  const riskyInbound = input.direction === 'deposit'
    ? riskList.map((item) => ({ address: item.address, risk_score: item.score, risk_level: item.level, sanctioned: item.sanctioned, side: 'sender' }))
    : [];
  const riskyOutbound = input.direction === 'withdrawal'
    ? riskList.map((item) => ({ address: item.address, risk_score: item.score, risk_level: item.level, sanctioned: item.sanctioned, side: 'recipient' }))
    : [];

  const requestId = [...historyRequestIds, enrichment.body.request_id]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().slice(0, 48))
    .join(':')
    .slice(0, 128);
  const body: Record<string, unknown> = {
    found: true,
    tx_hash: input.txHash.trim(),
    chain: chains.transaction,
    block_number: input.blockNumber,
    request_id: requestId || undefined,
    risk: {
      decision,
      risk_level: riskLevel,
      tx_risk_score: maxScore,
      focus: {
        address: input.focusAddress.trim(),
        inbound_counterparties: input.direction === 'deposit' ? Math.max(0, participantAddresses.length - 1) : 0,
        outbound_counterparties: input.direction === 'withdrawal' ? Math.max(0, participantAddresses.length - 1) : 0,
        risky_inbound: riskyInbound,
        risky_outbound: riskyOutbound,
      },
    },
    participants: assessed.map((item) => ({
      address: item.address,
      aml_score: item.score,
      risk_level: item.level,
      sanctioned: item.sanctioned,
      issuer_frozen_or_risky_identity: item.riskReview,
    })),
    transfers,
  };
  const rawText = JSON.stringify({ addressHistoryPages: historyPageBodies, participantEnrichment: enrichment.body });
  const rawResponseSha256 = createHash('sha256').update(rawText).digest('hex');
  body.raw_response_sha256 = rawResponseSha256;

  return {
    ok: true,
    status: 200,
    body,
    rawText,
    retryAfterSeconds: null,
    deprecatedHeader: historyDeprecated || enrichment.deprecatedHeader,
    sunsetHeader: historySunset || enrichment.sunsetHeader,
  };
}
