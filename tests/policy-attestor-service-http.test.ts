import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  PolicyAttestorServerService,
  type PolicyAttestorHttpRequest,
} from '../src/lib/custody/policy-attestor-service';

const CALLER_SECRET = 'policy-attestor-http-test-hmac-secret-which-is-long-enough';
const GATEWAY_SECRET = 'different-signer-gateway-http-test-secret-long-enough';

function createService(
  nowMs = Date.now(),
  options: { replayStoreAvailable?: boolean; sharedClaims?: Set<string> } = {},
) {
  let supabaseFactoryCalls = 0;
  const sharedClaims = options.sharedClaims ?? new Set<string>();
  const service = new PolicyAttestorServerService({
    callerHmacSecret: CALLER_SECRET,
    signerGatewayHmacSecret: GATEWAY_SECRET,
    attestorKeyId: 'attestor-test-key-v1',
    attestorPrivateKeyHex: randomBytes(32).toString('hex'),
    nowMs: () => nowMs,
    supabaseClientFactory: () => {
      supabaseFactoryCalls += 1;
      return {
        async rpc(fn: string, args: Record<string, unknown>) {
          assert.equal(fn, 'claim_custody_policy_attestor_request');
          if (options.replayStoreAvailable === false) {
            return { data: null, error: { message: 'REPLAY_STORE_OFFLINE' } };
          }
          const requestId = String(args.p_request_id ?? '');
          if (sharedClaims.has(requestId)) return { data: false, error: null };
          sharedClaims.add(requestId);
          return { data: true, error: null };
        },
      } as unknown as SupabaseClient;
    },
  });
  return {
    service,
    getSupabaseFactoryCalls: () => supabaseFactoryCalls,
    sharedClaims,
    nowMs,
  };
}

function makeSignedRequest(params: {
  nowMs: number;
  requestId?: string;
  bodyRequestId?: string;
  timestamp?: string;
  rawBody?: string;
  signatureOverride?: string;
}): PolicyAttestorHttpRequest {
  const requestId = params.requestId ?? randomUUID();
  const timestamp = params.timestamp ?? String(Math.floor(params.nowMs / 1000));
  const digest = 'ab'.repeat(32);
  const rawBody = params.rawBody ?? JSON.stringify({
    requestId: params.bodyRequestId ?? requestId,
    keyId: 'hot-wallet-key-v1',
    intentDigest: digest,
    intent: {},
  });
  const signature = createHmac('sha256', CALLER_SECRET)
    .update(`${timestamp}.${requestId}.${digest}.${rawBody}`)
    .digest('hex');

  return {
    method: 'POST',
    path: '/v1/attest',
    headers: {
      'X-Wayones-Attestor-Request-Id': requestId,
      'X-Wayones-Attestor-Timestamp': timestamp,
      'X-Wayones-Attestor-Signature': params.signatureOverride ?? signature,
    },
    rawBody,
  };
}

test('attestor HTTP route rejects missing authentication headers before Supabase access', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({ nowMs });
  const response = await service.handleHttpRequest({
    ...request,
    headers: {},
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_AUTH_HEADERS_MISSING');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects non-UUID request IDs', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({ nowMs, requestId: 'request-id-not-a-uuid' });
  const response = await service.handleHttpRequest(request);
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_REQUEST_ID_INVALID');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects timestamps with a valid numeric prefix and trailing characters', async () => {
  const fixedNowMs = 1_800_000_000_000;
  const { service, getSupabaseFactoryCalls } = createService(fixedNowMs);
  const request = makeSignedRequest({
    nowMs: fixedNowMs,
    timestamp: '1800000000trailing',
  });
  const response = await service.handleHttpRequest(request);
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_TIMESTAMP_INVALID');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects stale and future timestamps outside the 60-second window', async () => {
  const fixedNowMs = 1_800_000_000_000;
  const { service, getSupabaseFactoryCalls } = createService(fixedNowMs);

  const stale = await service.handleHttpRequest(makeSignedRequest({
    nowMs: fixedNowMs,
    timestamp: '1799999939',
  }));
  assert.equal(stale.status, 401);
  assert.equal(stale.body.error, 'POLICY_ATTESTOR_TIMESTAMP_OUT_OF_WINDOW');

  const future = await service.handleHttpRequest(makeSignedRequest({
    nowMs: fixedNowMs,
    timestamp: '1800000061',
  }));
  assert.equal(future.status, 401);
  assert.equal(future.body.error, 'POLICY_ATTESTOR_TIMESTAMP_OUT_OF_WINDOW');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects a body request ID that differs from the authenticated header', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({
    nowMs,
    requestId: randomUUID(),
    bodyRequestId: randomUUID(),
  });
  const response = await service.handleHttpRequest(request);
  assert.equal(response.status, 400);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_MALFORMED_REQUEST');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects an altered raw body with the original HMAC', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({ nowMs });
  const response = await service.handleHttpRequest({
    ...request,
    rawBody: request.rawBody + ' ',
  });
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_HMAC_INVALID');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects an invalid HMAC in constant-time comparison path', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({
    nowMs,
    signatureOverride: '00'.repeat(32),
  });
  const response = await service.handleHttpRequest(request);
  assert.equal(response.status, 401);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_HMAC_INVALID');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route rejects oversized payloads before authentication or Supabase access', async () => {
  const { service, getSupabaseFactoryCalls, nowMs } = createService();
  const request = makeSignedRequest({ nowMs, rawBody: 'x'.repeat(128 * 1024 + 1) });
  const response = await service.handleHttpRequest(request);
  assert.equal(response.status, 413);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_PAYLOAD_TOO_LARGE');
  assert.equal(getSupabaseFactoryCalls(), 0);
});

test('attestor HTTP route uses durable shared claims to reject replay across service instances', async () => {
  const nowMs = Date.now();
  const sharedClaims = new Set<string>();
  const request = makeSignedRequest({ nowMs });

  const firstService = createService(nowMs, { sharedClaims });
  const first = await firstService.service.handleHttpRequest(request);
  assert.equal(first.status, 422);
  assert.equal(first.body.error, 'POLICY_ATTESTOR_INTENT_CANONICALIZATION_FAILED');
  assert.equal(firstService.getSupabaseFactoryCalls(), 1);

  // A new service instance has no in-memory replay cache, but the shared DB claim remains.
  const restartedService = createService(nowMs, { sharedClaims });
  const replay = await restartedService.service.handleHttpRequest(request);
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, 'POLICY_ATTESTOR_REPLAY_DETECTED');
  assert.equal(restartedService.getSupabaseFactoryCalls(), 1);
});

test('attestor HTTP route fails closed when durable replay storage is unavailable', async () => {
  const nowMs = Date.now();
  const { service, getSupabaseFactoryCalls } = createService(nowMs, { replayStoreAvailable: false });
  const response = await service.handleHttpRequest(makeSignedRequest({ nowMs }));
  assert.equal(response.status, 503);
  assert.equal(response.body.error, 'POLICY_ATTESTOR_REPLAY_STORE_UNAVAILABLE');
  assert.equal(getSupabaseFactoryCalls(), 1);
});

test('attestor HTTP route rejects disallowed methods and paths', async () => {
  const { service, getSupabaseFactoryCalls } = createService();
  const response = await service.handleHttpRequest({
    method: 'PUT',
    path: '/v1/attest',
    headers: {},
    rawBody: '',
  });
  assert.equal(response.status, 405);
  assert.equal(response.body.error, 'METHOD_OR_PATH_NOT_ALLOWED');
  assert.equal(getSupabaseFactoryCalls(), 0);
});
