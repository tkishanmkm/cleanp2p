import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/webhooks/didit/route.ts', 'utf8');

test('Didit V2 and V1 key rotation use distinct previous headers and the previous secret', () => {
  assert.match(route, /const sigV2Previous = \(req\.headers\.get\('x-signature-v2-previous'\)/);
  assert.match(route, /const sigV1Previous = \(req\.headers\.get\('x-signature-previous'\)/);
  assert.match(route, /expectedV2Previous[\s\S]*createHmac\('sha256', previousWebhookSecret\)[\s\S]*canonicalV2/);
  assert.match(route, /expectedV1Previous[\s\S]*createHmac\('sha256', previousWebhookSecret\)[\s\S]*update\(raw, 'utf8'\)/);
  assert.match(route, /matchesHmacHex\(sigV2Previous, expectedV2Previous\)/);
  assert.match(route, /matchesHmacHex\(sigV1Previous, expectedV1Previous\)/);
  assert.match(route, /createHmac\('sha256', webhookSecret\)[\s\S]*canonicalV2/);
  assert.match(route, /createHmac\('sha256', webhookSecret\)[\s\S]*update\(raw, 'utf8'\)/);
  assert.match(route, /previousWebhookSecret === webhookSecret/);
});

test('Didit V3 event type is handled before status and data.updated never changes KYC status', () => {
  const typeIndex = route.indexOf("const webhookType = typeof parsed.webhook_type");
  const dataBranchIndex = route.indexOf("if (webhookType === 'data.updated')");
  const statusMapIndex = route.indexOf('const DIDIT_STATUS_MAP');
  assert.ok(typeIndex >= 0 && dataBranchIndex > typeIndex && statusMapIndex > dataBranchIndex);
  const dataBranch = route.slice(dataBranchIndex, statusMapIndex);
  assert.match(dataBranch, /finishEventClaim\(true\)/);
  assert.match(dataBranch, /status_changed: false/);
  assert.doesNotMatch(dataBranch, /applyEventState\(/);
  assert.doesNotMatch(dataBranch, /kyc_status:/);
});

test('Didit status mapping is exact and unknown provider statuses are acknowledged without mutation', () => {
  assert.match(route, /new Map<string, string>\(\[/);
  assert.ok(route.includes("['Approved', 'approved']"));
  assert.ok(route.includes("['Declined', 'declined']"));
  assert.ok(route.includes("['In Review', 'in_review']"));
  assert.ok(route.includes("['Kyc Expired', 'kyc_expired']"));
  assert.match(route, /DIDIT_STATUS_MAP\.get\(rawStatus\) \|\| 'unknown'/);
  const unknownBranchIndex = route.indexOf("if (overallStatus === 'unknown')");
  const decisionBranchIndex = route.indexOf('const decisionWarnings', unknownBranchIndex);
  const unknownBranch = route.slice(unknownBranchIndex, decisionBranchIndex);
  assert.match(unknownBranch, /finishEventClaim\(true\)/);
  assert.match(unknownBranch, /ignored: 'unmapped_status'/);
  assert.doesNotMatch(unknownBranch, /applyEventState\(/);
  assert.doesNotMatch(unknownBranch, /kyc_status:/);
  assert.doesNotMatch(route, /eventName\.includes\('approved'\)|eventName\.includes\('declined'\)/);
});

test('Didit webhook rejects malformed UTF-8 and signs the exact canonical or raw body', () => {
  assert.match(route, /new TextDecoder\('utf-8', \{ fatal: true \}\)/);
  assert.match(route, /Invalid UTF-8 webhook body/);
  assert.match(route, /createHmac\('sha256', webhookSecret\)[\s\S]*update\(canonicalV2, 'utf8'\)/);
  assert.match(route, /createHmac\('sha256', webhookSecret\)[\s\S]*update\(raw, 'utf8'\)/);
  assert.match(route, /crypto\.timingSafeEqual\(expected, supplied\)/);
});

test('Didit current and previous signing secrets are strong, distinct and never logged', () => {
  assert.match(route, /isStrongInternalSecret\(webhookSecret\)/);
  assert.match(route, /isStrongInternalSecret\(previousWebhookSecret\)/);
  assert.match(route, /previousWebhookSecret === webhookSecret/);
  assert.doesNotMatch(route, /console\.(?:log|warn|error)\([^\n]*(?:webhookSecret|previousWebhookSecret)/);
});
