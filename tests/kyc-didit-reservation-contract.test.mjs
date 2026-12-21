import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  'supabase/migrations/20261221121515_kyc_didit_session_creation_reservations.sql',
  'utf8',
);
const route = readFileSync('src/app/api/kyc/initiate/route.ts', 'utf8');
const config = readFileSync('src/lib/didit-config.ts', 'utf8');
const generated = readFileSync('src/types/supabase.generated.ts', 'utf8');
const webhook = readFileSync('src/app/api/webhooks/didit/route.ts', 'utf8');
const envExample = readFileSync('.env.example', 'utf8');

test('Didit reservation table has a single active lease per user and no direct browser access', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.kyc_session_initiation_reservations/i);
  assert.match(migration, /ENABLE ROW LEVEL SECURITY/i);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/i);
  assert.match(migration, /REVOKE ALL ON TABLE public\.kyc_session_initiation_reservations FROM PUBLIC, anon, authenticated, service_role/i);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS uq_kyc_session_initiation_one_active_per_user[\s\S]*?WHERE status = 'RESERVED'/i);
  assert.match(migration, /lease_expires_at TIMESTAMPTZ/i);
  assert.match(migration, /provider_session_id TEXT UNIQUE/i);
});

test('reservation, finalizer and release RPCs are service-role-only SECURITY DEFINER with empty search path', () => {
  for (const name of [
    'reserve_didit_kyc_session_initiation',
    'finalize_didit_kyc_session_initiation',
    'finish_didit_kyc_session_initiation',
  ]) {
    const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`);
    assert.ok(start >= 0, name);
    const functionSql = migration.slice(start, migration.indexOf('$function$;', start) + '$function$;'.length);
    assert.match(functionSql, /LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path TO ''/i, name);
    assert.match(functionSql, /COALESCE\(auth\.role\(\), ''\) <> 'service_role'/i, name);
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\(`, 'i'));
    assert.match(migration, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\(`, 'i'));
  }
  assert.match(migration, /p_failure_code IS NULL/i);
  assert.match(migration, /p_failure_code NOT IN \([\s\S]*'REQUEST_ABORTED'/i);
});

test('database serializes starts, expires stale leases, and applies existing authoritative KYC restrictions', () => {
  assert.match(migration, /pg_advisory_xact_lock/i);
  assert.match(migration, /pg_catalog\.hashtextextended\('didit-kyc-session-initiation:'/i);
  assert.match(migration, /lease_expires_at <= v_now/i);
  assert.match(migration, /public\.check_kyc_review_timeout\(p_user_id\)/i);
  for (const marker of [
    'is_banned',
    'is_suspended',
    'is_on_hold',
    'is_kyc_locked',
    'max_attempts_exceeded',
    'already_verified',
    'already_in_review',
  ]) assert.ok(migration.includes(marker), marker);
  assert.match(migration, /INTERVAL '90 seconds'/i);
});

test('finalization is fenced by the opaque lease and delegates to the existing atomic session-registration RPC', () => {
  const start = migration.indexOf('CREATE OR REPLACE FUNCTION public.finalize_didit_kyc_session_initiation');
  const end = migration.indexOf('$function$;', start) + '$function$;'.length;
  const sql = migration.slice(start, end);
  assert.match(sql, /p_lease_token/);
  assert.match(sql, /lease_token IS DISTINCT FROM p_lease_token/i);
  assert.match(sql, /public\.initiate_didit_kyc_secure\(p_user_id, p_session_id, p_actor_id\)/i);
  assert.match(sql, /status = 'COMPLETED'/i);
  assert.match(sql, /status = 'FAILED'/i);
});

test('route reserves before provider billing, atomically finalizes, and releases reservations on all failure paths', () => {
  const reserveAt = route.indexOf("'reserve_didit_kyc_session_initiation'");
  const providerAt = route.indexOf('res = await fetch(targetUrl');
  const finalizeAt = route.indexOf("'finalize_didit_kyc_session_initiation'");
  assert.ok(reserveAt >= 0 && providerAt > reserveAt && finalizeAt > providerAt);
  assert.match(route, /releaseInitiationReservation\('PROVIDER_REQUEST_FAILED'\)/);
  assert.match(route, /releaseInitiationReservation\('PROVIDER_RESPONSE_INVALID'\)/);
  assert.match(route, /releaseInitiationReservation\('PROVIDER_SESSION_UNTRUSTED'\)/);
  assert.match(route, /releaseInitiationReservation\('PROVIDER_SESSION_REGISTRATION_FAILED'\)/);
  assert.match(route, /releaseInitiationReservation\('REQUEST_ABORTED'\)/);
  assert.match(route, /redirect: 'error'/);
  assert.match(route, /cache: 'no-store'/);
  assert.match(route, /wayones_kyc_initiation_reservation_id/);
  assert.doesNotMatch(route, /rpc\('initiate_didit_kyc_secure'/);
});

test('Didit readiness requires document fingerprinting and explicit provider response-minimization confirmation', () => {
  assert.match(config, /KYC_DOCUMENT_FINGERPRINT_SECRET/);
  assert.match(config, /document_fingerprint_secret: isStrongInternalSecret\(fingerprintSecret\)/);
  assert.match(config, /DIDIT_RESPONSE_MINIMIZATION_CONFIRMED/);
  assert.match(config, /response_minimization_confirmed: responseMinimizationConfirmed/);
  assert.match(envExample, /DIDIT_RESPONSE_MINIMIZATION_CONFIRMED=false/);
  assert.match(generated, /reserve_didit_kyc_session_initiation:/);
  assert.match(generated, /finalize_didit_kyc_session_initiation:/);
  assert.match(generated, /finish_didit_kyc_session_initiation:/);
  assert.match(generated, /kyc_session_initiation_reservations:/);
});

test('real Didit webhook decisions are blocked until response minimization is confirmed, while signed console test acks remain non-mutating', () => {
  const signedTestAck = webhook.indexOf("if (req.headers.get('x-didit-test-webhook') === 'true')");
  const emergencyStop = webhook.indexOf('WAYONES_DISABLE_DIDIT_KYC');
  const privacyGate = webhook.indexOf('DIDIT_RESPONSE_MINIMIZATION_CONFIRMED');
  const sessionLookup = webhook.indexOf("supabase.from('profiles').select('id, kyc_status, is_verified, id_verified')");
  const eventClaim = webhook.indexOf('claim_didit_webhook_event');
  assert.ok(signedTestAck >= 0 && emergencyStop > signedTestAck);
  assert.ok(privacyGate > emergencyStop);
  assert.ok(sessionLookup > privacyGate);
  assert.ok(eventClaim > privacyGate);
  assert.match(webhook, /KYC_RESPONSE_MINIMIZATION_UNCONFIRMED/);
});
