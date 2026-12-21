import { createHash } from 'node:crypto';
import type {
  KytScreeningEvaluation,
  KytScreeningRequest,
} from '@/lib/compliance/onchain-kyt-screening';

const PROVIDER_NAME = 'graphsense_litecoin_open_source';
const POLICY_VERSION = 'graphsense-ltc-review-only-2026-12-21';
const MAX_PARTICIPANTS = 20;
const MAX_TAG_PAGES_PER_ADDRESS = 8;
const MAX_TAGS_PER_ADDRESS = 800;
const PAGE_SIZE = 100;
const PROVIDER_TIMEOUT_MS = 10_000;
const EVIDENCE_TTL_MS = 15 * 60_000;

const RISK_CONCEPTS = new Set([
  'abuse', 'gray_usage', 'mixing', 'sexual_abuse', 'child_sexual_abuse',
  'violence', 'human_trafficking', 'murder', 'torture', 'scam',
  'financial_crime', 'investment_fraud', 'ponzi_scheme', 'pyramid_scheme',
  'money_laundering', 'extortion', 'sextortion', 'phishing', 'hacking',
  'service_hack', 'account_hack', 'exploit', 'data_breach',
  'social_engineering', 'malware', 'drugs', 'weapons', 'payment_card_fraud',
  'ransomware', 'sanction', 'counterfeit', 'extremism', 'terrorism',
  'terrorism_financing', 'mixing_service', 'coinjoin', 'black_list',
  'gov_black_list',
]);

const HIGH_SEVERITY_CONCEPTS = new Set([
  'sanction', 'terrorism', 'terrorism_financing', 'ransomware',
  'black_list', 'gov_black_list',
]);

interface GraphSenseTag {
  label?: unknown;
  tag_type?: unknown;
  currency?: unknown;
  category?: unknown;
  concepts?: unknown;
  source?: unknown;
  lastmod?: unknown;
  confidence_level?: unknown;
  inherited_from?: unknown;
}
interface GraphSenseTx {
  tx_hash?: unknown;
  height?: unknown;
  coinbase?: unknown;
  no_inputs?: unknown;
  no_outputs?: unknown;
  inputs?: unknown;
  outputs?: unknown;
}
interface GraphSenseTxValue { address?: unknown; }
interface GraphSenseTagsPage { address_tags?: unknown; next_page?: unknown; }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function unavailable(reason: string, retryAfterSeconds: number | null = null): KytScreeningEvaluation {
  const now = new Date();
  return {
    decision: 'SCREENING_UNAVAILABLE',
    outcome: 'UNAVAILABLE',
    policyVersion: POLICY_VERSION,
    retryAfterSeconds,
    reasonCodes: [reason],
    warnings: [],
    partialEvidence: true,
    screeningId: null,
    riskScore: null,
    providerName: PROVIDER_NAME,
    evaluatedAtIso: now.toISOString(),
    transactionScreeningReference: null,
    transactionRiskScore: null,
    transactionRiskLevel: null,
    transactionDecision: 'UNAVAILABLE',
    transactionBlockNumber: null,
    transactionFocusAddress: null,
  };
}
function retryAfterSeconds(response: Response): number | null {
  const raw = response.headers.get('retry-after');
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(3600, Math.ceil(seconds));
  const dateMs = Date.parse(raw);
  return Number.isFinite(dateMs)
    ? Math.max(0, Math.min(3600, Math.ceil((dateMs - Date.now()) / 1000)))
    : null;
}
function normalizeAddress(value: string): string { return value.trim(); }
function hashEvidence(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function makeApiUrl(base: URL, pathname: string, query?: Record<string, string>): URL {
  const url = new URL(base.toString());
  const prefix = url.pathname.replace(/\/+$/, '');
  url.pathname = prefix + pathname;
  if (query) for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}
async function getJson(
  url: URL,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; body: unknown } | { ok: false; reason: string; retryAfterSeconds?: number | null }> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: apiKey },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    return { ok: false, reason: 'GRAPHSENSE_NETWORK_OR_TIMEOUT' };
  }
  if (response.status === 404) return { ok: false, reason: 'GRAPHSENSE_RECORD_NOT_FOUND' };
  if (response.status === 401 || response.status === 403) {
    return { ok: false, reason: 'GRAPHSENSE_AUTHENTICATION_FAILED' };
  }
  if (response.status === 429) {
    return { ok: false, reason: 'GRAPHSENSE_RATE_LIMITED', retryAfterSeconds: retryAfterSeconds(response) };
  }
  if (!response.ok) return { ok: false, reason: 'GRAPHSENSE_PROVIDER_HTTP_ERROR' };
  try {
    return { ok: true, body: await response.json() };
  } catch {
    return { ok: false, reason: 'GRAPHSENSE_MALFORMED_JSON' };
  }
}
async function fetchAllAddressTags(
  base: URL,
  apiKey: string,
  address: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; tags: GraphSenseTag[] } | { ok: false; reason: string; retryAfterSeconds?: number | null }> {
  let page: string | undefined;
  const seenCursors = new Set<string>();
  const tags: GraphSenseTag[] = [];
  for (let pageNumber = 0; pageNumber < MAX_TAG_PAGES_PER_ADDRESS; pageNumber += 1) {
    const query: Record<string, string> = { pagesize: String(PAGE_SIZE) };
    if (page) query.page = page;
    const url = makeApiUrl(base, '/ltc/addresses/' + encodeURIComponent(address) + '/tags', query);
    const result = await getJson(url, apiKey, fetchImpl);
    if (!result.ok) return { ok: false, reason: result.reason, retryAfterSeconds: result.retryAfterSeconds };
    if (!isRecord(result.body) || !Array.isArray((result.body as GraphSenseTagsPage).address_tags)) {
      return { ok: false, reason: 'GRAPHSENSE_TAG_PAGE_INCOMPLETE' };
    }
    for (const item of (result.body as GraphSenseTagsPage).address_tags as unknown[]) {
      if (!isRecord(item)) return { ok: false, reason: 'GRAPHSENSE_TAG_RECORD_MALFORMED' };
      tags.push(item as GraphSenseTag);
      if (tags.length > MAX_TAGS_PER_ADDRESS) return { ok: false, reason: 'GRAPHSENSE_TAG_LIMIT_EXCEEDED' };
    }
    const next = (result.body as GraphSenseTagsPage).next_page;
    if (next === null || next === undefined || next === '') return { ok: true, tags };
    if (typeof next !== 'string' || next.length > 2048 || seenCursors.has(next)) {
      return { ok: false, reason: 'GRAPHSENSE_TAG_PAGINATION_INVALID' };
    }
    seenCursors.add(next);
    page = next;
  }
  return { ok: false, reason: 'GRAPHSENSE_TAG_PAGINATION_TRUNCATED' };
}
function extractIoAddresses(tx: GraphSenseTx): { ok: true; addresses: string[] } | { ok: false; reason: string } {
  if (
    !Array.isArray(tx.inputs) || !Array.isArray(tx.outputs) ||
    !Number.isSafeInteger(tx.no_inputs) || !Number.isSafeInteger(tx.no_outputs) ||
    tx.no_inputs !== tx.inputs.length || tx.no_outputs !== tx.outputs.length ||
    tx.outputs.length === 0
  ) return { ok: false, reason: 'GRAPHSENSE_TRANSACTION_IO_INCOMPLETE' };

  const addresses = new Set<string>();
  const collect = (values: unknown[], isInput: boolean): boolean => {
    for (const value of values) {
      if (!isRecord(value)) return false;
      const valueAddresses = (value as GraphSenseTxValue).address;
      if (!Array.isArray(valueAddresses)) return false;
      if (valueAddresses.length === 0) {
        if (isInput && tx.coinbase === true) continue;
        return false;
      }
      for (const address of valueAddresses) {
        if (typeof address !== 'string' || address.trim().length === 0) return false;
        addresses.add(normalizeAddress(address));
      }
    }
    return true;
  };
  if (!collect(tx.inputs, true) || !collect(tx.outputs, false)) {
    return { ok: false, reason: 'GRAPHSENSE_TRANSACTION_PARTICIPANTS_INCOMPLETE' };
  }
  if (addresses.size === 0 || addresses.size > MAX_PARTICIPANTS) {
    return { ok: false, reason: 'GRAPHSENSE_TRANSACTION_PARTICIPANT_LIMIT' };
  }
  return { ok: true, addresses: [...addresses] };
}
function getTagConcepts(tag: GraphSenseTag): string[] {
  if (!Array.isArray(tag.concepts)) return [];
  return tag.concepts.filter((value): value is string =>
    typeof value === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(value));
}
function getConfidence(tag: GraphSenseTag): number | null {
  if (typeof tag.confidence_level !== 'number' || !Number.isFinite(tag.confidence_level) ||
      tag.confidence_level < 0 || tag.confidence_level > 100) return null;
  return tag.confidence_level;
}
function sourceHost(tag: GraphSenseTag): string | null {
  if (typeof tag.source !== 'string' || tag.source.length > 2048) return null;
  try {
    const source = new URL(tag.source);
    return source.protocol === 'https:' || source.protocol === 'http:' ? source.hostname.toLowerCase() : null;
  } catch { return null; }
}

/**
 * Review-only Litecoin evidence adapter. GraphSense attribution is valuable
 * evidence, but an empty tag set is not proof that funds are clean.
 */
export async function screenLitecoinWithGraphSense(
  request: KytScreeningRequest,
  env: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<KytScreeningEvaluation> {
  if (
    request.asset !== 'LTC' || request.networkCode !== 'LTC' ||
    !request.address?.trim() || !Number.isFinite(request.amountUsd) || request.amountUsd < 0
  ) return unavailable('GRAPHSENSE_LTC_INVALID_REQUEST');

  const endpoint = env.KYT_GRAPHSENSE_API_URL?.trim() || '';
  const apiKey = env.KYT_GRAPHSENSE_API_KEY?.trim() || '';
  if (!endpoint || !apiKey) return unavailable('GRAPHSENSE_LTC_PROVIDER_NOT_CONFIGURED');

  let base: URL;
  try { base = new URL(endpoint); } catch { return unavailable('GRAPHSENSE_LTC_ENDPOINT_INVALID'); }
  if (
    (env.NODE_ENV === 'production' && base.protocol !== 'https:') ||
    (base.protocol !== 'https:' && base.protocol !== 'http:') ||
    base.username || base.password || base.search || base.hash
  ) return unavailable('GRAPHSENSE_LTC_ENDPOINT_MUST_BE_SECURE');

  const txHash = request.txHash?.trim().toLowerCase() || '';
  if (!/^[a-f0-9]{64}$/.test(txHash) ||
      !Number.isSafeInteger(request.blockNumber) || (request.blockNumber ?? -1) < 0) {
    return unavailable('GRAPHSENSE_LTC_TRANSACTION_AND_BLOCK_REQUIRED');
  }

  const txUrl = makeApiUrl(base, '/ltc/txs/' + encodeURIComponent(txHash), {
    include_io: 'true',
    include_nonstandard_io: 'true',
    include_io_index: 'true',
  });
  const txResult = await getJson(txUrl, apiKey, fetchImpl);
  if (!txResult.ok) return unavailable(txResult.reason, txResult.retryAfterSeconds ?? null);
  if (!isRecord(txResult.body)) return unavailable('GRAPHSENSE_LTC_TRANSACTION_RESPONSE_MALFORMED');

  const tx = txResult.body as GraphSenseTx;
  if (typeof tx.tx_hash !== 'string' || tx.tx_hash.trim().toLowerCase() !== txHash ||
      tx.height !== request.blockNumber) {
    return unavailable('GRAPHSENSE_LTC_TRANSACTION_IDENTITY_MISMATCH');
  }
  const io = extractIoAddresses(tx);
  if (!io.ok) return unavailable(io.reason);

  const requiredAddresses = new Set<string>([
    normalizeAddress(request.address),
    ...(request.addresses ?? []).map(normalizeAddress),
    ...(request.transactionFocusAddress ? [normalizeAddress(request.transactionFocusAddress)] : []),
  ]);
  if ([...requiredAddresses].some((address) => !io.addresses.includes(address))) {
    return unavailable('GRAPHSENSE_LTC_REQUEST_ADDRESS_NOT_IN_TRANSACTION');
  }

  const evidenceByAddress: Array<{ address: string; tags: GraphSenseTag[] }> = [];
  for (let index = 0; index < io.addresses.length; index += 4) {
    const batch = io.addresses.slice(index, index + 4);
    const results = await Promise.all(batch.map((address) =>
      fetchAllAddressTags(base, apiKey, address, fetchImpl)));
    for (let resultIndex = 0; resultIndex < results.length; resultIndex += 1) {
      const result = results[resultIndex];
      if (!result.ok) return unavailable(result.reason, result.retryAfterSeconds ?? null);
      evidenceByAddress.push({ address: batch[resultIndex], tags: result.tags });
    }
  }

  const observedTags = evidenceByAddress.flatMap((entry) =>
    entry.tags.map((tag) => ({ address: entry.address, tag })));
  const incompleteTagEvidence = observedTags.some(({ tag }) =>
    !Array.isArray(tag.concepts) ||
    typeof tag.tag_type !== 'string' ||
    !tag.tag_type.trim() ||
    getConfidence(tag) === null ||
    sourceHost(tag) === null ||
    (tag.currency !== undefined && tag.currency !== null &&
      (typeof tag.currency !== 'string' || tag.currency.toUpperCase() !== 'LTC')));

  const riskEvidence = observedTags.flatMap(({ address, tag }) => {
    if (
      tag.tag_type === 'mention' ||
      typeof tag.tag_type !== 'string' ||
      !tag.tag_type.trim() ||
      getConfidence(tag) === null ||
      sourceHost(tag) === null ||
      (tag.currency !== undefined && tag.currency !== null &&
        (typeof tag.currency !== 'string' || tag.currency.toUpperCase() !== 'LTC'))
    ) return [];
    const concepts = getTagConcepts(tag).filter((concept) => RISK_CONCEPTS.has(concept));
    if (!concepts.length) return [];
    return [{
      address,
      concepts,
      confidence: getConfidence(tag),
      tagType: typeof tag.tag_type === 'string' ? tag.tag_type : null,
      sourceHost: sourceHost(tag),
      label: typeof tag.label === 'string' ? tag.label.slice(0, 120) : null,
      inheritedFrom: typeof tag.inherited_from === 'string' ? tag.inherited_from : null,
    }];
  });

  const hardRisk = riskEvidence.filter((entry) =>
    (entry.confidence ?? 0) >= 80 &&
    entry.concepts.some((concept) => HIGH_SEVERITY_CONCEPTS.has(concept)));
  const evidenceDigest = hashEvidence({
    txHash,
    blockNumber: request.blockNumber,
    riskEvidence,
    observedTagCount: observedTags.length,
  });
  const now = new Date();
  const expiresAtIso = new Date(now.getTime() + EVIDENCE_TTL_MS).toISOString();
  const common = {
    policyVersion: POLICY_VERSION,
    providerContractVersion: 'GraphSense REST API tag and UTXO transaction contract',
    providerName: PROVIDER_NAME,
    evaluatedAtIso: now.toISOString(),
    expiresAtIso,
    screeningId: evidenceDigest.slice(0, 64),
    riskScore: null,
    transactionScreeningReference: txHash,
    transactionRiskScore: null,
    transactionRiskLevel: riskEvidence.length ? 'elevated' : 'unknown',
    transactionBlockNumber: request.blockNumber,
    transactionFocusAddress: request.transactionFocusAddress ?? request.address,
    rawResponseSha256: evidenceDigest,
    participantAddresses: io.addresses,
    sanitizedEvidence: {
      chain: 'LTC',
      transactionHashVerified: true,
      blockNumberVerified: true,
      participantsScanned: evidenceByAddress.length,
      addressesWithTags: evidenceByAddress.filter((entry) => entry.tags.length > 0).length,
      observedTagCount: observedTags.length,
      incompleteTagEvidence,
      riskTagCount: riskEvidence.length,
      riskConcepts: [...new Set(riskEvidence.flatMap((entry) => entry.concepts))].sort(),
      highSeverityTagCount: hardRisk.length,
      riskTags: riskEvidence.slice(0, 100),
      evidenceDigest,
    },
  };

  if (hardRisk.length > 0) {
    return {
      ...common,
      decision: 'REJECTED',
      outcome: 'BLOCKED',
      reasonCodes: ['GRAPHSENSE_LTC_HIGH_CONFIDENCE_SANCTIONS_OR_SEVERE_RISK_TAG'],
      warnings: ['GraphSense attribution is an intelligence signal; confirm adverse matches against authoritative source records before final disposition.'],
      partialEvidence: incompleteTagEvidence,
      transactionDecision: 'BLOCKED',
    };
  }
  return {
    ...common,
    decision: 'MANUAL_REVIEW',
    outcome: 'REVIEW',
    reasonCodes: riskEvidence.length > 0
      ? ['GRAPHSENSE_LTC_RISK_TAG_REQUIRES_COMPLIANCE_REVIEW']
      : ['GRAPHSENSE_LTC_NO_RISK_TAG_IS_NOT_A_CLEAN_KYT_VERDICT'],
    warnings: [
      'GraphSense public TagPacks are not a guaranteed complete sanctions or illicit-address universe.',
      'Litecoin cannot be auto-approved by this adapter; a separately validated commercial or authoritative screening source is required for clearance.',
    ],
    partialEvidence: incompleteTagEvidence || riskEvidence.length === 0,
    transactionDecision: 'REVIEW',
  };
}
