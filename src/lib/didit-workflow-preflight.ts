import "server-only";

import type { DiditServerConfig } from "@/lib/didit-config";

export const DIDIT_MAX_SESSION_PRICE_USD = 0.7;

const WORKFLOW_LIST_LIMIT = 100;
const MAX_WORKFLOW_PAGES = 5;
const WORKFLOW_PREFLIGHT_CACHE_TTL_MS = 30_000;
const MAX_WORKFLOW_RESPONSE_BYTES = 128 * 1024;

const FEATURE_RESPONSE_KEYS: Record<string, string> = {
  OCR: "id_verifications",
  LIVENESS: "liveness_checks",
  FACE_MATCH: "face_matches",
  AML: "aml_screenings",
  IP_ANALYSIS: "ip_analyses",
  DATABASE_VALIDATION: "database_validations",
  DOCUMENT_AUTHENTICITY: "document_authenticity",
  DEVICE_RISK: "device_risk",
};

const COMMON_RESPONSE_FIELDS = new Set([
  "status",
  "warnings",
  "node_id",
  "is_nfc_skipped",
  "skip_reason",
]);

const ALLOWED_IDENTITY_FIELDS = new Set([
  ...COMMON_RESPONSE_FIELDS,
  "full_name",
  "first_name",
  "last_name",
  "date_of_birth",
  "dob",
  "birth_date",
  "document_number",
  "id_number",
  "documentNumber",
  "issuing_country",
  "nationality",
  "country",
]);

type JsonRecord = Record<string, unknown>;

export type DiditWorkflowPreflightCode =
  | "DIDIT_WORKFLOW_SETTINGS_UUID_MISSING"
  | "DIDIT_WORKFLOW_API_BASE_URL_UNTRUSTED"
  | "DIDIT_WORKFLOW_LOOKUP_FAILED"
  | "DIDIT_WORKFLOW_LIST_INCOMPLETE"
  | "DIDIT_WORKFLOW_NOT_PUBLISHED"
  | "DIDIT_WORKFLOW_VERSION_MISMATCH"
  | "DIDIT_WORKFLOW_RESPONSE_INVALID"
  | "DIDIT_WORKFLOW_PRICE_UNAVAILABLE"
  | "DIDIT_WORKFLOW_PRICE_LIMIT_EXCEEDED"
  | "DIDIT_WORKFLOW_WHITE_LABEL_DISABLED_REQUIRED"
  | "DIDIT_WORKFLOW_ONGOING_MONITORING_DISABLED_REQUIRED"
  | "DIDIT_WORKFLOW_FEATURES_UNAVAILABLE"
  | "DIDIT_WORKFLOW_FEATURE_UNSUPPORTED"
  | "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTES_NOT_MINIMIZED"
  | "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTE_NOT_ALLOWED"
  | "DIDIT_WORKFLOW_REQUIRED_RESPONSE_ATTRIBUTE_MISSING"
  | "DIDIT_WORKFLOW_READY";

export type DiditWorkflowPreflightResult = {
  ready: boolean;
  code: DiditWorkflowPreflightCode;
  version?: number;
  priceUsd?: number;
  maxPriceUsd?: number;
  settingsUuid?: string;
};

type FetchLike = typeof fetch;

const preflightCache = new Map<
  string,
  { expiresAt: number; result: DiditWorkflowPreflightResult }
>();

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function asFiniteNumber(value: unknown): number | null {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function normalizeFeatures(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value.map((entry) => {
        if (typeof entry === "string") return entry;
        if (isRecord(entry)) {
          return asNonEmptyString(entry.feature) ?? asNonEmptyString(entry.type) ?? "";
        }
        return "";
      })
    : typeof value === "string"
      ? value.split(/[+,]/)
      : [];

  return [...new Set(values.map((entry) => entry.trim().toUpperCase()).filter(Boolean))];
}

function responseAttributesAreMinimal(
  featuresValue: unknown,
  responseAttributesValue: unknown,
): DiditWorkflowPreflightCode | null {
  const features = normalizeFeatures(featuresValue);
  if (features.length === 0) return "DIDIT_WORKFLOW_FEATURES_UNAVAILABLE";

  if (!isRecord(responseAttributesValue)) {
    return "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTES_NOT_MINIMIZED";
  }

  const expectedKeys = new Set<string>();
  for (const feature of features) {
    const responseKey = FEATURE_RESPONSE_KEYS[feature];
    if (!responseKey) return "DIDIT_WORKFLOW_FEATURE_UNSUPPORTED";
    expectedKeys.add(responseKey);

    const configuredFields = responseAttributesValue[responseKey];
    if (!Array.isArray(configuredFields)) {
      return "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTES_NOT_MINIMIZED";
    }

    const fields = configuredFields.filter(
      (field): field is string => typeof field === "string",
    );
    if (fields.length !== configuredFields.length) {
      return "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTES_NOT_MINIMIZED";
    }

    const allowedFields =
      responseKey === "id_verifications"
        ? ALLOWED_IDENTITY_FIELDS
        : COMMON_RESPONSE_FIELDS;

    if (fields.some((field) => !allowedFields.has(field))) {
      return "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTE_NOT_ALLOWED";
    }

    if (responseKey === "id_verifications") {
      const hasName =
        fields.includes("full_name") ||
        (fields.includes("first_name") && fields.includes("last_name"));
      const hasDateOfBirth = ["date_of_birth", "dob", "birth_date"].some((field) =>
        fields.includes(field),
      );
      const hasDocumentNumber = [
        "document_number",
        "id_number",
        "documentNumber",
      ].some((field) => fields.includes(field));

      if (!hasName || !hasDateOfBirth || !hasDocumentNumber) {
        return "DIDIT_WORKFLOW_REQUIRED_RESPONSE_ATTRIBUTE_MISSING";
      }
    }
  }

  for (const key of Object.keys(responseAttributesValue)) {
    if (!expectedKeys.has(key)) {
      return "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTE_NOT_ALLOWED";
    }
  }

  return null;
}

async function readBoundedJson(
  response: Response,
): Promise<JsonRecord | null> {
  try {
    const text = await response.text();
    if (text.length === 0 || text.length > MAX_WORKFLOW_RESPONSE_BYTES) {
      return null;
    }
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function fetchDiditJson(
  fetcher: FetchLike,
  url: URL,
  apiKey: string,
): Promise<JsonRecord | null> {
  const response = await fetcher(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "x-api-key": apiKey,
    },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });

  if (!response.ok) return null;
  return readBoundedJson(response);
}

async function computePreflight(
  config: DiditServerConfig,
  fetcher: FetchLike,
): Promise<DiditWorkflowPreflightResult> {
  const settingsUuid = asNonEmptyString(config.workflowSettingsUuid);
  if (!settingsUuid) {
    return { ready: false, code: "DIDIT_WORKFLOW_SETTINGS_UUID_MISSING" };
  }

  let baseUrl: URL;
  try {
    baseUrl = new URL(config.apiBaseUrl);
  } catch {
    return { ready: false, code: "DIDIT_WORKFLOW_API_BASE_URL_UNTRUSTED" };
  }

  if (
    baseUrl.protocol !== "https:" ||
    baseUrl.hostname !== "verification.didit.me" ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.port ||
    (baseUrl.pathname !== "/v3" && baseUrl.pathname !== "/v3/") ||
    !config.apiKey.trim()
  ) {
    return { ready: false, code: "DIDIT_WORKFLOW_API_BASE_URL_UNTRUSTED" };
  }

  baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/, "")}/`;
  baseUrl.search = "";
  baseUrl.hash = "";

  const versions: JsonRecord[] = [];
  let expectedCount: number | null = null;

  for (let page = 0; page < MAX_WORKFLOW_PAGES; page += 1) {
    const listUrl = new URL(
      `workflows/?limit=${WORKFLOW_LIST_LIMIT}&offset=${page * WORKFLOW_LIST_LIMIT}`,
      baseUrl,
    );
    let list: JsonRecord | null;
    try {
      list = await fetchDiditJson(fetcher, listUrl, config.apiKey);
    } catch {
      return { ready: false, code: "DIDIT_WORKFLOW_LOOKUP_FAILED" };
    }

    if (!list) return { ready: false, code: "DIDIT_WORKFLOW_LOOKUP_FAILED" };

    const rows = Array.isArray(list.results) ? list.results : [];
    versions.push(...rows.filter(isRecord));

    const count = asFiniteNumber(list.count);
    if (count !== null) expectedCount = count;

    const hasNext = Boolean(list.next);
    if (!hasNext && (expectedCount === null || versions.length >= expectedCount || rows.length < WORKFLOW_LIST_LIMIT)) {
      break;
    }

    if (page === MAX_WORKFLOW_PAGES - 1) {
      return { ready: false, code: "DIDIT_WORKFLOW_LIST_INCOMPLETE" };
    }
  }

  const publishedVersions = versions
    .filter((item) => {
      return (
        item.workflow_id === config.workflowId &&
        asNonEmptyString(item.status)?.toLowerCase() === "published"
      );
    })
    .map((item) => ({
      item,
      version: asFiniteNumber(item.version),
      uuid:
        asNonEmptyString(item.settings_uuid) ??
        asNonEmptyString(item.uuid),
    }))
    .filter(
      (entry): entry is { item: JsonRecord; version: number; uuid: string } =>
        entry.version !== null && entry.uuid !== null,
    )
    .sort((a, b) => b.version - a.version);

  const latestPublished = publishedVersions[0];
  if (!latestPublished) {
    return { ready: false, code: "DIDIT_WORKFLOW_NOT_PUBLISHED" };
  }

  if (latestPublished.uuid !== settingsUuid) {
    return {
      ready: false,
      code: "DIDIT_WORKFLOW_VERSION_MISMATCH",
      version: latestPublished.version,
      settingsUuid: latestPublished.uuid,
    };
  }

  const detailUrl = new URL(
    `workflows/${encodeURIComponent(settingsUuid)}/`,
    baseUrl,
  );
  let workflow: JsonRecord | null;
  try {
    workflow = await fetchDiditJson(fetcher, detailUrl, config.apiKey);
  } catch {
    return { ready: false, code: "DIDIT_WORKFLOW_LOOKUP_FAILED" };
  }

  if (!workflow) {
    return { ready: false, code: "DIDIT_WORKFLOW_LOOKUP_FAILED" };
  }

  const detailUuid =
    asNonEmptyString(workflow.settings_uuid) ??
    asNonEmptyString(workflow.uuid);

  const version = asFiniteNumber(workflow.version);
  if (
    workflow.workflow_id !== config.workflowId ||
    detailUuid !== settingsUuid ||
    version === null ||
    asNonEmptyString(workflow.status)?.toLowerCase() !== "published"
  ) {
    return { ready: false, code: "DIDIT_WORKFLOW_RESPONSE_INVALID" };
  }

  const priceUsd = asFiniteNumber(workflow.total_price);
  const maxPriceUsd = asFiniteNumber(workflow.max_price ?? workflow.total_price);
  if (priceUsd === null || maxPriceUsd === null) {
    return {
      ready: false,
      code: "DIDIT_WORKFLOW_PRICE_UNAVAILABLE",
      version,
      settingsUuid,
    };
  }

  if (
    priceUsd > DIDIT_MAX_SESSION_PRICE_USD ||
    maxPriceUsd > DIDIT_MAX_SESSION_PRICE_USD
  ) {
    return {
      ready: false,
      code: "DIDIT_WORKFLOW_PRICE_LIMIT_EXCEEDED",
      version,
      priceUsd,
      maxPriceUsd,
      settingsUuid,
    };
  }

  if (workflow.is_white_label_enabled !== false) {
    return {
      ready: false,
      code: "DIDIT_WORKFLOW_WHITE_LABEL_DISABLED_REQUIRED",
      version,
      priceUsd,
      maxPriceUsd,
      settingsUuid,
    };
  }

  if (workflow.is_aml_ongoing_monitoring_enabled !== false) {
    return {
      ready: false,
      code: "DIDIT_WORKFLOW_ONGOING_MONITORING_DISABLED_REQUIRED",
      version,
      priceUsd,
      maxPriceUsd,
      settingsUuid,
    };
  }

  const responseAttributeError = responseAttributesAreMinimal(
    workflow.features,
    workflow.response_attributes,
  );
  if (responseAttributeError) {
    return {
      ready: false,
      code: responseAttributeError,
      version,
      priceUsd,
      maxPriceUsd,
      settingsUuid,
    };
  }

  return {
    ready: true,
    code: "DIDIT_WORKFLOW_READY",
    version,
    priceUsd,
    maxPriceUsd,
    settingsUuid,
  };
}

export async function getDiditWorkflowPreflight(
  config: DiditServerConfig,
  options: { fetcher?: FetchLike; cache?: boolean } = {},
): Promise<DiditWorkflowPreflightResult> {
  const fetcher = options.fetcher ?? fetch;
  const cacheEnabled = options.cache !== false;
  const cacheKey = [
    config.applicationId,
    config.workflowId,
    config.workflowSettingsUuid ?? "",
  ].join(":");

  if (cacheEnabled) {
    const cached = preflightCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.result;
  }

  const result = await computePreflight(config, fetcher);
  if (cacheEnabled) {
    preflightCache.set(cacheKey, {
      expiresAt: Date.now() + WORKFLOW_PREFLIGHT_CACHE_TTL_MS,
      result,
    });
  }
  return result;
}

export function clearDiditWorkflowPreflightCacheForTests(): void {
  preflightCache.clear();
}
