const DEFAULT_API_URL = "https://ijmulxqgbrrdpwiczeiq.supabase.co/functions/v1/kycaml-api";
const PORTAL_ORIGIN = "https://kycaml-admin-console.onrender.com";
const API_KEY_PATTERN = /^kycaml_live_[A-Za-z0-9_-]{30,}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DOCUMENT_TYPES = new Set(["national_id", "passport", "drivers_license", "residence_permit", "other"]);

export type KycamlReadinessStatus = {
  status: "not_configured" | "invalid_configuration" | "unavailable" | "credentials_missing" | "not_ready" | "ready";
  ready: boolean;
  api_url_configured: boolean;
  api_key_configured: boolean;
  upstream_reachable: boolean;
  automated_verification: string;
  approval_enabled: boolean;
  blockers: string[];
};

export type KycamlSessionInput = {
  external_case_id: string;
  external_user_ref: string;
  applicant_name: string;
  date_of_birth?: string | null;
  nationality?: string | null;
  document_country: string;
  document_type: string;
};

export type KycamlSessionOutput = {
  case_id: string;
  verification_url: string;
  expires_at: string;
};

export type KycamlCaseStatus = "verified" | "failed" | "pending" | "unable_to_verify";

export class KycamlClientError extends Error {
  readonly code: string;
  readonly httpStatus?: number;

  constructor(code: string, message: string, httpStatus?: number) {
    super(message);
    this.name = "KycamlClientError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

type ClientOptions = {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

function readConfig(env: Record<string, string | undefined>) {
  const rawUrl = env.KYCAML_API_URL?.trim() || "";
  const apiUrlConfigured = Boolean(rawUrl);
  const rawKey = env.KYCAML_API_KEY?.trim() || "";
  const apiKeyConfigured = API_KEY_PATTERN.test(rawKey);
  const url = new URL(rawUrl || DEFAULT_API_URL);

  // Restrict the server-side client to this project's HTTPS Edge Function.
  // This prevents a compromised environment value from turning the adapter into an SSRF proxy.
  if (
    url.protocol !== "https:" ||
    url.origin !== "https://ijmulxqgbrrdpwiczeiq.supabase.co" ||
    url.hostname !== "ijmulxqgbrrdpwiczeiq.supabase.co" ||
    url.pathname.replace(/\/$/, "") !== "/functions/v1/kycaml-api" ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new KycamlClientError("invalid_configuration", "KYCAML_API_URL is not an approved KYCAML endpoint.");
  }

  return {
    apiUrl: url.origin + url.pathname.replace(/\/$/, ""),
    apiUrlConfigured,
    apiKey: apiKeyConfigured ? rawKey : "",
    apiKeyConfigured,
  };
}

async function readJsonLimited(
  response: Response,
  limit = 32 * 1024,
  timeoutMs = 8000,
): Promise<Record<string, any>> {
  const declared = Number(response.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > limit) {
    throw new KycamlClientError("invalid_upstream_response", "KYCAML returned an oversized response.");
  }

  const reader = response.body?.getReader();
  if (!reader) throw new KycamlClientError("invalid_upstream_response", "KYCAML returned an empty response body.");

  const chunks: Uint8Array[] = [];
  let total = 0;
  let timedOut = false;
  const bodyTimer = setTimeout(() => {
    timedOut = true;
    void reader.cancel("response_body_timeout").catch(() => undefined);
  }, Math.max(1, Math.min(timeoutMs, 60_000)));

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) {
        throw new KycamlClientError("upstream_timeout", "KYCAML response body timed out.");
      }
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel("response_too_large");
        throw new KycamlClientError("invalid_upstream_response", "KYCAML returned an oversized response.");
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(bodyTimer);
    try { reader.releaseLock(); } catch { /* The stream may already be released. */ }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("invalid_json_object");
    }
    return parsed as Record<string, any>;
  } catch {
    throw new KycamlClientError("invalid_upstream_response", "KYCAML returned an invalid response.");
  }
}

async function request(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    throw new KycamlClientError(
      controller.signal.aborted ? "upstream_timeout" : "upstream_unavailable",
      controller.signal.aborted ? "KYCAML request timed out." : "KYCAML is temporarily unavailable.",
    );
  } finally {
    clearTimeout(timer);
  }
}

function getBlockers(readiness: any): string[] {
  if (!Array.isArray(readiness?.blockers)) return [];
  return readiness.blockers
    .filter((item: unknown): item is string => typeof item === "string")
    .slice(0, 40)
    .map((item: string) => item.slice(0, 160));
}

function isProductionReady(payload: Record<string, any>): boolean {
  const readiness = payload.readiness;
  return payload.ok === true &&
    payload.service === "kycaml-api" &&
    readiness?.status === "ready" &&
    readiness?.automated_verification === "ready" &&
    readiness?.approval_enabled === true;
}

/**
 * Reads the upstream health endpoint without sending an API key.
 * It never treats HTTP 200 alone as KYC readiness.
 */
export async function getKycamlProviderStatus(options: ClientOptions = {}): Promise<KycamlReadinessStatus> {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  let config: ReturnType<typeof readConfig>;

  try {
    config = readConfig(env);
  } catch {
    return {
      status: "invalid_configuration",
      ready: false,
      api_url_configured: Boolean(env.KYCAML_API_URL?.trim()),
      api_key_configured: false,
      upstream_reachable: false,
      automated_verification: "not_ready",
      approval_enabled: false,
      blockers: ["invalid_kycaml_api_url"],
    };
  }

  let payload: Record<string, any>;
  try {
    const response = await request(
      config.apiUrl + "/health",
      { method: "GET", headers: { Accept: "application/json" } },
      fetchImpl,
      options.timeoutMs || 8000,
    );
    if (!response.ok) throw new KycamlClientError("upstream_http_error", "KYCAML health endpoint returned an error.", response.status);
    payload = await readJsonLimited(response, 32 * 1024, options.timeoutMs || 8000);
  } catch (error) {
    const code = error instanceof KycamlClientError ? error.code : "upstream_unavailable";
    return {
      status: "unavailable",
      ready: false,
      api_url_configured: config.apiUrlConfigured,
      api_key_configured: config.apiKeyConfigured,
      upstream_reachable: false,
      automated_verification: "not_ready",
      approval_enabled: false,
      blockers: [code],
    };
  }

  const readiness = payload.readiness || {};
  const upstreamReady = isProductionReady(payload);
  const configured = config.apiUrlConfigured && config.apiKeyConfigured;
  const status = !config.apiUrlConfigured
    ? "not_configured"
    : !config.apiKeyConfigured
      ? "credentials_missing"
      : upstreamReady
        ? "ready"
        : "not_ready";

  return {
    status,
    ready: configured && upstreamReady,
    api_url_configured: config.apiUrlConfigured,
    api_key_configured: config.apiKeyConfigured,
    upstream_reachable: payload.ok === true && payload.service === "kycaml-api",
    automated_verification: typeof readiness.automated_verification === "string"
      ? readiness.automated_verification.slice(0, 40)
      : "not_ready",
    approval_enabled: readiness.approval_enabled === true,
    blockers: getBlockers(readiness),
  };
}

function validateSessionInput(input: KycamlSessionInput): void {
  if (typeof input.external_case_id !== "string" ||
      !input.external_case_id.trim() ||
      input.external_case_id.length > 120 ||
      !/^[A-Za-z0-9._:-]+$/.test(input.external_case_id)) {
    throw new KycamlClientError("invalid_case_reference", "A valid opaque external case reference is required.");
  }
  if (!UUID_PATTERN.test(input.external_user_ref)) {
    throw new KycamlClientError("invalid_user_reference", "A valid authenticated WAYONES user ID is required.");
  }
  if (!input.applicant_name.trim() || input.applicant_name.length > 200) {
    throw new KycamlClientError("invalid_applicant_name", "A valid applicant name is required.");
  }
  if (!/^[A-Z]{2}$/.test(input.document_country) || !/^[A-Z]{2}$/.test(input.nationality || input.document_country)) {
    throw new KycamlClientError("invalid_country", "Nationality and document country must be ISO alpha-2 codes.");
  }
  if (!DOCUMENT_TYPES.has(input.document_type)) {
    throw new KycamlClientError("invalid_document_type", "The selected document type is not supported.");
  }
  if (input.date_of_birth && !/^\d{4}-\d{2}-\d{2}$/.test(input.date_of_birth)) {
    throw new KycamlClientError("invalid_date_of_birth", "Date of birth must use YYYY-MM-DD.");
  }
}

export async function createKycamlVerificationSession(
  input: KycamlSessionInput,
  options: ClientOptions = {},
): Promise<KycamlSessionOutput> {
  validateSessionInput(input);
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const config = readConfig(env);
  const readiness = await getKycamlProviderStatus({ ...options, env, fetchImpl });
  if (!readiness.ready) {
    throw new KycamlClientError("kycaml_not_ready", "KYCAML is not production-ready; no verification session was created.");
  }
  if (!config.apiKeyConfigured) {
    throw new KycamlClientError("credentials_missing", "KYCAML API credentials are not configured.");
  }

  const response = await request(
    config.apiUrl + "/v1/verification-sessions",
    {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-KYCAML-API-KEY": config.apiKey,
      },
      body: JSON.stringify({
        ...input,
        external_case_id: input.external_case_id || "wayones-" + crypto.randomUUID(),
      }),
    },
    fetchImpl,
    options.timeoutMs || 10000,
  );
  if (!response.ok) {
    throw new KycamlClientError("session_creation_failed", "KYCAML could not create a verification session.", response.status);
  }

  const payload = await readJsonLimited(response, 32 * 1024, options.timeoutMs || 10000);
  const caseId = payload.case?.id;
  const verificationPath = payload.session?.verification_path;
  const expiresAt = payload.session?.expires_at;
  if (
    typeof caseId !== "string" || !UUID_PATTERN.test(caseId) ||
    typeof verificationPath !== "string" || !verificationPath.startsWith("/") || verificationPath.startsWith("//") ||
    typeof expiresAt !== "string" || !Number.isFinite(Date.parse(expiresAt))
  ) {
    throw new KycamlClientError("invalid_session_response", "KYCAML returned an invalid verification session.");
  }

  const verificationUrl = new URL(verificationPath, PORTAL_ORIGIN);
  if (verificationUrl.origin !== PORTAL_ORIGIN) {
    throw new KycamlClientError("invalid_session_response", "KYCAML returned an unsafe verification URL.");
  }

  return {
    case_id: caseId,
    verification_url: verificationUrl.toString(),
    expires_at: new Date(expiresAt).toISOString(),
  };
}

export function mapKycamlCaseOutcome(caseData: Record<string, unknown>): KycamlCaseStatus {
  const status = typeof caseData.status === "string" ? caseData.status.trim().toLowerCase() : "";
  const result = typeof caseData.automated_result === "string"
    ? caseData.automated_result.trim().toLowerCase()
    : "";

  if (status === "verified" && result === "verified") return "verified";
  if (status === "failed" && result === "failed") return "failed";
  if (status === "unable_to_verify" || result === "unable_to_verify") return "unable_to_verify";

  // Pending is reserved for explicit non-terminal case states. A final or
  // unknown case state paired with a non-final result is inconsistent and
  // must never be represented as an ordinary pending verification.
  const pendingStatuses = ["submitted", "processing", "pending", "manual_review"];
  const pendingResults = ["not_run", "pending"];
  if (pendingStatuses.includes(status) && pendingResults.includes(result)) {
    return "pending";
  }

  return "unable_to_verify";
}

export async function getKycamlCaseOutcome(
  caseId: string,
  options: ClientOptions = {},
): Promise<KycamlCaseStatus> {
  if (!UUID_PATTERN.test(caseId)) {
    throw new KycamlClientError("invalid_case_id", "A valid KYCAML case ID is required.");
  }
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const config = readConfig(env);
  if (!config.apiKeyConfigured) {
    throw new KycamlClientError("credentials_missing", "KYCAML API credentials are not configured.");
  }

  const response = await request(
    config.apiUrl + "/v1/cases/" + encodeURIComponent(caseId),
    {
      method: "GET",
      headers: { Accept: "application/json", "X-KYCAML-API-KEY": config.apiKey },
    },
    fetchImpl,
    options.timeoutMs || 8000,
  );
  if (!response.ok) {
    throw new KycamlClientError("case_status_unavailable", "KYCAML case status is temporarily unavailable.", response.status);
  }
  const payload = await readJsonLimited(response, 32 * 1024, options.timeoutMs || 10000);
  if (!payload.case || typeof payload.case !== "object") {
    throw new KycamlClientError("invalid_case_response", "KYCAML returned an invalid case response.");
  }
  return mapKycamlCaseOutcome(payload.case);
}
