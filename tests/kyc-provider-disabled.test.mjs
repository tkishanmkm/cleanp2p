import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const config = read('src/lib/didit-config.ts');
const initiate = read('src/app/api/kyc/initiate/route.ts');
const webhook = read('src/app/api/webhooks/didit/route.ts');
const sync = read('src/app/api/kyc/sync/route.ts');
const button = read('src/components/KYCVerifyButton.tsx');
const identity = read('src/app/(full-page)/settings/identity/page.tsx');

test('production kill switch blocks Didit configuration and initiation before applicant data is processed', () => {
  assert.match(config, /WAYONES_DISABLE_DIDIT_KYC/);
  assert.match(initiate, /WAYONES_DISABLE_DIDIT_KYC/);
  assert.match(initiate, /KYC_PROVIDER_DISABLED/);
  assert.ok(initiate.indexOf('WAYONES_DISABLE_DIDIT_KYC') < initiate.indexOf('readBoundedBody(req)'));
  assert.ok(initiate.indexOf('WAYONES_DISABLE_DIDIT_KYC') < initiate.indexOf('saveKycAddressToB2'));
});

test('production kill switch rejects Didit webhooks before reading bodies or touching persisted state', () => {
  assert.match(webhook, /WAYONES_DISABLE_DIDIT_KYC/);
  assert.match(webhook, /status:\s*410/);
  assert.ok(webhook.indexOf('WAYONES_DISABLE_DIDIT_KYC') < webhook.indexOf('readRequestBodyBounded(req)'));
  assert.ok(webhook.indexOf('WAYONES_DISABLE_DIDIT_KYC') < webhook.indexOf('getSupabaseClient()'));
});

test('status synchronization never polls the provider while the kill switch is active', () => {
  assert.match(sync, /providerDisabled/);
  assert.match(sync, /provider_check: providerCheck/);
  assert.match(sync, /provider_disabled: providerDisabled/);
  assert.match(sync, /if \(!providerDisabled && apiKey && typeof sessionId === 'string'/);
});

test('applicant UI does not load the paid SDK, redirect to an external session, or expose a stale provider link', () => {
  assert.doesNotMatch(button, /@didit-protocol\/sdk-web|DiditSdk|window\.location\.href/);
  assert.doesNotMatch(identity, /verify\.didit\.me/);
});
