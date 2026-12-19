-- Custody Signer Strict Durability, Attestation Replay Binding & Safe Interrupted-Session Recovery
-- Strictly additive & idempotent on top of 20261219100000_custody_signer_durable_state.sql.

ALTER TABLE public.custody_signer_operations
  ADD COLUMN IF NOT EXISTS attestation_id text,
  ADD COLUMN IF NOT EXISTS attestor_key_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_custody_signer_operations_attestation_id
  ON public.custody_signer_operations (attestation_id)
  WHERE attestation_id IS NOT NULL;

DO $$
DECLARE
  v_conname text;
BEGIN
  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.custody_signer_operations'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.custody_signer_operations DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.custody_signer_operations
    ADD CONSTRAINT custody_signer_operations_status_check
    CHECK (
      status IN (
        'RESERVED',
        'SIGNING',
        'SIGNED',
        'BROADCASTED',
        'CONFIRMED',
        'REJECTED',
        'FAILED',
        'EXPIRED',
        'RETIRED'
      )
    );

  FOR v_conname IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.custody_signer_audit_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.custody_signer_audit_events DROP CONSTRAINT %I', v_conname);
  END LOOP;

  ALTER TABLE public.custody_signer_audit_events
    ADD CONSTRAINT custody_signer_audit_events_event_type_check
    CHECK (
      event_type IN (
        'RESERVED',
        'IDEMPOTENT_REPLAY',
        'SIGNING_STARTED',
        'SIGNED',
        'BROADCASTED',
        'CONFIRMED',
        'REJECTED',
        'FAILED',
        'EXPIRED',
        'RETIRED',
        'ATTESTATION_VERIFIED'
      )
    );
END
$$;

CREATE OR REPLACE FUNCTION public.check_custody_signer_durable_state_ready()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_ops_exists boolean := false;
  v_audit_exists boolean := false;
  v_rls_ops boolean := false;
  v_rls_audit boolean := false;
  v_kyt_trigger boolean := false;
  v_audit_trigger boolean := false;
BEGIN
  v_ops_exists := to_regclass('public.custody_signer_operations') IS NOT NULL;
  v_audit_exists := to_regclass('public.custody_signer_audit_events') IS NOT NULL;

  IF v_ops_exists THEN
    SELECT relrowsecurity AND relforcerowsecurity
    INTO v_rls_ops
    FROM pg_class
    WHERE oid = 'public.custody_signer_operations'::regclass;

    SELECT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.custody_signer_operations'::regclass
        AND tgname = 'trg_guard_custody_signer_ops_fresh_approved_kyt'
        AND NOT tgisinternal
    ) INTO v_kyt_trigger;
  END IF;

  IF v_audit_exists THEN
    SELECT relrowsecurity AND relforcerowsecurity
    INTO v_rls_audit
    FROM pg_class
    WHERE oid = 'public.custody_signer_audit_events'::regclass;

    SELECT EXISTS (
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.custody_signer_audit_events'::regclass
        AND tgname = 'trg_prevent_custody_signer_audit_mutation'
        AND NOT tgisinternal
    ) INTO v_audit_trigger;
  END IF;

  RETURN jsonb_build_object(
    'ready', COALESCE(v_ops_exists AND v_audit_exists AND v_rls_ops AND v_rls_audit AND v_kyt_trigger AND v_audit_trigger, false),
    'ops_table', v_ops_exists,
    'audit_table', v_audit_exists,
    'ops_force_rls', COALESCE(v_rls_ops, false),
    'audit_force_rls', COALESCE(v_rls_audit, false),
    'kyt_trigger', COALESCE(v_kyt_trigger, false),
    'audit_immutable_trigger', COALESCE(v_audit_trigger, false)
  );
END
$$;

CREATE OR REPLACE FUNCTION public.reserve_custody_signer_operation_v2(
  p_request_id text,
  p_operation_id text,
  p_idempotency_key text,
  p_operation_type text,
  p_user_id uuid,
  p_network_code text,
  p_asset_code text,
  p_token_contract text,
  p_source_address text,
  p_destination_address text,
  p_amount_base_units text,
  p_max_fee_base_units text,
  p_intent_digest text,
  p_key_id text,
  p_signer_provider text,
  p_kyt_screening_ref text,
  p_expires_at timestamptz,
  p_signing_session_id text DEFAULT NULL,
  p_threshold_required smallint DEFAULT 2,
  p_attestation_id text DEFAULT NULL,
  p_attestor_key_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_existing public.custody_signer_operations%ROWTYPE;
  v_inserted public.custody_signer_operations%ROWTYPE;
  v_kyt_uuid uuid;
  v_req text := NULLIF(BTRIM(COALESCE(p_request_id, '')), '');
  v_op text := NULLIF(BTRIM(COALESCE(p_operation_id, '')), '');
  v_idem text := NULLIF(BTRIM(COALESCE(p_idempotency_key, '')), '');
  v_digest text := LOWER(NULLIF(BTRIM(COALESCE(p_intent_digest, '')), ''));
  v_kyt_ref text := NULLIF(BTRIM(COALESCE(p_kyt_screening_ref, '')), '');
  v_att_id text := NULLIF(BTRIM(COALESCE(p_attestation_id, '')), '');
  v_att_key text := NULLIF(BTRIM(COALESCE(p_attestor_key_id, '')), '');
BEGIN
  IF v_req IS NULL OR v_op IS NULL OR v_idem IS NULL OR v_digest IS NULL OR v_kyt_ref IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RESERVATION_ARGS_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('custody_signer_idem:' || v_idem));
  PERFORM pg_advisory_xact_lock(hashtext('custody_signer_op:' || v_op || ':' || v_digest));
  IF v_att_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext('custody_signer_att:' || v_att_id));
  END IF;

  SELECT *
  INTO v_existing
  FROM public.custody_signer_operations
  WHERE idempotency_key = v_idem
  LIMIT 1;

  IF FOUND THEN
    IF LOWER(v_existing.intent_digest) <> v_digest THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_IDEMPOTENCY_CONFLICT'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_existing.status IN ('RESERVED', 'SIGNING') THEN
      RAISE EXCEPTION 'CUSTODY_SIGNER_IN_FLIGHT'
        USING ERRCODE = 'P0001';
    END IF;

    IF v_existing.status IN ('SIGNED', 'BROADCASTED', 'CONFIRMED') THEN
      INSERT INTO public.custody_signer_audit_events (
        operation_row_id, event_type, request_id, operation_id, idempotency_key,
        key_id, intent_digest, signing_session_id, participating_peers, status, tx_hash
      ) VALUES (
        v_existing.id, 'IDEMPOTENT_REPLAY', v_req, v_existing.operation_id, v_existing.idempotency_key,
        v_existing.key_id, v_existing.intent_digest, v_existing.signing_session_id,
        v_existing.participating_peers, v_existing.status, v_existing.tx_hash
      );

      RETURN jsonb_build_object(
        'outcome', 'IDEMPOTENT_REPLAY',
        'id', v_existing.id,
        'status', v_existing.status,
        'tx_hash', v_existing.tx_hash,
        'signed_envelope_sha256', v_existing.signed_envelope_sha256,
        'signing_session_id', v_existing.signing_session_id,
        'participating_peers', v_existing.participating_peers
      );
    END IF;

    RAISE EXCEPTION 'CUSTODY_SIGNER_IDEMPOTENCY_REQUIRES_REAUTHORIZATION'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_att_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.custody_signer_operations WHERE attestation_id = v_att_id
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_ATTESTATION_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.custody_signer_operations WHERE request_id = v_req
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REQUEST_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.custody_signer_operations
    WHERE operation_id = v_op
      AND LOWER(intent_digest) = v_digest
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OPERATION_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT s.id
  INTO v_kyt_uuid
  FROM public.onchain_kyt_screenings s
  WHERE s.id::text = v_kyt_ref
     OR s.screening_reference = v_kyt_ref
  ORDER BY s.evaluated_at DESC
  LIMIT 1;

  IF v_kyt_uuid IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_KYT_GATE_FAILED'
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.custody_signer_operations (
    request_id, operation_id, idempotency_key, operation_type, user_id,
    network_code, asset_code, token_contract, source_address, destination_address,
    amount_base_units, max_fee_base_units, intent_digest, key_id, signer_provider,
    kyt_screening_id, status, expires_at, signing_session_id, threshold_required,
    attestation_id, attestor_key_id, updated_at
  ) VALUES (
    v_req, v_op, v_idem, p_operation_type, p_user_id,
    p_network_code, p_asset_code, p_token_contract, p_source_address, p_destination_address,
    p_amount_base_units, p_max_fee_base_units, v_digest, p_key_id, p_signer_provider,
    v_kyt_uuid, 'RESERVED', p_expires_at, p_signing_session_id, COALESCE(p_threshold_required, 2),
    v_att_id, v_att_key, now()
  )
  RETURNING * INTO v_inserted;

  INSERT INTO public.custody_signer_audit_events (
    operation_row_id, event_type, request_id, operation_id, idempotency_key,
    key_id, intent_digest, signing_session_id, participating_peers, status
  ) VALUES (
    v_inserted.id, 'RESERVED', v_inserted.request_id, v_inserted.operation_id, v_inserted.idempotency_key,
    v_inserted.key_id, v_inserted.intent_digest, v_inserted.signing_session_id,
    v_inserted.participating_peers, v_inserted.status
  );

  IF v_att_id IS NOT NULL THEN
    INSERT INTO public.custody_signer_audit_events (
      operation_row_id, event_type, request_id, operation_id, idempotency_key,
      key_id, intent_digest, signing_session_id, participating_peers, status, reason
    ) VALUES (
      v_inserted.id, 'ATTESTATION_VERIFIED', v_inserted.request_id, v_inserted.operation_id,
      v_inserted.idempotency_key, v_inserted.key_id, v_inserted.intent_digest,
      v_inserted.signing_session_id, v_inserted.participating_peers, v_inserted.status,
      v_att_id || ':' || COALESCE(v_att_key, 'unknown')
    );
  END IF;

  RETURN jsonb_build_object(
    'outcome', 'RESERVED',
    'id', v_inserted.id,
    'status', v_inserted.status,
    'kyt_screening_id', v_inserted.kyt_screening_id
  );
END
$$;

-- Retires stale incomplete sessions (RESERVED/SIGNING past expiry) into terminal EXPIRED state.
-- Never mutates SIGNED/BROADCASTED/CONFIRMED rows so exact-byte recovery remains intact.
CREATE OR REPLACE FUNCTION public.retire_interrupted_custody_signer_operations(
  p_operation_id text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_rec public.custody_signer_operations%ROWTYPE;
  v_count integer := 0;
BEGIN
  FOR v_rec IN
    SELECT *
    FROM public.custody_signer_operations
    WHERE status IN ('RESERVED', 'SIGNING')
      AND expires_at <= now()
      AND (p_operation_id IS NULL OR operation_id = p_operation_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.custody_signer_operations
    SET status = 'EXPIRED',
        failure_reason = COALESCE(failure_reason, 'INTERRUPTED_SESSION_EXPIRED_RETIRED'),
        updated_at = now()
    WHERE id = v_rec.id;

    INSERT INTO public.custody_signer_audit_events (
      operation_row_id, event_type, request_id, operation_id, idempotency_key,
      key_id, intent_digest, signing_session_id, participating_peers, status, reason
    ) VALUES (
      v_rec.id, 'EXPIRED', v_rec.request_id, v_rec.operation_id, v_rec.idempotency_key,
      v_rec.key_id, v_rec.intent_digest, v_rec.signing_session_id,
      v_rec.participating_peers, 'EXPIRED', 'INTERRUPTED_SESSION_EXPIRED_RETIRED'
    );

    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END
$$;

REVOKE ALL ON FUNCTION public.check_custody_signer_durable_state_ready() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_custody_signer_durable_state_ready() TO service_role;

REVOKE ALL ON FUNCTION public.reserve_custody_signer_operation_v2(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_custody_signer_operation_v2(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint, text, text
) TO service_role;

REVOKE ALL ON FUNCTION public.retire_interrupted_custody_signer_operations(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retire_interrupted_custody_signer_operations(text) TO service_role;
