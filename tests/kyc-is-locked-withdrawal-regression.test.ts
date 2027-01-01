import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Module from 'node:module';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';

const APP_ID = 'fe1fdfcb-38fb-4e8b-8798-db32206225dc';
const WORKFLOW_ID = '5558747f-8c69-4ade-8313-79de853de022';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const WEBHOOK_SECRET = 'd'.repeat(64);
const FINGERPRINT_SECRET = 'f'.repeat(64);

let capturedPatch: Record<string, any> | null = null;
let mockProfile = {
  id: USER_ID,
  didit_session_id: SESSION_ID,
  kyc_status: 'in_review',
  is_verified: false,
  id_verified: false,
  kyc_attempts: 1,
  kyc_retry_count: 1,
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
              return Promise.resolve({ data: { allowed: true, remaining: 119, retry_after_seconds: 0 }, error: null });
            }
            if (fn === 'claim_didit_webhook_event') {
              return Promise.resolve({
                data: { status: 'claimed', lease_token: '33333333-3333-4333-8333-333333333333' },
                error: null,
              });
            }
            if (fn === 'finish_didit_webhook_event') {
              return Promise.resolve({ data: true, error: null });
            }
            if (fn === 'apply_didit_webhook_state') {
              capturedPatch = args.p_profile_patch;
              return Promise.resolve({ data: { success: true, processed: true, status: args.p_verification_status }, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
          from(table: string) {
            const filters: Array<{ op: string; col: string; val: any }> = [];
            const query: any = {
              select() { return query; },
              eq(col: string, val: any) { filters.push({ op: 'eq', col, val }); return query; },
              neq(col: string, val: any) { filters.push({ op: 'neq', col, val }); return query; },
              limit() { return query; },
              insert() { return Promise.resolve({ data: null, error: null }); },
              maybeSingle() {
                if (table === 'profiles') return Promise.resolve({ data: mockProfile, error: null });
                return Promise.resolve({ data: null, error: null });
              },
              then(resolve: any) {
                if (table === 'profiles') {
                  const matches = filters.every((f) => f.op !== 'eq' || (mockProfile as any)[f.col] === f.val);
                  return Promise.resolve({ data: matches ? [mockProfile] : [], error: null }).then(resolve);
                }
                if (table === 'kyc_verifications') {
                  return Promise.resolve({ data: [{ user_id: USER_ID, session_id: SESSION_ID }], error: null }).then(resolve);
                }
                return Promise.resolve({ data: [], error: null }).then(resolve);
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

function shortenFloats(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(shortenFloats);
  if (v && typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, shortenFloats(x)]));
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

function buildSignedWebhook(status: string, decision: Record<string, unknown> = {}) {
  const ts = Math.floor(Date.now() / 1000);
  const payload = {
    application_id: APP_ID,
    workflow_id: WORKFLOW_ID,
    environment: 'live',
    session_id: SESSION_ID,
    vendor_data: USER_ID,
    webhook_type: 'status.updated',
    event_id: `evt-${status}-${ts}`,
    timestamp: ts,
    status,
    decision,
  };
  const canonicalV2 = JSON.stringify(sortKeys(shortenFloats(payload)));
  const sigV2 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(canonicalV2, 'utf8').digest('hex');
  return new NextRequest('https://wayones.example/api/webhooks/didit', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-timestamp': String(ts),
      'x-signature-v2': sigV2,
    },
    body: JSON.stringify(payload),
  });
}

test('Didit Approved webhook keeps is_kyc_locked=false so verified Tier-2 users remain eligible for withdrawals', async () => {
  process.env.WAYONES_DISABLE_DIDIT_KYC = 'false';
  process.env.DIDIT_APPLICATION_ID = APP_ID;
  process.env.DIDIT_WORKFLOW_ID = WORKFLOW_ID;
  process.env.DIDIT_ENVIRONMENT = 'live';
  process.env.DIDIT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.KYC_DOCUMENT_FINGERPRINT_SECRET = FINGERPRINT_SECRET;
  process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED = 'true';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test-key-for-mock-only';

  capturedPatch = null;
  mockProfile = {
    id: USER_ID,
    didit_session_id: SESSION_ID,
    kyc_status: 'in_review',
    is_verified: false,
    id_verified: false,
    kyc_attempts: 1,
    kyc_retry_count: 1,
  };

  const { evaluateWithdrawalAccountEligibility } = await import('../src/lib/withdrawal-validation');
  const { POST } = await import('../src/app/api/webhooks/didit/route');
  const res = await POST(buildSignedWebhook('Approved', {
    status: 'Approved',
    id_verifications: [{
      status: 'Approved',
      full_name: 'Asha Sharma',
      date_of_birth: '1995-05-12',
      document_number: 'IND-9988-7766',
      issuing_country: 'IN',
    }],
    liveness_checks: [{ status: 'Approved' }],
    face_matches: [{ status: 'Approved' }],
    aml_screenings: [{ status: 'Approved' }],
    ip_analyses: [{ status: 'Approved' }],
  }));

  assert.equal(res.status, 200);
  assert.ok(capturedPatch, 'apply_didit_webhook_state must receive profile patch');
  assert.equal(capturedPatch.kyc_status, 'approved');
  assert.equal(capturedPatch.is_verified, true);
  assert.equal(capturedPatch.id_verified, true);
  assert.equal(
    capturedPatch.is_kyc_locked,
    false,
    'Approved KYC must keep is_kyc_locked=false so withdrawals and custody policy checks do not reject verified users',
  );

  const withdrawalEligibility = evaluateWithdrawalAccountEligibility({
    id: USER_ID,
    status: 'active',
    account_status: 'ACTIVE',
    is_banned: false,
    is_restricted: false,
    is_suspended: false,
    is_on_hold: false,
    is_withdrawal_locked: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
    withdrawals_disabled: false,
    ...capturedPatch,
  });
  assert.deepEqual(withdrawalEligibility, { eligible: true });
});

test('Exhausted KYC failures (3/3 Declined) set is_kyc_locked=true and block withdrawals', async () => {
  capturedPatch = null;
  mockProfile = {
    id: USER_ID,
    didit_session_id: SESSION_ID,
    kyc_status: 'in_review',
    is_verified: false,
    id_verified: false,
    kyc_attempts: 3,
    kyc_retry_count: 3,
  };

  const { evaluateWithdrawalAccountEligibility } = await import('../src/lib/withdrawal-validation');
  const { POST } = await import('../src/app/api/webhooks/didit/route');
  const res = await POST(buildSignedWebhook('Declined'));
  assert.equal(res.status, 200);
  assert.ok(capturedPatch);
  assert.equal(capturedPatch.kyc_status, 'permanently_rejected');
  assert.equal(capturedPatch.is_kyc_locked, true);

  const withdrawalEligibility = evaluateWithdrawalAccountEligibility({
    id: USER_ID,
    status: 'active',
    account_status: 'ACTIVE',
    is_banned: false,
    is_restricted: false,
    is_suspended: false,
    is_on_hold: false,
    is_withdrawal_locked: false,
    is_emergency_frozen: false,
    is_minor_restricted: false,
    withdrawals_disabled: false,
    ...capturedPatch,
  });
  assert.deepEqual(withdrawalEligibility, { eligible: false, code: 'KYC_REQUIRED', statusCode: 403 });
});

test('Didit webhook approval setting matches admin_update_user_kyc_authorized verify_kyc contract', () => {
  const diditRoute = readFileSync('src/app/api/webhooks/didit/route.ts', 'utf8');
  assert.doesNotMatch(
    diditRoute,
    /kyc_status:\s*'approved'[\s\S]{0,300}is_kyc_locked:\s*true/,
    'Didit approval must never set is_kyc_locked=true',
  );
});
