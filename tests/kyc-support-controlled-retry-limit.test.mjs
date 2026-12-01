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

test('KYC initiation never replenishes attempts because time elapsed', () => {
  assert.match(initiation, /Retry allowance is support-controlled/);
  assert.match(initiation, /Math\.max\(Number\(profile\.kyc_retry_count/);
  assert.match(initiation, /profile\.is_kyc_locked === true/);
  assert.match(initiation, /normalizedKycStatus = String\(profile\.kyc_status \|\| ''\)\.toLowerCase\(\)/);
  assert.doesNotMatch(initiation, /hoursSinceLastAttempt\s*>=\s*24[\s\S]{0,100}retryCount\s*=\s*0/);
  assert.match(migration, /Retry allowance is support-controlled/);
  assert.doesNotMatch(migration, /v_last_attempt < \(v_now - interval '24 hours'\)[\s\S]{0,220}kyc_attempts=0/);
});

test('Didit declined webhook records the initiated attempt without time reset or double count', () => {
  assert.match(webhook, /const currentRetries = Math\.max/);
  assert.match(webhook, /must not count the attempt a second time/);
  assert.doesNotMatch(webhook, /hoursSinceLastAttempt >= 24/);
  assert.match(webhook, /KYC attempt allowance exhausted/);
});


test('KYC database RPC uses both counters, honors the lock and preserves approved identity flags', () => {
  assert.match(hardenedMigration, /greatest\(coalesce\(p\.kyc_attempts,0\),coalesce\(p\.kyc_retry_count,0\)\)/);
  assert.match(hardenedMigration, /v_locked OR v_attempts >= 3/);
  assert.match(hardenedMigration, /v_is_verified OR v_id_verified/);
  assert.match(hardenedMigration, /lower\(coalesce\(p\.kyc_status,'none'\)\)/);
  assert.match(initiation, /KYC_ALREADY_APPROVED/);
  assert.doesNotMatch(initiation, /\.update\(\{ is_verified: false, id_verified: false/);
});

test('KYC user interface presents support route after three attempts', () => {
  assert.match(button, /attempts >= 3/);
  assert.match(button, /Contact Support/);
  assert.match(button, /request another set of three attempts/);
  assert.match(identity, /After the third unsuccessful attempt, contact Support/);
});
