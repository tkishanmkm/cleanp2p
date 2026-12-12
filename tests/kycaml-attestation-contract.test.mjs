import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const webhook = readFileSync('src/app/api/webhooks/didit/route.ts', 'utf8');
const envExample = readFileSync('.env.example', 'utf8');
const transferRoute = readFileSync('src/app/api/wallet/transfer/route.ts', 'utf8');
const withdrawalService = readFileSync('src/lib/services/withdrawalService.ts', 'utf8');
const depositRoute = readFileSync('src/app/api/wallet/deposit/route.ts', 'utf8');

test('KYCAML attestation is opt-in and disabled by default', () => {
  assert.match(webhook, /WAYONES_ENABLE_KYCAML_SYNC\?\.trim\(\)\.toLowerCase\(\) === 'true'/);
  assert.match(envExample, /WAYONES_ENABLE_KYCAML_SYNC=false/);
});

test('attestation is sent only after the signed Didit state transition', () => {
  const atomicApply = webhook.indexOf("supabase.rpc('apply_didit_webhook_state'");
  const sync = webhook.indexOf('const attestationSync = await syncKycAmlAttestation(');
  assert.ok(atomicApply >= 0);
  assert.ok(sync > atomicApply);
  assert.match(webhook, /eventClaim = null;[\s\S]{0,500}syncKycAmlAttestation/);
});

test('only pseudonymous and hashed identity references are sent to KYCAML', () => {
  const start = webhook.indexOf('async function syncKycAmlAttestation');
  const end = webhook.indexOf('\n}', start);
  assert.ok(start >= 0 && end > start);
  const helper = webhook.slice(start, end);
  assert.match(helper, /external_user_ref: userId/);
  assert.match(helper, /provider_session_sha256: providerSessionSha256/);
  assert.match(helper, /source_event_sha256: eventDigest\.toLowerCase\(\)/);
  assert.match(helper, /crypto\.createHash\('sha256'\)/);
  assert.doesNotMatch(helper, /document_number|date_of_birth|full_name|address:|image|base64/i);
  assert.doesNotMatch(helper, /JSON\.stringify\(parsed\)|JSON\.stringify\(decision\)/);
});

test('KYCAML calls are HTTPS-only, bounded, authenticated and no-store', () => {
  const start = webhook.indexOf('async function syncKycAmlAttestation');
  const end = webhook.indexOf('\n}', start);
  const helper = webhook.slice(start, end);
  assert.match(helper, /base\.protocol !== 'https:'/);
  assert.match(helper, /X-KYCAML-API-KEY/);
  assert.match(helper, /setTimeout\(\(\) => controller\.abort\(\), 5000\)/);
  assert.match(helper, /cache: 'no-store'/);
});

test('duplicate signed webhook deliveries can retry an incomplete attestation', () => {
  const duplicate = webhook.indexOf("if (claimResult.status === 'duplicate')");
  const end = webhook.indexOf("if (claimResult.status === 'conflict')", duplicate);
  const block = webhook.slice(duplicate, end);
  assert.match(block, /didit_session_id/);
  assert.match(block, /kyc_vendor_session_id/);
  assert.match(block, /syncKycAmlAttestation/);
  assert.match(block, /status: 503/);
});

test('wallet execution routes remain untouched by the KYC attestation-only patch', () => {
  assert.match(envExample, /KYCAML_API_KEY=/);
  assert.match(webhook, /does not approve or authorize any wallet transaction/);
  assert.doesNotMatch(transferRoute, /KYCAML|kycaml/i);
  assert.doesNotMatch(withdrawalService, /KYCAML|kycaml/i);
  assert.doesNotMatch(depositRoute, /KYCAML|kycaml/i);
});
