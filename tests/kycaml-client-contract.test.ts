import assert from "node:assert/strict";
import test from "node:test";
import {
  createKycamlVerificationSession,
  getKycamlCaseOutcome,
  getKycamlProviderStatus,
  KycamlClientError,
  mapKycamlCaseOutcome,
} from "../src/lib/server/kycaml-client";

const API_URL = "https://ijmulxqgbrrdpwiczeiq.supabase.co/functions/v1/kycaml-api";
const API_KEY = "kycaml_live_" + "a".repeat(43);
const USER_ID = "c19a5c3e-4d80-4b0e-b30e-6c7ca9ea9b7c";
const CASE_ID = "85a1d4e9-78d8-4e30-9780-3384b734d9a1";
const ENV = { KYCAML_API_URL: API_URL, KYCAML_API_KEY: API_KEY };

const readyHealth = {
  ok: true,
  service: "kycaml-api",
  readiness: {
    status: "ready",
    automated_verification: "ready",
    approval_enabled: true,
    blockers: [],
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("KYCAML readiness rejects an HTTP 200 when its release gate is still blocked", async () => {
  const health = {
    ok: true,
    service: "kycaml-api",
    readiness: {
      status: "components_ready_release_blocked",
      automated_verification: "not_ready",
      approval_enabled: false,
      blockers: ["production_release_validation_not_attested"],
    },
  };
  const result = await getKycamlProviderStatus({
    env: ENV,
    fetchImpl: async () => jsonResponse(health),
  });

  assert.equal(result.ready, false);
  assert.equal(result.status, "not_ready");
  assert.equal(result.approval_enabled, false);
  assert.deepEqual(result.blockers, ["production_release_validation_not_attested"]);
});

test("KYCAML readiness does not treat missing Render secrets as configured", async () => {
  const result = await getKycamlProviderStatus({
    env: {},
    fetchImpl: async () => jsonResponse(readyHealth),
  });

  assert.equal(result.ready, false);
  assert.equal(result.status, "not_configured");
  assert.equal(result.api_url_configured, false);
  assert.equal(result.api_key_configured, false);
});

test("the health request never sends the private KYCAML API key", async () => {
  let capturedHeaders: Headers | undefined;
  const result = await getKycamlProviderStatus({
    env: ENV,
    fetchImpl: async (_input, init) => {
      capturedHeaders = new Headers(init?.headers);
      return jsonResponse(readyHealth);
    },
  });

  assert.equal(result.ready, true);
  assert.equal(capturedHeaders?.has("X-KYCAML-API-KEY"), false);
});

test("an unapproved KYCAML URL is rejected without making a network request", async () => {
  let called = false;
  const result = await getKycamlProviderStatus({
    env: { ...ENV, KYCAML_API_URL: "https://attacker.example/collect" },
    fetchImpl: async () => {
      called = true;
      return jsonResponse(readyHealth);
    },
  });

  assert.equal(called, false);
  assert.equal(result.ready, false);
  assert.equal(result.status, "invalid_configuration");
  assert.deepEqual(result.blockers, ["invalid_kycaml_api_url"]);
});

test("session creation fails closed and does not POST while KYCAML is not ready", async () => {
  let postCalled = false;
  const input = {
    external_case_id: "wayones-contract-test",
    external_user_ref: USER_ID,
    applicant_name: "Synthetic Test Applicant",
    document_country: "IN",
    nationality: "IN",
    document_type: "national_id",
  };

  await assert.rejects(
    createKycamlVerificationSession(input, {
      env: ENV,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") postCalled = true;
        return jsonResponse({
          ok: true,
          service: "kycaml-api",
          readiness: {
            status: "not_ready",
            automated_verification: "not_ready",
            approval_enabled: false,
            blockers: ["verification_engine_runtime_not_connected"],
          },
        });
      },
    }),
    (error: unknown) => error instanceof KycamlClientError && error.code === "kycaml_not_ready",
  );

  assert.equal(postCalled, false);
});

test("session creation uses the server API key only after upstream readiness is true", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const input = {
    external_case_id: "wayones-contract-test",
    external_user_ref: USER_ID,
    applicant_name: "Synthetic Test Applicant",
    document_country: "IN",
    nationality: "IN",
    document_type: "national_id",
  };

  const result = await createKycamlVerificationSession(input, {
    env: ENV,
    fetchImpl: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/health")) return jsonResponse(readyHealth);
      return jsonResponse({
        case: { id: CASE_ID },
        session: {
          verification_path: "/#/verify?token=synthetic-one-time-token",
          expires_at: "2026-12-14T12:00:00.000Z",
        },
      }, 201);
    },
  });

  assert.equal(calls.length, 2);
  assert.equal(new Headers(calls[0].init.headers).has("X-KYCAML-API-KEY"), false);
  assert.equal(new Headers(calls[1].init.headers).get("X-KYCAML-API-KEY"), API_KEY);
  assert.equal(result.case_id, CASE_ID);
  assert.equal(result.verification_url, "https://kycaml-admin-console.onrender.com/#/verify?token=synthetic-one-time-token");
});

test("KYCAML outcomes require matching final case and decision states", () => {
  assert.equal(mapKycamlCaseOutcome({ status: "verified", automated_result: "verified" }), "verified");
  assert.equal(mapKycamlCaseOutcome({ status: "failed", automated_result: "failed" }), "failed");
  assert.equal(mapKycamlCaseOutcome({ status: "processing", automated_result: "not_run" }), "pending");
  assert.equal(mapKycamlCaseOutcome({ status: "unable_to_verify", automated_result: "unable_to_verify" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "approved", automated_result: "verified" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "verified", automated_result: "not_run" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "failed", automated_result: "not_run" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "rejected", automated_result: "pending" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "manual_review", automated_result: "not_run" }), "pending");
  assert.equal(mapKycamlCaseOutcome({ status: "processing", automated_result: "verified" }), "unable_to_verify");
  assert.equal(mapKycamlCaseOutcome({ status: "unknown", automated_result: "pending" }), "unable_to_verify");
});

test("case polling requires a valid case UUID and a server-only API key", async () => {
  await assert.rejects(
    getKycamlCaseOutcome("not-a-uuid", { env: ENV, fetchImpl: async () => jsonResponse({}) }),
    (error: unknown) => error instanceof KycamlClientError && error.code === "invalid_case_id",
  );

  let capturedHeaders: Headers | undefined;
  const status = await getKycamlCaseOutcome(CASE_ID, {
    env: ENV,
    fetchImpl: async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return jsonResponse({ case: { status: "processing", automated_result: "not_run" } });
    },
  });

  assert.equal(status, "pending");
  assert.equal(capturedHeaders?.get("X-KYCAML-API-KEY"), API_KEY);
});

test("KYCAML response-body reads obey the configured timeout", async () => {
  const stalledBody = new ReadableStream<Uint8Array>({
    start() {
      // Intentionally never enqueue or close; the client must cancel this body.
    },
  });
  const result = await getKycamlProviderStatus({
    env: ENV,
    timeoutMs: 20,
    fetchImpl: async () => new Response(stalledBody, {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  });

  assert.equal(result.ready, false);
  assert.equal(result.status, "unavailable");
  assert.deepEqual(result.blockers, ["upstream_timeout"]);
});

test("KYCAML rejects a non-canonical port on the otherwise valid hostname", async () => {
  let called = false;
  const result = await getKycamlProviderStatus({
    env: { ...ENV, KYCAML_API_URL: "https://ijmulxqgbrrdpwiczeiq.supabase.co:8443/functions/v1/kycaml-api" },
    fetchImpl: async () => {
      called = true;
      return jsonResponse(readyHealth);
    },
  });

  assert.equal(called, false);
  assert.equal(result.ready, false);
  assert.equal(result.status, "invalid_configuration");
});
