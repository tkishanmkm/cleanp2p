import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Module from 'node:module';
import { NextRequest } from 'next/server';
import {
  computeKycDocumentFingerprint,
  normalizeKycDocumentNumber,
} from '../src/lib/security/kyc-fingerprint';

const APP_ID = 'fe1fdfcb-38fb-4e8b-8798-db32206225dc';
const WORKFLOW_ID = '5558747f-8c69-4ade-8313-79de853de022';
const VERSION_UUID = '8b367c38-5d67-4839-9f54-b724bb45ec64';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const WEBHOOK_SECRET = 'd'.repeat(64);
const FINGERPRINT_SECRET = 'f'.repeat(64);

type DbCall = { op: string; target: string; args?: any };
let dbCalls: DbCall[] = [];
let mockState: {
  profileRows: any[];
  kycRows: any[];
  fingerprintRows: any[];
  claimStatus: 'claimed' | 'duplicate' | 'conflict' | 'busy';
  applyError: any;
} = {
  profileRows: [],
  kycRows: [],
  fingerprintRows: [],
  claimStatus: 'claimed',
  applyError: null,
};

const origLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  if (request === '@supabase/supabase-js') {
    return {
      createClient() {
        return {
          rpc(fn: string, args: any) {
            if (fn === 'consume_distributed_rate_limit') {
              return Promise.resolve({
                data: { allowed: true, remaining: 119, retry_after_seconds: 0 },
                error: null,
              });
            }
            dbCalls.push({ op: 'rpc', target: fn, args });
            if (fn === 'claim_didit_webhook_event') {
              return Promise.resolve({
                data: mockState.claimStatus === 'claimed'
                  ? { status: 'claimed', lease_token: '33333333-3333-4333-8333-333333333333' }
                  : { status: mockState.claimStatus },
                error: null,
              });
            }
            if (fn === 'finish_didit_webhook_event') {
              return Promise.resolve({ data: true, error: null });
            }
            if (fn === 'apply_didit_webhook_state') {
              if (mockState.applyError) return Promise.resolve({ data: null, error: mockState.applyError });
              return Promise.resolve({ data: { success: true, processed: true, status: args.p_verification_status }, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
          from(table: string) {
            const filters: Array<{ op: string; col: string; val: any }> = [];
            const query: any = {
              select(cols: string) {
                dbCalls.push({ op: 'select', target: `${table}:${cols}` });
                return query;
              },
              eq(col: string, val: any) {
                filters.push({ op: 'eq', col, val });
                return query;
              },
              neq(col: string, val: any) {
                filters.push({ op: 'neq', col, val });
                return query;
              },
              limit() {
                return query;
              },
              insert(payload: any) {
                dbCalls.push({ op: 'insert', target: table, args: payload });
                return Promise.resolve({ data: null, error: null });
              },
              maybeSingle() {
                const rows = runFilter(table, filters);
                return Promise.resolve({ data: rows[0] ?? null, error: null });
              },
              then(resolve: any) {
                dbCalls.push({ op: 'query_exec', target: table, args: [...filters] });
                return Promise.resolve({ data: runFilter(table, filters), error: null }).then(resolve);
              },
            };
            return query;
          },
        };
      },
    };
  }
  return origLoad.call(this, request, parent, isMain);
};

function runFilter(table: string, filters: Array<{ op: string; col: string; val: any }>) {
  const source = table === 'profiles'
    ? mockState.profileRows
    : table === 'kyc_verifications'
      ? mockState.kycRows
      : table === 'kyc_identity_fingerprints'
        ? mockState.fingerprintRows
        : [];
  return source.filter((row) =>
    filters.every((f) => (f.op === 'eq' ? row?.[f.col] === f.val : row?.[f.col] !== f.val)),
  );
}

function shortenFloats(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shortenFloats);
  if (v && typeof v === 'object' && v !== null) {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shortenFloats(x)]),
    );
  }
  if (typeof v === 'number' && Number.isFinite(v) && Number.isInteger(v)) return Math.trunc(v);
  return v;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object' && v !== null) {
    const rec = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(rec).sort().map((k) => [k, sortKeys(rec[k])]));
  }
  return v;
}

function buildSignedRequest(
  payload: Record<string, unknown>,
  options: {
    tsHeader?: number;
    secret?: string;
    badSig?: boolean;
    v1Only?: boolean;
    testWebhookHeader?: string;
  } = {},
): NextRequest {
  const ts = options.tsHeader ?? Math.floor(Date.now() / 1000);
  const raw = JSON.stringify(payload);
  const secret = options.secret ?? WEBHOOK_SECRET;
  const canonicalV2 = JSON.stringify(sortKeys(shortenFloats(payload)));
  const sigV2 = options.badSig
    ? '0'.repeat(64)
    : crypto.createHmac('sha256', secret).update(canonicalV2, 'utf8').digest('hex');
  const sigV1 = options.badSig
    ? '0'.repeat(64)
    : crypto.createHmac('sha256', secret).update(raw, 'utf8').digest('hex');

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-timestamp': String(ts),
    ...(options.v1Only ? { 'x-signature': sigV1 } : { 'x-signature-v2': sigV2 }),
  };
  if (options.testWebhookHeader !== undefined) {
    headers['x-didit-test-webhook'] = options.testWebhookHeader;
  }

  return new NextRequest('https://wayones.example/api/webhooks/didit', {
    method: 'POST',
    headers,
    body: raw,
  });
}

function buildApprovedPayload(ts: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    application_id: APP_ID,
    workflow_id: WORKFLOW_ID,
    environment: 'live',
    session_id: SESSION_ID,
    vendor_data: USER_ID,
    webhook_type: 'status.updated',
    event_id: `evt-${ts}-1`,
    timestamp: ts,
    status: 'Approved',
    decision: {
      status: 'Approved',
      id_verifications: [{
        status: 'Approved',
        full_name: 'Asha Sharma',
        date_of_birth: '1995-05-12',
        document_number: 'IND-9988-7766',
        issuing_country: 'IN',
        address: '42 Secret Street, Mumbai, 400001, IN',
      }],
      liveness_checks: [{ status: 'Approved' }],
      face_matches: [{ status: 'Approved' }],
      aml_screenings: [{ status: 'Approved' }],
      ip_analyses: [{ status: 'Approved' }],
    },
    ...overrides,
  };
}

function setupEnv() {
  process.env.WAYONES_DISABLE_DIDIT_KYC = 'false';
  process.env.DIDIT_APPLICATION_ID = APP_ID;
  process.env.DIDIT_WORKFLOW_ID = WORKFLOW_ID;
  process.env.DIDIT_ENVIRONMENT = 'live';
  process.env.DIDIT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.KYC_DOCUMENT_FINGERPRINT_SECRET = FINGERPRINT_SECRET;
  process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED = 'true';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key-for-mock-only';
  delete process.env.DIDIT_WEBHOOK_PREVIOUS_SECRET;
}

test('Didit runtime webhook & KYC data minimisation suite', async (t) => {
  const { POST } = await import('../src/app/api/webhooks/didit/route');

  t.beforeEach(() => {
    setupEnv();
    dbCalls = [];
    mockState = {
      profileRows: [{ id: USER_ID, didit_session_id: SESSION_ID, kyc_status: 'in_review', is_verified: false, id_verified: false }],
      kycRows: [{ user_id: USER_ID, session_id: SESSION_ID }],
      fingerprintRows: [],
      claimStatus: 'claimed',
      applyError: null,
    };
  });

  await t.test('untrusted webhook JSON depth and node-count limits run before recursive HMAC canonicalization', async () => {
    const now = Math.floor(Date.now() / 1000);

    let deeplyNested: unknown = 'leaf';
    for (let i = 0; i < 70; i += 1) deeplyNested = [deeplyNested];
    const deepPayload = buildApprovedPayload(now, { attacker_controlled: deeplyNested });
    const deepResponse = await POST(buildSignedRequest(deepPayload, { tsHeader: now }));
    assert.equal(deepResponse.status, 400);
    assert.equal(await deepResponse.text(), 'Webhook JSON complexity limit exceeded');
    assert.equal(dbCalls.length, 0, 'deep untrusted JSON must be rejected before database access');

    const widePayload = buildApprovedPayload(now, {
      attacker_controlled: Array.from({ length: 50_001 }, (_, index) => index),
    });
    const wideResponse = await POST(buildSignedRequest(widePayload, { tsHeader: now }));
    assert.equal(wideResponse.status, 400);
    assert.equal(await wideResponse.text(), 'Webhook JSON complexity limit exceeded');
    assert.equal(dbCalls.length, 0, 'wide untrusted JSON must be rejected before database access');
  });

  await t.test('KYC disabled still acknowledges valid signed Didit test events but rejects real events before KYC DB access', async () => {
    process.env.WAYONES_DISABLE_DIDIT_KYC = 'true';
    const ts = Math.floor(Date.now() / 1000);

    const validTest = await POST(buildSignedRequest(buildApprovedPayload(ts), {
      tsHeader: ts,
      testWebhookHeader: 'true',
    }));
    assert.equal(validTest.status, 200);
    assert.deepEqual(await validTest.json(), { received: true, test_webhook: true });
    assert.equal(dbCalls.length, 0, 'signed provider test events must not query or mutate KYC state');

    const invalidTest = await POST(buildSignedRequest(buildApprovedPayload(ts), {
      tsHeader: ts,
      badSig: true,
      testWebhookHeader: 'true',
    }));
    assert.equal(invalidTest.status, 401, 'KYC disabled must not bypass test-event signature verification');
    assert.equal(dbCalls.length, 0);

    const realEvent = await POST(buildSignedRequest(buildApprovedPayload(ts), { tsHeader: ts }));
    assert.equal(realEvent.status, 410, 'ordinary provider events remain disabled');
    assert.deepEqual(await realEvent.json(), {
      error: 'KYC_PROVIDER_DISABLED',
      message: 'Didit webhook processing is disabled for WAYONES.',
    });
    assert.equal(dbCalls.length, 0, 'ordinary events must be blocked before KYC session lookups or mutations');
  });

  await t.test('real Didit events fail closed until provider response minimization is confirmed; signed test events remain non-mutating', async () => {
    const ts = Math.floor(Date.now() / 1000);
    delete process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED;

    const realEvent = await POST(buildSignedRequest(buildApprovedPayload(ts), { tsHeader: ts }));
    assert.equal(realEvent.status, 503);
    assert.deepEqual(await realEvent.json(), {
      error: 'KYC_RESPONSE_MINIMIZATION_UNCONFIRMED',
      message: 'Didit response minimization must be verified before processing identity decisions.',
    });
    assert.equal(dbCalls.length, 0, 'unconfirmed provider data minimization must block before any KYC database access');

    const signedTest = await POST(buildSignedRequest(buildApprovedPayload(ts), {
      tsHeader: ts,
      testWebhookHeader: 'true',
    }));
    assert.equal(signedTest.status, 200);
    assert.deepEqual(await signedTest.json(), { received: true, test_webhook: true });
    assert.equal(dbCalls.length, 0, 'signed provider test delivery remains available without processing or storing KYC data');
  });

  await t.test('valid signed X-Didit-Test-Webhook: true returns HTTP 200 without DB lookups or mutations (V2 & V1)', async () => {
    const ts = Math.floor(Date.now() / 1000);
    const payload = buildApprovedPayload(ts, { session_id: 'unknown-console-test-session', vendor_data: 'unknown-user' });

    const resV2 = await POST(buildSignedRequest(payload, { tsHeader: ts, testWebhookHeader: 'true' }));
    assert.equal(resV2.status, 200);
    assert.deepEqual(await resV2.json(), { received: true, test_webhook: true });
    assert.equal(dbCalls.length, 0, 'V2 test webhook must not query or mutate DB');

    const resV1 = await POST(buildSignedRequest(payload, { tsHeader: ts, v1Only: true, testWebhookHeader: 'true' }));
    assert.equal(resV1.status, 200);
    assert.deepEqual(await resV1.json(), { received: true, test_webhook: true });
    assert.equal(dbCalls.length, 0, 'V1 test webhook must not query or mutate DB');
  });

  await t.test('X-Didit-Test-Webhook cannot bypass signature, stale timestamp, workflow version UUID substitution, or environment', async () => {
    const now = Math.floor(Date.now() / 1000);

    const badSig = await POST(buildSignedRequest(buildApprovedPayload(now), { tsHeader: now, badSig: true, testWebhookHeader: 'true' }));
    assert.equal(badSig.status, 401);
    assert.equal(dbCalls.length, 0);

    const stale = await POST(buildSignedRequest(buildApprovedPayload(now - 450), { tsHeader: now - 450, testWebhookHeader: 'true' }));
    assert.equal(stale.status, 401);
    assert.equal(dbCalls.length, 0);

    const mismatchedTs = await POST(buildSignedRequest(buildApprovedPayload(now - 10), { tsHeader: now, testWebhookHeader: 'true' }));
    assert.equal(mismatchedTs.status, 401);

    // Substituting published version UUID in place of stable workflow ID must fail
    const wrongWorkflow = await POST(buildSignedRequest(buildApprovedPayload(now, { workflow_id: VERSION_UUID }), { tsHeader: now, testWebhookHeader: 'true' }));
    assert.equal(wrongWorkflow.status, 401);

    const wrongEnv = await POST(buildSignedRequest(buildApprovedPayload(now, { environment: 'sandbox' }), { tsHeader: now, testWebhookHeader: 'true' }));
    assert.equal(wrongEnv.status, 401);

    const sandboxScenarioInLive = await POST(buildSignedRequest(buildApprovedPayload(now, { sandbox_scenario: 'approved' }), { tsHeader: now, testWebhookHeader: 'true' }));
    assert.equal(sandboxScenarioInLive.status, 401);
  });

  await t.test('normal signed Approved event hashes doc number via HMAC-SHA256 and omits raw doc number and address from profiles', async () => {
    const now = Math.floor(Date.now() / 1000);
    const req = buildSignedRequest(buildApprovedPayload(now), { tsHeader: now });
    const res = await POST(req);
    assert.equal(res.status, 200);

    const fpLookup = dbCalls.find((c) => c.op === 'query_exec' && c.target === 'kyc_identity_fingerprints');
    assert.ok(fpLookup, 'must check kyc_identity_fingerprints table');
    const expectedHash = computeKycDocumentFingerprint('IND-9988-7766', FINGERPRINT_SECRET);
    assert.ok(expectedHash && /^[0-9a-f]{64}$/.test(expectedHash));
    assert.equal(expectedHash, computeKycDocumentFingerprint('ind 9988 7766', FINGERPRINT_SECRET));
    assert.equal(normalizeKycDocumentNumber('IND-9988-7766'), 'IND99887766');
    assert.ok(fpLookup.args.some((f: any) => f.col === 'id_document_number_hash' && f.val === expectedHash));

    // Must never query profiles.id_document_number
    const rawDocProfileQuery = dbCalls.find(
      (c) => c.op === 'query_exec' && c.target === 'profiles' && c.args.some((f: any) => f.col === 'id_document_number'),
    );
    assert.equal(rawDocProfileQuery, undefined);

    const applyCall = dbCalls.find((c) => c.op === 'rpc' && c.target === 'apply_didit_webhook_state');
    assert.ok(applyCall, 'must call atomic apply_didit_webhook_state');
    const patch = applyCall.args.p_profile_patch;
    assert.equal(patch.kyc_status, 'approved');
    assert.equal(patch.full_name, 'Asha Sharma');
    assert.equal(patch.date_of_birth, '1995-05-12');
    assert.equal(patch.country, 'IN');
    assert.equal('id_document_number' in patch, false, 'raw document number must not be written to profile');
    assert.equal('address' in patch, false, 'street address must not be written to profile');
    assert.equal('address_street' in patch, false);
    assert.equal('is_address_locked' in patch, false);
    assert.equal(applyCall.args.p_vendor_data.document_fingerprint_hash, expectedHash);

    // The atomic decision record is a status-only audit summary, never the
    // provider's complete OCR/face/liveness payload or extracted identity object.
    const persistedDecision = JSON.stringify(applyCall.args.p_decision);
    assert.match(persistedDecision, /"status":"approved"/);
    for (const sensitiveKey of [
      'id_verifications', 'extracted_data', 'document_number', 'address',
      'liveness_checks', 'face_matches', 'selfie', 'video',
    ]) {
      assert.equal(
        persistedDecision.includes(sensitiveKey),
        false,
        `persisted KYC decision must not include provider field: ${sensitiveKey}`,
      );
    }

    // Only the keyed fingerprint and bounded event identifiers cross the
    // persistence boundary; raw source values are never part of RPC arguments.
    const persistedMetadata = JSON.stringify({
      profilePatch: patch,
      decision: applyCall.args.p_decision,
      vendorData: applyCall.args.p_vendor_data,
      payloadDigest: applyCall.args.p_payload_digest,
    });
    assert.equal(persistedMetadata.includes('IND-9988-7766'), false);
    assert.equal(persistedMetadata.includes('Secret Street'), false);
    assert.equal(persistedMetadata.includes('Mumbai'), false);
    assert.match(applyCall.args.p_payload_digest, /^[0-9a-f]{64}$/);
  });

  await t.test('duplicate HMAC fingerprint in kyc_identity_fingerprints bans duplicate account cleanly', async () => {
    const existingHash = computeKycDocumentFingerprint('IND-9988-7766', FINGERPRINT_SECRET)!;
    mockState.fingerprintRows = [{ user_id: '99999999-9999-4999-8999-999999999999', id_document_number_hash: existingHash }];

    const now = Math.floor(Date.now() / 1000);
    const res = await POST(buildSignedRequest(buildApprovedPayload(now), { tsHeader: now }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'banned');

    const applyCall = dbCalls.find((c) => c.op === 'rpc' && c.target === 'apply_didit_webhook_state');
    assert.equal(applyCall?.args.p_profile_patch.is_banned, true);
    assert.equal(applyCall?.args.p_verification_status, 'DECLINED');
  });

  await t.test('missing KYC_DOCUMENT_FINGERPRINT_SECRET fails closed without storing raw doc number or approving', async () => {
    delete process.env.KYC_DOCUMENT_FINGERPRINT_SECRET;
    const now = Math.floor(Date.now() / 1000);
    const res = await POST(buildSignedRequest(buildApprovedPayload(now), { tsHeader: now }));
    assert.equal(res.status, 503);
    assert.equal(dbCalls.some((c) => c.op === 'rpc' && c.target === 'apply_didit_webhook_state'), false);
    const finishFalse = dbCalls.find((c) => c.op === 'rpc' && c.target === 'finish_didit_webhook_event' && c.args.p_success === false);
    assert.ok(finishFalse, 'must release claim when fingerprint config is unavailable');
  });

  await t.test('stale out-of-order In Review after Approved is ignored without downgrading verified account', async () => {
    mockState.profileRows = [{ id: USER_ID, didit_session_id: SESSION_ID, kyc_status: 'approved', is_verified: true, id_verified: true }];
    const now = Math.floor(Date.now() / 1000);
    const payload = buildApprovedPayload(now, { status: 'In Review', decision: {} });
    const res = await POST(buildSignedRequest(payload, { tsHeader: now }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { received: true, ignored: 'stale_out_of_order_event', status_changed: false });
    assert.equal(dbCalls.some((c) => c.op === 'rpc' && c.target === 'apply_didit_webhook_state'), false);
  });

  await t.test('data.updated cannot overwrite KYC status decisions or persist raw provider attributes', async () => {
    const now = Math.floor(Date.now() / 1000);
    const payload = buildApprovedPayload(now, {
      webhook_type: 'data.updated',
      extracted_data: {
        document_number: 'RAW-DOC-SHOULD-NEVER-PERSIST',
        address: 'RAW-ADDRESS-SHOULD-NEVER-PERSIST',
        selfie: 'RAW-SELFIE-BASE64-SHOULD-NEVER-PERSIST',
        liveness_video: 'RAW-VIDEO-BASE64-SHOULD-NEVER-PERSIST',
      },
      decision: {
        status: 'Approved',
        id_verifications: [{ document_number: 'RAW-DECISION-DOC-SHOULD-NEVER-PERSIST' }],
        face_matches: [{ selfie: 'RAW-FACE-SHOULD-NEVER-PERSIST' }],
      },
    });
    const res = await POST(buildSignedRequest(payload, { tsHeader: now }));
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { received: true, ignored: 'data.updated', status_changed: false });
    assert.equal(dbCalls.some((c) => c.op === 'rpc' && c.target === 'apply_didit_webhook_state'), false);

    const persistedCalls = JSON.stringify(dbCalls);
    for (const sensitiveValue of [
      'RAW-DOC-SHOULD-NEVER-PERSIST',
      'RAW-ADDRESS-SHOULD-NEVER-PERSIST',
      'RAW-SELFIE-BASE64-SHOULD-NEVER-PERSIST',
      'RAW-VIDEO-BASE64-SHOULD-NEVER-PERSIST',
      'RAW-DECISION-DOC-SHOULD-NEVER-PERSIST',
      'RAW-FACE-SHOULD-NEVER-PERSIST',
    ]) {
      assert.equal(
        persistedCalls.includes(sensitiveValue),
        false,
        `data.updated must not persist provider attribute: ${sensitiveValue}`,
      );
    }
    const claim = dbCalls.find((c) => c.op === 'rpc' && c.target === 'claim_didit_webhook_event');
    assert.ok(claim);
    assert.match(claim.args.p_payload_digest, /^[0-9a-f]{64}$/);
    assert.equal('payload' in claim.args, false);
  });
});
