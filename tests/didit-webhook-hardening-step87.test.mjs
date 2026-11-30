import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');

const route = read('src/app/api/webhooks/didit/route.ts');
const pathAlias = read('src/app/[webhookPathToken]/webhook/didit/route.ts');
const claimMigration = read('supabase/migrations/20261129173000_didit_webhook_lease_retry_window.sql');
const envExample = read('.env.example');

test('Didit accepts current and separately configured previous HMAC secrets only through matching previous headers', () => {
  assert.match(route, /DIDIT_WEBHOOK_SECRET\?\.trim\(\)/);
  assert.match(route, /isStrongInternalSecret\(webhookSecret\)/);
  assert.match(route, /DIDIT_WEBHOOK_PREVIOUS_SECRET\?\.trim\(\)/);
  assert.match(route, /previousWebhookSecret === webhookSecret/);
  assert.match(route, /x-signature-v2-previous/);
  assert.match(route, /x-signature-previous/);
  assert.match(route, /matchesHmacHex\(sigV2Previous, expectedV2Previous\)/);
  assert.match(route, /matchesHmacHex\(sigV1Previous, expectedV1Previous\)/);
  assert.match(route, /Never try a current signature header with the previous key/);
  assert.match(envExample, /DIDIT_WEBHOOK_PREVIOUS_SECRET=/);
});

test('Didit verifies exact UTF-8 raw bytes and rejects malformed UTF-8 bodies', () => {
  assert.match(route, /new TextDecoder\('utf-8', \{ fatal: true \}\)\.decode\(rawBytes\)/);
  assert.match(route, /InvalidDiditWebhookEncodingError/);
  assert.match(route, /Invalid UTF-8 webhook body/);
  assert.match(route, /\.update\(raw, 'utf8'\)/);
});

test('Didit retries retain event identity when delivery timestamps change', () => {
  assert.match(route, /delete stablePayload\.timestamp/);
  assert.match(route, /delete stablePayload\.created_at/);
  assert.match(route, /const eventKey = eventId \|\|/);
  assert.match(claimMigration, /INTERVAL '30 seconds'/);
  assert.match(claimMigration, /pg_advisory_xact_lock/);
  assert.match(claimMigration, /v_existing\.payload_digest <> p_payload_digest/);
  assert.match(claimMigration, /v_existing\.status = 'PROCESSED'/);
});

test('Didit data.updated events never re-run status transitions or clear an existing decision', () => {
  assert.match(route, /webhookType === 'data\.updated'[\s\S]*finishEventClaim\(true\)[\s\S]*status_changed: false/);
  assert.match(route, /webhookType !== 'status\.updated'/);
});

test('Didit status processing uses an exhaustive exact-case provider status map', () => {
  assert.match(route, /'Approved': 'approved'/);
  assert.match(route, /'Declined': 'declined'/);
  assert.match(route, /'In Review': 'in_review'/);
  assert.match(route, /'Resubmitted': 'resubmitted'/);
  assert.match(route, /'Kyc Expired': 'kyc_expired'/);
  assert.match(route, /'Abandoned': 'abandoned'/);
  assert.match(route, /'Expired': 'expired'/);
  assert.match(route, /'In Progress': 'in_progress'/);
  assert.match(route, /'Not Started': 'not_started'/);
  assert.match(route, /'Awaiting User': 'awaiting_user'/);
  assert.match(route, /const overallStatus = DIDIT_STATUS_MAP\[rawStatus\] \|\| 'unknown'/);
  assert.doesNotMatch(route, /eventName\.includes\('(approved|declined|rejected|review|submitted)'\)/);
});

test('Didit persists only bounded, redacted decision warning metadata and resubmission node identifiers', () => {
  assert.match(route, /parsed\.decision\.warnings\.slice\(0, 50\)/);
  assert.match(route, /feature: safeProviderText\(warning\?\.feature, 64\)/);
  assert.match(route, /risk: safeProviderText\(warning\?\.risk, 48\)/);
  assert.match(route, /log_type: safeProviderText\(warning\?\.log_type, 32\)/);
  assert.match(route, /node_id: safeProviderText\(warning\?\.node_id, 128\)/);
  assert.match(route, /rawResubmitNodes\.slice\(0, 40\)/);
  assert.doesNotMatch(route, /long_description|short_description/);
});

test('the existing opaque Didit destination path is routed through the canonical signed handler', () => {
  assert.match(pathAlias, /webhookPathToken/);
  assert.match(pathAlias, /\^\[A-Za-z0-9_\-\]\{32,128\}\$/);
  assert.match(pathAlias, /return handleDiditWebhook\(req\)/);
  assert.match(pathAlias, /routing compatibility only, not authentication/);
  assert.match(route, /registeredOwners\.size !== 1/);
  assert.match(route, /String\(payloadUserId\) !== userId/);
});
