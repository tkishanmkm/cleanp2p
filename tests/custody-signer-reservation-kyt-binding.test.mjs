import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// eslint-disable-next-line security/detect-non-literal-fs-filename
const migration = readFileSync(
  new URL('../supabase/migrations/20261222110000_custody_signer_withdrawal_kyt_reservation_guard.sql', import.meta.url),
  'utf8',
);

test('withdrawal signer reservation is bound to the newest exact KYT evidence', () => {
  for (const fragment of [
    "NEW.operation_type <> 'WITHDRAWAL'",
    "newer.operation_type = 'withdrawal'",
    "newer.direction = 'withdrawal'",
    'newer.operation_id = v_kyt.operation_id',
    'newer.user_id = v_kyt.user_id',
    'CUSTODY_SIGNER_WITHDRAWAL_KYT_NOT_LATEST',
    'v_kyt.operation_id::text IS DISTINCT FROM NEW.operation_id',
    'v_kyt.user_id IS DISTINCT FROM NEW.user_id',
    "v_kyt.decision <> 'APPROVED'",
    "v_kyt.canonical_outcome <> 'APPROVED'",
    "v_kyt.transaction_decision <> 'allow'",
    'v_kyt.transaction_screening_reference',
    'v_kyt.transaction_focus_address',
    'v_kyt.counterparty_addresses',
    'v_kyt.risk_path_status',
    'v_kyt.participant_addresses',
    'v_kyt.warnings',
    'v_kyt.partial_evidence',
    'v_kyt.deprecated_endpoint_detected',
    'v_kyt.raw_response_sha256',
    "interval '15 minutes'",
    "interval '60 seconds'",
    'v_kyt.expires_at IS NULL',
    'CUSTODY_SIGNER_WITHDRAWAL_KYT_EVIDENCE_INVALID',
    'CUSTODY_SIGNER_WITHDRAWAL_ATTESTATION_BINDING_INVALID',
    'assert_custody_signer_replay_kyt_current',
    'CUSTODY_SIGNER_REPLAY_KYT_SUPERSEDED',
    'CUSTODY_SIGNER_REPLAY_KYT_INVALID_OR_EXPIRED',
    'CUSTODY_SIGNER_REPLAY_ATTESTATION_INVALID_OR_EXPIRED',
    'lock_withdrawal_kyt_evidence',
    'trg_lock_withdrawal_kyt_evidence',
    'WITHDRAWAL_KYT_EVIDENCE_IMMUTABLE',
    'wayones:withdrawal-kyt:',
    'v_kyt_network <> v_network',
    "a.payload->>'kytScreeningId' = v_kyt.id::text",
    "a.payload->>'kytRawResponseSha256'",
    "a.payload->>'amountBaseUnits' = NEW.amount_base_units",
    "a.payload->>'destinationAddress'",
    "NEW.status NOT IN ('SIGNING', 'SIGNED')",
  ]) {
    assert.ok(migration.includes(fragment), `missing SQL guard: ${fragment}`);
  }
});

test('reserved signing identity and KYT reference cannot be mutated after reservation', () => {
  for (const column of [
    'NEW.operation_id IS DISTINCT FROM OLD.operation_id',
    'NEW.user_id IS DISTINCT FROM OLD.user_id',
    'NEW.network_code IS DISTINCT FROM OLD.network_code',
    'NEW.asset_code IS DISTINCT FROM OLD.asset_code',
    'NEW.token_contract IS DISTINCT FROM OLD.token_contract',
    'NEW.destination_address IS DISTINCT FROM OLD.destination_address',
    'NEW.amount_base_units IS DISTINCT FROM OLD.amount_base_units',
    'NEW.max_fee_base_units IS DISTINCT FROM OLD.max_fee_base_units',
    'NEW.intent_digest IS DISTINCT FROM OLD.intent_digest',
    'NEW.kyt_screening_id IS DISTINCT FROM OLD.kyt_screening_id',
    'NEW.attestation_id IS DISTINCT FROM OLD.attestation_id',
    'NEW.attestor_key_id IS DISTINCT FROM OLD.attestor_key_id',
    'CUSTODY_SIGNER_RESERVED_INTENT_IMMUTABLE',
    'BEFORE INSERT OR UPDATE ON public.custody_signer_operations',
  ]) {
    assert.ok(migration.includes(column), `missing immutable reservation field: ${column}`);
  }
});

test('database postflight verifies trigger, runtime readiness, and service-only boundary', () => {
  assert.match(migration, /trg_guard_custody_signer_withdrawal_kyt_binding/);
  assert.match(migration, /trg_lock_withdrawal_kyt_evidence/);
  assert.match(migration, /screeningTrigger/);
  assert.match(migration, /check_custody_signer_withdrawal_kyt_binding_ready/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.assert_custody_signer_replay_kyt_current\(uuid\) TO service_role/);
  assert.match(migration, /relrowsecurity IS TRUE/);
  assert.match(migration, /relforcerowsecurity IS TRUE/);
  assert.match(migration, /has_table_privilege\('anon'.*'INSERT'\)/s);
  assert.match(migration, /has_table_privilege\('authenticated'.*'UPDATE'\)/s);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.check_custody_signer_withdrawal_kyt_binding_ready\(\) TO service_role/);
});
