import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import test from 'node:test';
import { NextRequest } from 'next/server';

// Stub Next/Supabase server imports for isolated unit & route handler testing.
const originalLoad = (Module as unknown as { _load: (...args: unknown[]) => unknown })._load;

type MockMfaState = {
  user: { id: string; email?: string } | null;
  currentLevel: 'aal1' | 'aal2';
  nextLevel: 'aal1' | 'aal2';
  factors: Array<{
    id: string;
    friendly_name?: string | null;
    factor_type: 'totp';
    status: 'verified' | 'unverified';
    created_at?: string;
    updated_at?: string;
  }>;
  auditInserts: Array<{ user_id: string; action: string; details: Record<string, unknown> }>;
  unenrollCalls: string[];
};

const mockState: MockMfaState = {
  user: { id: '11111111-1111-4111-8111-111111111111', email: 'user@wayones.test' },
  currentLevel: 'aal1',
  nextLevel: 'aal1',
  factors: [],
  auditInserts: [],
  unenrollCalls: [],
};

const FACTOR_1 = '22222222-2222-4222-8222-222222222222';
const CHALLENGE_1 = '33333333-3333-4333-8333-333333333333';

function createMockSupabaseServerClient() {
  return {
    auth: {
      getUser: async () => ({
        data: { user: mockState.user },
        error: mockState.user ? null : { message: 'Unauthorized' },
      }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({
          data: {
            currentLevel: mockState.currentLevel,
            nextLevel: mockState.nextLevel,
            currentAuthenticationMethods: [],
          },
          error: null,
        }),
        listFactors: async () => ({
          data: {
            totp: mockState.factors,
            all: mockState.factors,
          },
          error: null,
        }),
        enroll: async ({ friendlyName }: { factorType: 'totp'; friendlyName?: string }) => ({
          data: {
            id: FACTOR_1,
            friendly_name: friendlyName ?? 'WAYONES',
            totp: {
              qr_code: '<svg>mock-qr</svg>',
              uri: 'otpauth://totp/WAYONES:user@wayones.test?secret=MOCKSECRETBASE32&issuer=WAYONES',
            },
          },
          error: null,
        }),
        challenge: async ({ factorId }: { factorId: string }) => ({
          data: { id: CHALLENGE_1, factor_id: factorId, expires_at: 9999999999 },
          error: null,
        }),
        verify: async ({ factorId, code }: { factorId: string; challengeId: string; code: string }) => {
          if (code !== '654321') {
            return { data: null, error: { message: 'Invalid TOTP code' } };
          }
          const found = mockState.factors.find((f) => f.id === factorId);
          if (found) found.status = 'verified';
          else {
            mockState.factors.push({
              id: factorId,
              friendly_name: 'WAYONES TOTP',
              factor_type: 'totp',
              status: 'verified',
            });
          }
          mockState.currentLevel = 'aal2';
          mockState.nextLevel = 'aal2';
          return { data: { access_token: 'mock-aal2' }, error: null };
        },
        unenroll: async ({ factorId }: { factorId: string }) => {
          mockState.unenrollCalls.push(factorId);
          mockState.factors = mockState.factors.filter((f) => f.id !== factorId);
          if (mockState.factors.length === 0) {
            mockState.currentLevel = 'aal1';
            mockState.nextLevel = 'aal1';
          }
          return { data: { id: factorId }, error: null };
        },
      },
    },
  };
}

(Module as unknown as { _load: (...args: unknown[]) => unknown })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request === 'server-only') return {};
  if (request === '@/lib/supabase/server' || request === '@/utils/supabase/server') {
    return {
      createClient: async () => createMockSupabaseServerClient(),
      getSupabaseAdminClient: () => ({
        from: () => ({
          insert: async (row: { user_id: string; action: string; details: Record<string, unknown> }) => {
            mockState.auditInserts.push(row);
            return { error: null };
          },
        }),
      }),
    };
  }
  if (request === '@/lib/security/api-rate-limit') {
    return {
      enforceApiRateLimit: async () => null,
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

import {
  decodeJwtAssuranceLevel,
  enforceSupabaseMfaAal2,
  getSupabaseMfaStatus,
  sanitizeTotpFactorList,
} from '@/lib/security/supabase-mfa';

const { GET: mfaGet, POST: mfaPost } = require('@/app/api/auth/mfa/route') as typeof import('@/app/api/auth/mfa/route');

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

test('enforceSupabaseMfaAal2 blocks AAL1 sessions with verified TOTP factors and unlocks only at AAL2', async () => {
  assert.equal(decodeJwtAssuranceLevel(makeFakeJwt({ aal: 'aal1' })), 'aal1');
  assert.equal(decodeJwtAssuranceLevel(makeFakeJwt({ aal: 'aal2' })), 'aal2');
  assert.equal(decodeJwtAssuranceLevel('not-a-jwt'), null);

  // Sanitization drops secrets or non-totp noise
  const sanitized = sanitizeTotpFactorList([
    { id: FACTOR_1, factor_type: 'totp', status: 'verified', friendly_name: 'Phone', secret: 'MUST_DROP' },
    { id: FACTOR_1, factor_type: 'totp', status: 'verified' },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal('secret' in (sanitized[0] as unknown as Record<string, unknown>), false);

  // Verified factor + AAL1 -> fail closed 403 MFA_AAL2_REQUIRED
  mockState.factors = [{ id: FACTOR_1, factor_type: 'totp', status: 'verified' }];
  mockState.currentLevel = 'aal1';
  mockState.nextLevel = 'aal2';
  const blocked = await enforceSupabaseMfaAal2(createMockSupabaseServerClient(), {
    allowWhenNoVerifiedFactors: true,
    actionLabel: 'create a withdrawal',
  });
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.code, 'MFA_AAL2_REQUIRED');
    assert.equal(blocked.httpStatus, 403);
  }

  // Verified factor + AAL2 -> allowed
  mockState.currentLevel = 'aal2';
  const allowed = await enforceSupabaseMfaAal2(createMockSupabaseServerClient(), {
    requireEnrollment: true,
  });
  assert.equal(allowed.ok, true);

  // No verified factor when enrollment is required -> 403 MFA_ENROLLMENT_REQUIRED
  mockState.factors = [];
  mockState.currentLevel = 'aal1';
  mockState.nextLevel = 'aal1';
  const needEnroll = await enforceSupabaseMfaAal2(createMockSupabaseServerClient(), {
    requireEnrollment: true,
  });
  assert.equal(needEnroll.ok, false);
  if (!needEnroll.ok) {
    assert.equal(needEnroll.code, 'MFA_ENROLLMENT_REQUIRED');
    assert.equal(needEnroll.httpStatus, 403);
  }
});

test('/api/auth/mfa route enforces enrollment, verifies TOTP to AAL2 without logging secrets, and blocks AAL1 unenroll', async () => {
  mockState.user = { id: '11111111-1111-4111-8111-111111111111', email: 'user@wayones.test' };
  mockState.currentLevel = 'aal1';
  mockState.nextLevel = 'aal1';
  mockState.factors = [];
  mockState.auditInserts = [];
  mockState.unenrollCalls = [];

  // 1. Enroll returns QR & URI (no-store), never logs secret into audit DB
  const enrollReq = new NextRequest('http://localhost/api/auth/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'enroll', friendlyName: 'Primary Phone' }),
  });
  const enrollRes = await mfaPost(enrollReq);
  assert.equal(enrollRes.status, 200);
  assert.equal(enrollRes.headers.get('cache-control'), 'no-store, max-age=0');
  const enrollJson = await enrollRes.json();
  assert.equal(enrollJson.factorId, FACTOR_1);
  assert.ok(String(enrollJson.otpauthUri).startsWith('otpauth://totp/WAYONES'));

  const auditSerialized = JSON.stringify(mockState.auditInserts);
  assert.equal(auditSerialized.includes('MOCKSECRETBASE32'), false);
  assert.equal(auditSerialized.includes('otpauth://'), false);

  // Add unverified factor to list, verify invalid code rejected
  mockState.factors = [{ id: FACTOR_1, factor_type: 'totp', status: 'unverified', friendly_name: 'Primary Phone' }];
  const badVerify = await mfaPost(new NextRequest('http://localhost/api/auth/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify', factorId: FACTOR_1, code: '000000' }),
  }));
  assert.equal(badVerify.status, 403);

  // 2. Verify valid code -> verified factor + AAL2
  const goodVerify = await mfaPost(new NextRequest('http://localhost/api/auth/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify', factorId: FACTOR_1, code: '654321' }),
  }));
  assert.equal(goodVerify.status, 200);
  const verifiedJson = await goodVerify.json();
  assert.equal(verifiedJson.hasVerifiedTotp, true);
  assert.equal(verifiedJson.aal2Satisfied, true);

  // 3. Downgrade session back to AAL1 -> unenroll verified factor must FAIL with 403 MFA_AAL2_REQUIRED
  mockState.currentLevel = 'aal1';
  const unenrollAal1 = await mfaPost(new NextRequest('http://localhost/api/auth/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'unenroll', factorId: FACTOR_1 }),
  }));
  assert.equal(unenrollAal1.status, 403);
  const unenrollAal1Json = await unenrollAal1.json();
  assert.equal(unenrollAal1Json.code, 'MFA_AAL2_REQUIRED');
  assert.equal(mockState.unenrollCalls.length, 0);

  // 4. Elevate session to AAL2 -> unenroll succeeds
  mockState.currentLevel = 'aal2';
  const unenrollAal2 = await mfaPost(new NextRequest('http://localhost/api/auth/mfa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'unenroll', factorId: FACTOR_1 }),
  }));
  assert.equal(unenrollAal2.status, 200);
  assert.deepEqual(mockState.unenrollCalls, [FACTOR_1]);

  // 5. GET status sanitizes response & works when authenticated
  const statusRes = await mfaGet(new NextRequest('http://localhost/api/auth/mfa'));
  assert.equal(statusRes.status, 200);
  const statusJson = await statusRes.json();
  assert.equal(statusJson.hasVerifiedTotp, false);
});

test('sensitive server routes and admin boundary wire enforceSupabaseMfaAal2 cleanly', () => {
  const wiredFiles = [
    'src/lib/server-admin-auth.ts',
    'src/lib/services/withdrawalService.ts',
    'src/app/api/wallet/transfer/route.ts',
    'src/app/api/p2p/trade/release/route.ts',
    'src/app/api/p2p/trades/[tradeId]/release/route.ts',
    'src/app/api/trades/[tradeId]/actions/route.ts',
    'src/app/api/auth/2fa/disable/route.ts',
    'src/app/api/admin/security/2fa/disable/route.ts',
  ];
  for (const rel of wiredFiles) {
    const src = readFileSync(rel, 'utf8');
    assert.match(src, /enforceSupabaseMfaAal2/, `${rel} must call enforceSupabaseMfaAal2`);
  }

  for (const uiFile of [
    'src/app/settings/page.tsx',
    'src/app/adminnarayan/security/admin-security-client.tsx',
    'src/app/auth/2fa/page.tsx',
  ]) {
    const uiSrc = readFileSync(uiFile, 'utf8');
    assert.match(uiSrc, /SupabaseMfaManager/, `${uiFile} must render SupabaseMfaManager`);
  }

  const mfaStatus = getSupabaseMfaStatus(createMockSupabaseServerClient());
  assert.ok(mfaStatus instanceof Promise);
});
