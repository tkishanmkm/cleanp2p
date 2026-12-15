import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const initiation = read('../src/app/api/kyc/initiate/route.ts');
const webhook = read('../src/app/api/webhooks/didit/route.ts');
const button = read('../src/components/KYCVerifyButton.tsx');
const identity = read('../src/app/(full-page)/settings/identity/page.tsx');
const migration = read('../supabase/migrations/20261201055134_remove_automatic_kyc_retry_reset.sql');
const hardenedMigration = read('../supabase/migrations/20261201060420_harden_kyc_retry_counter_and_approved_identity_gate.sql');

test('KYC initiation stays fail-closed while no provider has production approval', () => {
  assert.ok(initiation.includes('KYC_PROVIDER_DISABLED'));
  assert.ok(initiation.includes('status: 503'));
  assert.ok(initiation.includes('Cache-Control'));
  assert.ok(initiation.includes('existing account restrictions remain in force'));
  assert.ok(!initiation.includes('createKycamlVerificationSession'));
  assert.ok(!initiation.includes('.rpc('));
});

test('retired Didit webhooks cannot change a user KYC decision', () => {
  assert.ok(webhook.includes('KYC_PROVIDER_RETIRED'));
  assert.ok(webhook.includes('status: 410'));
  assert.ok(webhook.includes('Cache-Control'));
  assert.ok(!webhook.includes('getSupabaseAdminClient'));
  assert.ok(!webhook.includes('.rpc('));
  assert.ok(!webhook.includes('.update('));
});

test('KYC retry counters do not reset with elapsed time and approved identity stays protected', () => {
  assert.ok(migration.includes('Retry allowance is support-controlled'));
  const lastAttemptRule = migration.match(/v_last_attempt[\s\S]{0,250}/);
  assert.ok(!lastAttemptRule || !lastAttemptRule[0].includes('kyc_attempts=0'));
  assert.ok(hardenedMigration.includes('greatest(coalesce(p.kyc_attempts'));
  assert.ok(hardenedMigration.includes('coalesce(p.kyc_retry_count,0)'));
  assert.ok(hardenedMigration.includes('v_locked OR v_attempts >= 3'));
  assert.ok(hardenedMigration.includes("v_current_status IN ('approved','verified') OR v_is_verified OR v_id_verified"));
});

test('customer UI clearly shows provider unavailability and support after the attempt limit', () => {
  assert.ok(button.includes('attempts >= 3'));
  assert.ok(button.includes('Contact Support'));
  assert.ok(button.includes('temporarily disabled Didit'));
  assert.ok(button.includes('kyc_provider_disabled'));
  assert.ok(button.includes('kyc_limit_exceeded'));
  assert.ok(identity.includes('Free identity verification availability'));
  assert.ok(identity.includes('free self-hosted replacement has not been validated for production use'));
});
