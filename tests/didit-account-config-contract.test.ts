import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { getDiditConfigurationReadiness, getDiditServerConfig } from '../src/lib/didit-config';

const keys = [
  'DIDIT_API_KEY','DIDIT_WORKFLOW_ID','DIDIT_APPLICATION_ID','DIDIT_API_URL',
  'DIDIT_ENVIRONMENT','DIDIT_WEBHOOK_SECRET','DIDIT_WEBHOOK_PREVIOUS_SECRET',
  'DIDIT_WORKFLOW_SETTINGS_UUID','DIDIT_RESPONSE_MINIMIZATION_CONFIRMED',
  'KYC_DOCUMENT_FINGERPRINT_SECRET',
  'NEXT_PUBLIC_SITE_URL','NEXT_PUBLIC_APP_URL','WAYONES_DISABLE_DIDIT_KYC','NODE_ENV',
] as const;
const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const WORKFLOW = '237880ce-0fd1-4313-8d1c-0e5fb6e499fa';
const WORKFLOW_SETTINGS = '8b367c38-5d67-4839-9f54-b724bb45ec64';
const APPLICATION = '81119e4a-6634-4ad9-af2e-02cda01559aa';
const WEBHOOK_SECRET = 'w'.repeat(64);
const FINGERPRINT_SECRET = 'f'.repeat(64);

function restoreEnv() {
  for (const key of keys) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
}
function setValidEnv() {
  process.env.NODE_ENV = 'test';
  process.env.WAYONES_DISABLE_DIDIT_KYC = 'false';
  process.env.DIDIT_ENVIRONMENT = 'live';
  process.env.DIDIT_API_KEY = 'didit-test-api-key-not-a-live-value';
  process.env.DIDIT_WORKFLOW_ID = WORKFLOW;
  process.env.DIDIT_WORKFLOW_SETTINGS_UUID = WORKFLOW_SETTINGS;
  process.env.DIDIT_APPLICATION_ID = APPLICATION;
  process.env.DIDIT_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED = 'true';
  process.env.KYC_DOCUMENT_FINGERPRINT_SECRET = FINGERPRINT_SECRET;
  process.env.DIDIT_API_URL = 'https://verification.didit.me/v3';
  process.env.NEXT_PUBLIC_SITE_URL = 'https://wayones.example';
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.DIDIT_WEBHOOK_PREVIOUS_SECRET;
}

test('Didit server config uses credentials, stable workflow/app IDs and trusted callback origin', () => {
  setValidEnv();
  try {
    assert.deepEqual(getDiditServerConfig(), {
      apiKey: 'didit-test-api-key-not-a-live-value',
      workflowId: WORKFLOW,
      workflowSettingsUuid: WORKFLOW_SETTINGS,
      applicationId: APPLICATION,
      environment: 'live',
      apiBaseUrl: 'https://verification.didit.me/v3',
      sessionUrl: 'https://verification.didit.me/v3/session/',
      callbackUrl: 'https://wayones.example/dashboard/kyc/callback',
    });
  } finally { restoreEnv(); }
});

test('missing credentials, IDs, webhook secret or callback origin fail closed', () => {
  setValidEnv(); try { delete process.env.DIDIT_API_KEY; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.DIDIT_WORKFLOW_ID; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.DIDIT_WORKFLOW_SETTINGS_UUID; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.DIDIT_RESPONSE_MINIMIZATION_CONFIRMED; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.KYC_DOCUMENT_FINGERPRINT_SECRET; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.DIDIT_APPLICATION_ID; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.DIDIT_WEBHOOK_SECRET; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
  setValidEnv(); try { delete process.env.NEXT_PUBLIC_SITE_URL; assert.equal(getDiditServerConfig(), null); } finally { restoreEnv(); }
});

test('Didit config rejects untrusted API URLs, invalid UUIDs and weak webhook secrets', () => {
  setValidEnv();
  try {
    for (const badUrl of [
      'http://verification.didit.me/v3',
      'https://attacker.example/v3',
      'https://verification.didit.me:8443/v3',
      'https://user:pass@verification.didit.me/v3',
      'https://verification.didit.me/v2',
      'https://verification.didit.me/v3?redirect=https://attacker.example',
    ]) {
      process.env.DIDIT_API_URL = badUrl;
      assert.equal(getDiditServerConfig(), null, badUrl);
      setValidEnv();
    }
    process.env.DIDIT_WORKFLOW_ID = 'workflow-from-current-account';
    assert.equal(getDiditServerConfig(), null);
    setValidEnv();
    process.env.DIDIT_WORKFLOW_SETTINGS_UUID = 'not-a-uuid';
    assert.equal(getDiditServerConfig(), null);
    setValidEnv();
    process.env.KYC_DOCUMENT_FINGERPRINT_SECRET = 'short';
    assert.equal(getDiditServerConfig(), null);
    setValidEnv();
    process.env.DIDIT_WEBHOOK_SECRET = 'short';
    assert.equal(getDiditServerConfig(), null);
  } finally { restoreEnv(); }
});

test('previous webhook secret must be strong and distinct from the current key', () => {
  setValidEnv();
  try {
    process.env.DIDIT_WEBHOOK_PREVIOUS_SECRET = WEBHOOK_SECRET;
    assert.equal(getDiditServerConfig(), null);
    setValidEnv();
    process.env.DIDIT_WEBHOOK_PREVIOUS_SECRET = 'short';
    assert.equal(getDiditServerConfig(), null);
  } finally { restoreEnv(); }
});

test('production rejects sandbox mode and emergency disable always closes initiation', () => {
  setValidEnv();
  try {
    process.env.NODE_ENV = 'production';
    process.env.DIDIT_ENVIRONMENT = 'sandbox';
    assert.equal(getDiditServerConfig(), null);
    setValidEnv();
    process.env.WAYONES_DISABLE_DIDIT_KYC = 'true';
    assert.equal(getDiditServerConfig(), null);
    assert.equal(getDiditConfigurationReadiness().status, 'disabled');
  } finally { restoreEnv(); }
});

test('readiness exposes configured booleans, never credential values', () => {
  setValidEnv();
  try {
    const result = getDiditConfigurationReadiness();
    const serialized = JSON.stringify(result);
    assert.equal(result.ready, true);
    assert.equal(result.provider, 'didit');
    assert.equal(result.configured.api_key, true);
    assert.equal(result.configured.webhook_secret, true);
    assert.equal(result.configured.workflow_settings_uuid, true);
    assert.equal(result.configured.response_minimization_confirmed, true);
    assert.equal(result.configured.document_fingerprint_secret, true);
    assert.equal(serialized.includes(process.env.DIDIT_API_KEY!), false);
    assert.equal(serialized.includes(WEBHOOK_SECRET), false);
    assert.equal(serialized.includes(FINGERPRINT_SECRET), false);
  } finally { restoreEnv(); }
});

test('legacy and opaque webhook routes delegate to the signed Didit handler', () => {
  for (const path of [
    'src/app/api/didit/webhook/route.ts',
    'src/app/api/kyc/webhook/route.ts',
    'src/app/[webhookPathToken]/webhook/didit/route.ts',
  ]) {
    const alias = readFileSync(path, 'utf8');
    assert.ok(alias.includes('POST as handleDiditWebhook'), path);
    assert.ok(alias.includes('return handleDiditWebhook(req)'), path);
  }
});

test('deployment variable names are documented without embedded secrets', () => {
  const env = readFileSync('.env.example', 'utf8');
  for (const key of [
    'DIDIT_API_KEY=','DIDIT_APPLICATION_ID=','DIDIT_WORKFLOW_ID=','DIDIT_API_URL=',
    'DIDIT_ENVIRONMENT=','DIDIT_WEBHOOK_SECRET=','NEXT_PUBLIC_SITE_URL=',
    'DIDIT_WORKFLOW_SETTINGS_UUID=','DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=',
    'KYC_DOCUMENT_FINGERPRINT_SECRET=',
  ]) assert.ok(env.includes(key), key);
  assert.doesNotMatch(env, /DIDIT_API_KEY=.{8,}/);
  assert.doesNotMatch(env, /DIDIT_WEBHOOK_SECRET=.{8,}/);
});
