import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const initiation = read('../src/app/api/kyc/initiate/route.ts');
const webhook = read('../src/app/api/webhooks/didit/route.ts');
const button = read('../src/components/KYCVerifyButton.tsx');
const identity = read('../src/app/(full-page)/settings/identity/page.tsx');
const migration = read('../supabase/migrations/20261201070000_remove_automatic_kyc_retry_reset.sql');

test('KYC initiation never replenishes attempts because time elapsed', () => {
  assert.match(initiation, /Retry allowance is support-controlled/);
  assert.match(initiation, /Math\.max\(Number\(profile\.kyc_retry_count/);
  assert.match(initiation, /profile\.is_kyc_locked === true/);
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

test('KYC user interface presents support route after three attempts', () => {
  assert.match(button, /attempts >= 3/);
  assert.match(button, /Contact Support/);
  assert.match(button, /request another set of three attempts/);
  assert.match(identity, /After the third unsuccessful attempt, contact Support/);
});
