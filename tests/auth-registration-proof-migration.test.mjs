import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const migration = readFileSync(
  'supabase/migrations/20261130095232_auth_verified_registration_proof_guard.sql',
  'utf8',
);

test('registration proof is private, short-lived, and has a per-email issuance rate limit', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.registration_proofs/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.registration_proof_attempts/);
  assert.match(migration, /attempted_at > pg_catalog\.clock_timestamp\(\) - INTERVAL '10 minutes'/);
  assert.match(migration, /v_recent_attempts >= 3/);
  assert.match(migration, /INTERVAL '5 minutes'/);
  assert.match(migration, /ALTER TABLE public\.registration_proofs ENABLE ROW LEVEL SECURITY/);
  assert.match(migration, /REVOKE ALL PRIVILEGES ON TABLE public\.registration_proofs[\s\S]*FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin/);
});

test('proof issuance is service-role-only and avoids deprecated auth.role()', () => {
  assert.match(migration, /auth\.jwt\(\) ->> 'role'/);
  assert.doesNotMatch(migration, /auth\.role\(\)/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.issue_registration_proof[\s\S]*TO service_role, postgres/);
});

test('a separate BEFORE INSERT trigger atomically consumes the proof before Auth creates a user', () => {
  assert.match(migration, /CREATE TRIGGER a_enforce_verified_registration_before_auth_user_insert\s+BEFORE INSERT ON auth\.users/);
  assert.match(migration, /DELETE FROM public\.registration_proofs[\s\S]*RETURNING id INTO v_consumed_proof_id/);
  assert.match(migration, /REGISTRATION_PROOF_INVALID/);
  assert.match(migration, /- 'registration_proof'/);
  assert.match(migration, /UNDER_18_PROHIBITED/);
  assert.match(migration, /PLATFORM_SIGNUP_DISABLED/);
});

test('the canonical profile and wallet-index creation trigger is not replaced', () => {
  assert.doesNotMatch(migration, /CREATE OR REPLACE FUNCTION public\.handle_new_user\(/);
  assert.doesNotMatch(migration, /DROP TRIGGER[^;]*on_auth_user_created/i);
  assert.match(migration, /does not replace the canonical profile or wallet-index trigger/i);
});
