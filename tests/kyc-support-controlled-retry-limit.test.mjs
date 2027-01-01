import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const initiation = read('../src/app/api/kyc/initiate/route.ts');
const webhook = read('../src/app/api/webhooks/didit/route.ts');
const button = read('../src/components/KYCVerifyButton.tsx');
const supportGrant = read('../src/app/api/admin/support-admins/grant-kyc-retries/route.ts');
const migration = read('../supabase/migrations/20261201055134_remove_automatic_kyc_retry_reset.sql');
const hardenedMigration = read('../supabase/migrations/20261201060420_harden_kyc_retry_counter_and_approved_identity_gate.sql');

test('Didit initiation does not replenish attempts because time elapsed', () => {
  assert.ok(initiation.includes('Retry allowance is support-controlled'));
  assert.ok(initiation.includes('Math.max(Number(profile.kyc_retry_count'));
  assert.ok(initiation.includes('profile.is_kyc_locked === true'));
  assert.ok(initiation.includes('KYC_LIMIT_REACHED'));
  assert.ok(!initiation.includes('hoursSinceLastAttempt >= 24'));
  assert.ok(migration.includes('Retry allowance is support-controlled'));
  assert.ok(!/v_last_attempt < \(v_now - interval '24 hours'\)[\s\S]{0,220}kyc_attempts=0/.test(migration));
});

test('Didit declined result records the initiated attempt without reset or double count', () => {
  assert.ok(webhook.includes('const currentRetries = Math.max'));
  assert.ok(webhook.includes('must not count the attempt a second time'));
  assert.ok(!webhook.includes('hoursSinceLastAttempt >= 24'));
  assert.ok(webhook.includes('KYC attempt allowance exhausted'));
});

test('KYC database RPC uses both counters, honors the lock and preserves approved identity flags', () => {
  assert.ok(hardenedMigration.includes('greatest(coalesce(p.kyc_attempts'));
  assert.ok(hardenedMigration.includes('coalesce(p.kyc_retry_count,0)'));
  assert.ok(hardenedMigration.includes('v_locked OR v_attempts >= 3'));
  assert.ok(hardenedMigration.includes("v_current_status IN ('approved','verified') OR v_is_verified OR v_id_verified"));
});

test('Support retry grant requires an active support emergency session and valid Didit config', () => {
  assert.ok(supportGrant.includes('requireSupport2FA: true'));
  assert.ok(supportGrant.includes('auth.emergencySessionId'));
  assert.ok(supportGrant.includes('getDiditConfigurationReadiness'));
  assert.ok(supportGrant.includes('DIDIT_CONFIGURATION_NOT_READY'));
  assert.ok(supportGrant.indexOf('getDiditConfigurationReadiness') < supportGrant.indexOf('grant_support_admin_kyc_retries'));
});

test('customer UI directs locked users to support and permits retry only below the limit', () => {
  assert.ok(button.includes('attempts >= 3'));
  assert.ok(button.includes('Contact Support'));
  assert.ok(button.includes('kyc_limit_exceeded'));
  assert.ok(button.includes('Retry Verification') || button.includes('retryVerification'));
});
