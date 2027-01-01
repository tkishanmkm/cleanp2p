import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(path, 'utf8');
const initiate = read('src/app/api/kyc/initiate/route.ts');
const webhook = read('src/app/api/webhooks/didit/route.ts');
const sync = read('src/app/api/kyc/sync/route.ts');
const readiness = read('src/app/api/kyc/provider-readiness/route.ts');
const supportGrant = read('src/app/api/admin/support-admins/grant-kyc-retries/route.ts');
const button = read('src/components/KYCVerifyButton.tsx');
const callback = read('src/app/dashboard/kyc/callback/page.tsx');
const identity = read('src/app/(full-page)/settings/identity/page.tsx');

test('the emergency Didit kill switch fails initiation closed without contacting the provider', () => {
  assert.match(initiate, /WAYONES_DISABLE_DIDIT_KYC/);
  assert.match(initiate, /KYC_PROVIDER_DISABLED/);
  assert.match(initiate, /status: 503/);
  assert.match(initiate, /Cache-Control/);
  assert.ok(initiate.indexOf('WAYONES_DISABLE_DIDIT_KYC') < initiate.indexOf('fetch(targetUrl'));
});

test('Didit initiation requires complete server config and hosted document capture', () => {
  assert.match(initiate, /getDiditConfigurationReadiness/);
  assert.match(initiate, /getDiditServerConfig/);
  assert.match(initiate, /DIDIT_CONFIGURATION_NOT_READY/);
  assert.match(initiate, /workflow_id: workflowId/);
  assert.match(initiate, /vendor_data: userId/);
  assert.match(initiate, /callback_method: 'initiator'/);
  assert.doesNotMatch(initiate, /saveKycAddressToB2|kyc_documents_b2_key/);
  assert.match(initiate, /allowedBodyKeys = new Set\(\['userId'\]\)/);
});

test('Didit webhook requires freshness, HMAC, session ownership, app/workflow/environment and feature-level approval', () => {
  assert.match(webhook, /DIDIT_WEBHOOK_SECRET/);
  assert.match(webhook, /x-signature-v2/);
  assert.match(webhook, /crypto\.timingSafeEqual/);
  assert.match(webhook, /Math\.abs\(Date\.now\(\) \/ 1000 - ts\) > 300/);
  assert.match(webhook, /claim_didit_webhook_event/);
  assert.match(webhook, /apply_didit_webhook_state/);
  assert.match(webhook, /DIDIT_APPLICATION_ID/);
  assert.match(webhook, /DIDIT_WORKFLOW_ID/);
  assert.match(webhook, /parsed\.environment !== expectedEnvironment/);
  assert.match(webhook, /const payloadUserId = parsed\.vendor_data/);
  assert.match(webhook, /assessDiditApproval/);
  assert.match(webhook, /automatic_approval_blocked/);
  assert.match(webhook, /missing_features/);
});

test('Didit status polling uses the validated server config and never mutates KYC state', () => {
  assert.match(sync, /getDiditServerConfig/);
  assert.match(sync, /diditConfig\.apiBaseUrl/);
  assert.match(sync, /redirect: 'error'/);
  assert.match(sync, /AbortSignal\.timeout/);
  assert.doesNotMatch(sync, /process\.env\.DIDIT_API_URL|process\.env\.DIDIT_API_KEY/);
  assert.doesNotMatch(sync, /\.update\(|\.rpc\(/);
});

test('readiness endpoint reports only local Didit configuration, not a self-hosted KYCAML provider', () => {
  assert.match(readiness, /getDiditConfigurationReadiness/);
  assert.match(readiness, /environment_configuration_only/);
  assert.match(readiness, /provider: 'didit'/);
  assert.doesNotMatch(readiness, /KYCAML|kycaml/i);
});

test('Support Admin retry grants require signed emergency 2FA and Didit config', () => {
  assert.match(supportGrant, /requireSupport2FA: true/);
  assert.match(supportGrant, /auth\.emergencySessionId/);
  assert.match(supportGrant, /getDiditConfigurationReadiness/);
  assert.match(supportGrant, /DIDIT_CONFIGURATION_NOT_READY/);
  assert.ok(supportGrant.indexOf('getDiditConfigurationReadiness') < supportGrant.indexOf('grant_support_admin_kyc_retries'));
});

test('customer UI starts hosted Didit session and callback requires both verified flags', () => {
  assert.match(button, /\/api\/kyc\/initiate/);
  assert.match(button, /isAllowedDiditVerificationUrl/);
  assert.match(button, /window\.location\.assign/);
  assert.match(button, /attempts >= 3/);
  assert.match(callback, /profile\?\.is_verified === true && profile\?\.id_verified === true/);
  assert.match(identity, /Didit identity verification/);
  assert.match(identity, /Didit.s hosted flow/);
});

test('active source tree no longer contains a self-hosted KYCAML adapter', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = dir + '/' + entry.name;
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
    }
  };
  walk('src');
  const matches = files.filter((file) => /KYCAML|Kycaml|kycaml/.test(read(file)));
  assert.deepEqual(matches, []);
});
