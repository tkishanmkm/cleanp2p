import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const initiate = read('src/app/api/kyc/initiate/route.ts');
const webhook = read('src/app/api/webhooks/didit/route.ts');
const sync = read('src/app/api/kyc/sync/route.ts');
const providerInitiationAliases = [
  'src/app/api/didit/verify/route.ts',
].map(read);
const providerWebhookAliases = [
  'src/app/api/didit/webhook/route.ts',
  'src/app/[webhookPathToken]/webhook/didit/route.ts',
  'src/app/api/kyc/webhook/route.ts',
].map(read);
const callback = read('src/app/dashboard/kyc/callback/page.tsx');
const button = read('src/components/KYCVerifyButton.tsx');
const identity = read('src/app/(full-page)/settings/identity/page.tsx');

test('KYC initiation is permanently disabled and contains no provider client', () => {
  assert.match(initiate, /KYC_PROVIDER_DISABLED/);
  assert.match(initiate, /status:\s*503/);
  assert.doesNotMatch(initiate, /DIDIT_API_KEY|DIDIT_WORKFLOW_ID|verification\.didit\.me|getDiditServerConfig|fetch\(/i);
});

test('legacy provider initiation aliases remain disabled and create no sessions', () => {
  for (const route of providerInitiationAliases) {
    assert.match(route, /KYC_PROVIDER_DISABLED/);
    assert.match(route, /status:\s*503/);
    assert.doesNotMatch(route, /DIDIT_API_KEY|DIDIT_WORKFLOW_ID|verification\.didit\.me|getDiditServerConfig|fetch\(/i);
  }
});

test('all historic provider webhook endpoints are inert tombstones', () => {
  assert.match(webhook, /KYC_PROVIDER_RETIRED/);
  assert.match(webhook, /status:\s*410/);
  assert.doesNotMatch(webhook, /crypto|createClient|readRequestBody|finishEventClaim|fetch\(/);
  for (const route of providerWebhookAliases) {
    assert.match(route, /KYC_PROVIDER_RETIRED/);
    assert.match(route, /status:\s*410/);
    assert.doesNotMatch(route, /handleDiditWebhook|diditWebhookPost|initiateKyc/);
  }
});

test('KYC sync is a local read-only profile lookup and never polls a provider', () => {
  assert.match(sync, /state_source:\s*'stored_profile_only'/);
  assert.match(sync, /provider_check:\s*'disabled'/);
  assert.doesNotMatch(sync, /DIDIT_API_KEY|DIDIT_API_URL|verification\.didit\.me|fetch\(/i);
});

test('the applicant UI does not advertise a provider, fresh biometrics, or an external session', () => {
  assert.doesNotMatch(button, /@didit-protocol\/sdk-web|DiditSdk|window\.location\.href|verify\.didit\.me/);
  assert.doesNotMatch(identity, /verify\.didit\.me|DiditSdk|@didit-protocol/);
  assert.doesNotMatch(callback, /Your identity documents and biometric liveness checks have been verified/);
  assert.match(callback, /existing approved verification record/i);
});
