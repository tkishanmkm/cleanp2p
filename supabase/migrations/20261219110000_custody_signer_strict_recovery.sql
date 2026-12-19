-- Custody Signer Strict Durability, Mandatory Attestation Binding & Safe Interrupted-Session Recovery
-- Additive & idempotent on top of 20261219100000_custody_signer_durable_state.sql.
-- Note: All SECURITY DEFINER functions pin search_path = pg_catalog, public and qualify objects explicitly.

ALTER TABLE public.custody_signer_operations
  ADD COLUMN IF NOT EXISTS attestation_id text,
  ADD COLUMN IF NOT EXISTS attestor_key_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_custody_signer_operations_attestation_id
  ON public.custody_signer_operations (attestation_id)
  WHERE attestation_id IS NOT NULL;

-- Drop and recreate ONLY the exact named constraints (never wildcard-drop unrelated checks).
ALTER TABLE public.custody_signer_operations
  DROP CONSTRAINT IF EXISTS custody_signer_operations_status_check;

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

ALTER TABLE public.custody_signer_audit_events
  DROP CONSTRAINT IF EXISTS custody_signer_audit_events_event_type_check;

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

-- Enforce non-null attestation_id & attestor_key_id on every new signing reservation at DB boundary.
CREATE OR REPLACE FUNCTION public.guard_custody_signer_ops_attestation_required()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NULLIF(pg_catalog.btrim(COALESCE(NEW.attestation_id, '')), '') IS NULL
     OR NULLIF(pg_catalog.btrim(COALESCE(NEW.attestor_key_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_ATTESTATION_REQUIRED'
      USING ERRCODE = 'P0001';
  END IF;

  IF NEW.expires_at IS NULL OR NEW.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTENT_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.guard_custody_signer_ops_attestation_required() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_custody_signer_ops_attestation_required ON public.custody_signer_operations;
CREATE TRIGGER trg_guard_custody_signer_ops_attestation_required
  BEFORE INSERT ON public.custody_signer_operations
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_custody_signer_ops_attestation_required();

-- Deep schema, column, constraint, index, trigger, RLS, and ACL readiness check.
CREATE OR REPLACE FUNCTION public.check_custody_signer_durable_state_ready()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_ops_oid oid := pg_catalog.to_regclass('public.custody_signer_operations');
  v_audit_oid oid := pg_catalog.to_regclass('public.custody_signer_audit_events');
  v_kyt_oid oid := pg_catalog.to_regclass('public.onchain_kyt_screenings');
  v_approvals_oid oid := pg_catalog.to_regclass('public.custody_operation_approvals');

  v_cols_ok boolean := false;
  v_indexes_ok boolean := false;
  v_constraints_ok boolean := false;
  v_rls_ok boolean := false;
  v_triggers_ok boolean := false;
  v_funcs_and_grants_ok boolean := false;
BEGIN
  IF v_ops_oid IS NOT NULL AND v_audit_oid IS NOT NULL THEN
    SELECT (pg_catalog.count(*) = 7) INTO v_cols_ok
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = v_ops_oid
      AND NOT a.attisdropped
      AND a.attname IN (
        'attestation_id',
        'attestor_key_id',
        'signing_session_id',
        'participating_peers',
        'threshold_required',
        'signed_envelope_sha256',
        'kyt_screening_id'
      );

    SELECT (
      pg_catalog.to_regclass('public.idx_custody_signer_operations_attestation_id') IS NOT NULL
      AND pg_catalog.to_regclass('public.idx_custody_signer_operations_status_created') IS NOT NULL
    ) INTO v_indexes_ok;

    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conrelid = v_ops_oid
        AND conname = 'custody_signer_operations_status_check'
    ) AND EXISTS (
      SELECT 1 FROM pg_catalog.pg_constraint
      WHERE conrelid = v_audit_oid
        AND conname = 'custody_signer_audit_events_event_type_check'
    ) INTO v_constraints_ok;

    SELECT (
      (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_ops_oid)
      AND (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_audit_oid)
      AND (v_kyt_oid IS NULL OR (SELECT c.relrowsecurity AND c.relforcerowsecurity FROM pg_catalog.pg_class c WHERE c.oid = v_kyt_oid))
    ) INTO v_rls_ok;

    SELECT (
      EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = v_ops_oid
          AND t.tgname = 'trg_guard_custody_signer_ops_fresh_approved_kyt'
          AND t.tgenabled IN ('O', 'A')
          AND NOT t.tgisinternal
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = v_ops_oid
          AND t.tgname = 'trg_guard_custody_signer_ops_attestation_required'
          AND t.tgenabled IN ('O', 'A')
          AND NOT t.tgisinternal
      )
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_trigger t
        WHERE t.tgrelid = v_audit_oid
          AND t.tgname = 'trg_prevent_custody_signer_audit_mutation'
          AND t.tgenabled IN ('O', 'A')
          AND NOT t.tgisinternal
      )
    ) INTO v_triggers_ok;

    SELECT (
      pg_catalog.to_regprocedure('public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)') IS NOT NULL
      AND pg_catalog.to_regprocedure('public.record_custody_signer_outcome(uuid,text,text,text,text,smallint[],text)') IS NOT NULL
      AND pg_catalog.to_regprocedure('public.retire_interrupted_custody_signer_operations(text)') IS NOT NULL
      AND NOT pg_catalog.has_function_privilege('anon', 'public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)', 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', 'public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)', 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', 'public.retire_interrupted_custody_signer_operations(text)', 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', 'public.retire_interrupted_custody_signer_operations(text)', 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', 'public.check_custody_signer_durable_state_ready()', 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated', 'public.check_custody_signer_durable_state_ready()', 'EXECUTE')
      AND pg_catalog.has_function_privilege('service_role', 'public.reserve_custody_signer_operation_v2(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint,text,text)', 'EXECUTE')
      AND pg_catalog.has_function_privilege('service_role', 'public.retire_interrupted_custody_signer_operations(text)', 'EXECUTE')
    ) INTO v_funcs_and_grants_ok;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'ready', COALESCE(
      v_ops_oid IS NOT NULL
      AND v_audit_oid IS NOT NULL
      AND v_kyt_oid IS NOT NULL
      AND v_approvals_oid IS NOT NULL
      AND v_cols_ok
      AND v_indexes_ok
      AND v_constraints_ok
      AND v_rls_ok
      AND v_triggers_ok
      AND v_funcs_and_grants_ok,
      false
    ),
    'ops_table', (v_ops_oid IS NOT NULL),
    'audit_table', (v_audit_oid IS NOT NULL),
    'kyt_table', (v_kyt_oid IS NOT NULL),
    'approvals_table', (v_approvals_oid IS NOT NULL),
    'columns_ok', COALESCE(v_cols_ok, false),
    'indexes_ok', COALESCE(v_indexes_ok, false),
    'constraints_ok', COALESCE(v_constraints_ok, false),
    'ops_force_rls', COALESCE(v_rls_ok, false),
    'triggers_ok', COALESCE(v_triggers_ok, false),
    'funcs_and_grants_ok', COALESCE(v_funcs_and_grants_ok, false)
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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_existing public.custody_signer_operations%ROWTYPE;
  v_inserted public.custody_signer_operations%ROWTYPE;
  v_kyt_uuid uuid;
  v_req text := NULLIF(pg_catalog.btrim(COALESCE(p_request_id, '')), '');
  v_op text := NULLIF(pg_catalog.btrim(COALESCE(p_operation_id, '')), '');
  v_idem text := NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), '');
  v_digest text := pg_catalog.lower(NULLIF(pg_catalog.btrim(COALESCE(p_intent_digest, '')), ''));
  v_kyt_ref text := NULLIF(pg_catalog.btrim(COALESCE(p_kyt_screening_ref, '')), '');
  v_att_id text := NULLIF(pg_catalog.btrim(COALESCE(p_attestation_id, '')), '');
  v_att_key text := NULLIF(pg_catalog.btrim(COALESCE(p_attestor_key_id, '')), '');
BEGIN
  IF v_req IS NULL OR v_op IS NULL OR v_idem IS NULL OR v_digest IS NULL OR v_kyt_ref IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RESERVATION_ARGS_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_att_id IS NULL OR v_att_key IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_ATTESTATION_REQUIRED'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INTENT_EXPIRED'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('custody_signer_idem:' || v_idem));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('custody_signer_op:' || v_op || ':' || v_digest));
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('custody_signer_att:' || v_att_id));

  SELECT *
  INTO v_existing
  FROM public.custody_signer_operations
  WHERE idempotency_key = v_idem
  LIMIT 1;

  IF FOUND THEN
    IF pg_catalog.lower(v_existing.intent_digest) <> v_digest THEN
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

      RETURN pg_catalog.jsonb_build_object(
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

  IF EXISTS (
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
      AND pg_catalog.lower(intent_digest) = v_digest
      AND status NOT IN ('REJECTED', 'FAILED', 'EXPIRED', 'RETIRED')
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OPERATION_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT s.id
  INTO v_kyt_uuid
  FROM public.onchain_kyt_screenings s
  WHERE (s.id::text = v_kyt_ref OR s.screening_reference = v_kyt_ref)
    AND s.decision = 'APPROVED'
    AND s.canonical_outcome = 'APPROVED'
    AND COALESCE(s.partial_evidence, false) = false
    AND COALESCE(s.deprecated_endpoint_detected, false) = false
    AND s.evaluated_at >= pg_catalog.clock_timestamp() - interval '15 minutes'
    AND (s.expires_at IS NULL OR s.expires_at > pg_catalog.clock_timestamp())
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
    v_att_id, v_att_key, pg_catalog.clock_timestamp()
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

  INSERT INTO public.custody_signer_audit_events (
    operation_row_id, event_type, request_id, operation_id, idempotency_key,
    key_id, intent_digest, signing_session_id, participating_peers, status, reason
  ) VALUES (
    v_inserted.id, 'ATTESTATION_VERIFIED', v_inserted.request_id, v_inserted.operation_id,
    v_inserted.idempotency_key, v_inserted.key_id, v_inserted.intent_digest,
    v_inserted.signing_session_id, v_inserted.participating_peers, v_inserted.status,
    v_att_id || ':' || v_att_key
  );

  RETURN pg_catalog.jsonb_build_object(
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
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rec public.custody_signer_operations%ROWTYPE;
  v_count integer := 0;
BEGIN
  FOR v_rec IN
    SELECT *
    FROM public.custody_signer_operations
    WHERE status IN ('RESERVED', 'SIGNING')
      AND expires_at <= pg_catalog.clock_timestamp()
      AND (p_operation_id IS NULL OR operation_id = p_operation_id)
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.custody_signer_operations
    SET status = 'EXPIRED',
        failure_reason = COALESCE(failure_reason, 'INTERRUPTED_SESSION_EXPIRED_RETIRED'),
        updated_at = pg_catalog.clock_timestamp()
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

-- Restrict legacy unattested v1 reservation entrypoint from service_role now that v2 is mandatory.
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint)') IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.reserve_custody_signer_operation(text,text,text,text,uuid,text,text,text,text,text,text,text,text,text,text,text,timestamptz,text,smallint) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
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
