import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync('src/app/api/kyc/initiate/route.ts', 'utf8');
const config = readFileSync('src/lib/didit-config.ts', 'utf8');

test('Didit config is validated before any database write or provider session creation', () => {
  const guard = source.indexOf('if (!diditReadiness.ready || !diditConfig)');
  const profileRead = source.indexOf(".from('profiles')");
  const providerRequest = source.indexOf('res = await fetch(targetUrl');
  assert.ok(guard >= 0);
  assert.ok(profileRead > guard);
  assert.ok(providerRequest > profileRead);
  assert.ok(!source.includes('saveKycAddressToB2'));
  assert.ok(!source.includes('kyc_documents_b2_key'));
});

test('workflow, application and environment come from deployment config', () => {
  assert.ok(config.includes('env.DIDIT_WORKFLOW_ID?.trim()'));
  assert.ok(config.includes('env.DIDIT_APPLICATION_ID?.trim()'));
  assert.ok(!source.includes('DIDIT_WORKFLOW_ID ||'));
  assert.ok(source.includes('workflow_id: workflowId'));
  assert.ok(source.includes("callback_method: 'initiator'"));
});

test('browser initiation accepts only the authenticated user reference, never document PII', () => {
  assert.ok(source.includes("const allowedBodyKeys = new Set(['userId'])"));
  assert.ok(source.includes('unsupportedFields.length > 0'));
  for (const field of ['docNumber', 'document_number', 'document_image', 'address', 'postalCode']) {
    assert.ok(!source.includes('body.' + field), field);
  }
});

test('Didit reserves an attempt before provider billing and atomically finalizes session registration', () => {
  const reservation = source.indexOf("supabase.rpc(");
  const reserveName = source.indexOf("'reserve_didit_kyc_session_initiation'");
  const providerRequest = source.indexOf('res = await fetch(targetUrl');
  const finalizeName = source.indexOf("'finalize_didit_kyc_session_initiation'");
  assert.ok(reserveName > reservation && providerRequest > reserveName);
  assert.ok(finalizeName > providerRequest);
  assert.ok(source.includes('p_actor_id: user.id'));
  assert.ok(source.includes('p_lease_token: currentReservation.leaseToken'));
  assert.ok(source.includes('releaseInitiationReservation'));
  assert.ok(source.includes("'PROVIDER_REQUEST_FAILED'"));
  assert.ok(source.includes("'PROVIDER_RESPONSE_INVALID'"));
  assert.ok(source.includes("'PROVIDER_SESSION_UNTRUSTED'"));
  assert.ok(source.includes("'REQUEST_ABORTED'"));
  assert.ok(source.includes("redirect: 'error'"));
  assert.ok(source.includes("cache: 'no-store'"));
  assert.ok(source.includes('wayones_kyc_initiation_reservation_id'));
  assert.ok(source.includes("parsedSessionUrl.protocol !== 'https:'"));
  assert.ok(source.includes("sessionHost === 'verify.didit.me'"));
  assert.ok(source.includes('readDiditSessionResponse'));
  assert.ok(source.includes('AbortSignal.timeout(15_000)'));
});

test('legacy initiation aliases pass the actual request to the canonical handler', () => {
  for (const path of ['src/app/api/didit/verify/route.ts', 'src/app/api/verify/route.ts']) {
    const route = readFileSync(path, 'utf8');
    assert.ok(route.includes('return initiateKyc(req)'), path);
  }
});

test('settings UI never reports submission when KYC response failed', () => {
  const settings = readFileSync('src/app/settings/page.tsx', 'utf8');
  assert.ok(settings.includes('Your KYC has not been submitted'));
  assert.ok(settings.indexOf('if (!res.ok)') < settings.indexOf('setIsKycSubmitted(true)'));
});
