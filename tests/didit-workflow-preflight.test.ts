import test from "node:test";
import assert from "node:assert/strict";
import {
  clearDiditWorkflowPreflightCacheForTests,
  getDiditWorkflowPreflight,
} from "../src/lib/didit-workflow-preflight";
import type { DiditServerConfig } from "../src/lib/didit-config";

const config: DiditServerConfig = {
  apiKey: "test-api-key",
  applicationId: "11111111-1111-4111-8111-111111111111",
  workflowId: "22222222-2222-4222-8222-222222222222",
  workflowSettingsUuid: "33333333-3333-4333-8333-333333333333",
  environment: "live",
  apiBaseUrl: "https://verification.didit.me/v3",
  sessionUrl: "https://verification.didit.me/v3/session/",
  callbackUrl: "https://wayones.com/api/webhooks/didit",
};

const listResponse = {
  count: 1,
  next: null,
  results: [{
    workflow_id: config.workflowId,
    uuid: config.workflowSettingsUuid,
    version: 5,
    status: "published",
  }],
};

const safeWorkflow = {
  workflow_id: config.workflowId,
  uuid: config.workflowSettingsUuid,
  settings_uuid: config.workflowSettingsUuid,
  version: 5,
  status: "published",
  total_price: 0.65,
  max_price: 0.65,
  is_white_label_enabled: false,
  is_aml_ongoing_monitoring_enabled: false,
  features: "OCR + AML",
  response_attributes: {
    id_verifications: ["full_name", "date_of_birth", "document_number"],
    aml_screenings: ["status"],
  },
};

function makeFetcher(detail: Record<string, unknown>, list = listResponse) {
  return async (input: RequestInfo | URL) => {
    const url = String(input);
    const body = url.includes("workflows/?")
      ? list
      : detail;
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

test("published workflow with capped price, disabled ongoing monitoring and minimal returned data passes", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const result = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher(safeWorkflow) as typeof fetch,
    cache: false,
  });
  assert.equal(result.ready, true);
  assert.equal(result.code, "DIDIT_WORKFLOW_READY");
  assert.equal(result.priceUsd, 0.65);
});

test("workflow with null returned-data allowlist fails closed", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const result = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher({ ...safeWorkflow, response_attributes: null }) as typeof fetch,
    cache: false,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTES_NOT_MINIMIZED");
});

test("workflow price above the configured per-session cap fails closed", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const result = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher({ ...safeWorkflow, total_price: 0.71, max_price: 0.71 }) as typeof fetch,
    cache: false,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "DIDIT_WORKFLOW_PRICE_LIMIT_EXCEEDED");
});

test("ongoing AML monitoring must be explicitly disabled", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const result = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher({ ...safeWorkflow, is_aml_ongoing_monitoring_enabled: true }) as typeof fetch,
    cache: false,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "DIDIT_WORKFLOW_ONGOING_MONITORING_DISABLED_REQUIRED");
});

test("pinned workflow version must match the latest published version", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const result = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher(safeWorkflow, {
      count: 1,
      next: null,
      results: [{
        workflow_id: config.workflowId,
        uuid: "44444444-4444-4444-8444-444444444444",
        version: 6,
        status: "published",
      }],
    }) as typeof fetch,
    cache: false,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "DIDIT_WORKFLOW_VERSION_MISMATCH");
});

test("unknown features and non-allowlisted returned fields fail closed", async () => {
  clearDiditWorkflowPreflightCacheForTests();
  const unknownFeature = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher({ ...safeWorkflow, features: "OCR + UNKNOWN" }) as typeof fetch,
    cache: false,
  });
  assert.equal(unknownFeature.code, "DIDIT_WORKFLOW_FEATURE_UNSUPPORTED");

  const excessField = await getDiditWorkflowPreflight(config, {
    fetcher: makeFetcher({
      ...safeWorkflow,
      response_attributes: {
        ...safeWorkflow.response_attributes,
        aml_screenings: ["status", "full_name"],
      },
    }) as typeof fetch,
    cache: false,
  });
  assert.equal(excessField.code, "DIDIT_WORKFLOW_RESPONSE_ATTRIBUTE_NOT_ALLOWED");
});
