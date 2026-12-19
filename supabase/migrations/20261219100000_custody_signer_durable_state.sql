-- Mainnet Custody Signer Durable Session, Replay, Idempotency, and Immutable Audit State
-- Additive & idempotent migration extending public.custody_signer_operations from 20261218130000.
-- Strictly zero private key material or MPC shares are ever stored in PostgreSQL.

ALTER TABLE public.custody_signer_operations
  ADD COLUMN IF NOT EXISTS signing_session_id text,
  ADD COLUMN IF NOT EXISTS participating_peers smallint[] NOT NULL DEFAULT ARRAY[]::smallint[],
  ADD COLUMN IF NOT EXISTS threshold_required smallint NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS failure_reason text,
  ADD COLUMN IF NOT EXISTS signed_envelope_sha256 text,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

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
        'FAILED'
      )
    );
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.custody_signer_operations'::regclass
      AND conname = 'custody_signer_operations_threshold_check'
  ) THEN
    ALTER TABLE public.custody_signer_operations
      ADD CONSTRAINT custody_signer_operations_threshold_check
      CHECK (threshold_required >= 2);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_custody_signer_operations_status_created
  ON public.custody_signer_operations (status, created_at DESC);

-- Append-only immutable audit ledger for custody signing attempts and outcomes.
CREATE TABLE IF NOT EXISTS public.custody_signer_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_row_id uuid NOT NULL REFERENCES public.custody_signer_operations(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN (
      'RESERVED',
      'IDEMPOTENT_REPLAY',
      'SIGNING_STARTED',
      'SIGNED',
      'BROADCASTED',
      'CONFIRMED',
      'REJECTED',
      'FAILED'
    )
  ),
  request_id text NOT NULL,
  operation_id text NOT NULL,
  idempotency_key text NOT NULL,
  key_id text NOT NULL,
  intent_digest text NOT NULL,
  signing_session_id text,
  participating_peers smallint[] NOT NULL DEFAULT ARRAY[]::smallint[],
  status text NOT NULL,
  reason text,
  tx_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_custody_signer_audit_events_row_id
  ON public.custody_signer_audit_events (operation_row_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_custody_signer_audit_events_op_id
  ON public.custody_signer_audit_events (operation_id, created_at DESC);

ALTER TABLE public.custody_signer_audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custody_signer_audit_events FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.custody_signer_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.custody_signer_audit_events TO service_role;

DROP POLICY IF EXISTS custody_signer_audit_events_service_only ON public.custody_signer_audit_events;
CREATE POLICY custody_signer_audit_events_service_only
  ON public.custody_signer_audit_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.prevent_custody_signer_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'CUSTODY_SIGNER_AUDIT_IMMUTABLE'
    USING ERRCODE = 'P0001';
END
$$;

REVOKE ALL ON FUNCTION public.prevent_custody_signer_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_custody_signer_audit_mutation ON public.custody_signer_audit_events;
CREATE TRIGGER trg_prevent_custody_signer_audit_mutation
  BEFORE UPDATE OR DELETE ON public.custody_signer_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_custody_signer_audit_mutation();

-- Atomically reserve or resolve idempotent replay for a canonical signing intent.
CREATE OR REPLACE FUNCTION public.reserve_custody_signer_operation(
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
  p_threshold_required smallint DEFAULT 2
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
BEGIN
  IF v_req IS NULL OR v_op IS NULL OR v_idem IS NULL OR v_digest IS NULL OR v_kyt_ref IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_RESERVATION_ARGS_INVALID'
      USING ERRCODE = 'P0001';
  END IF;

  -- Serialize concurrent attempts sharing idempotency/request/operation identity.
  PERFORM pg_advisory_xact_lock(hashtext('custody_signer_idem:' || v_idem));
  PERFORM pg_advisory_xact_lock(hashtext('custody_signer_op:' || v_op || ':' || v_digest));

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
        operation_row_id,
        event_type,
        request_id,
        operation_id,
        idempotency_key,
        key_id,
        intent_digest,
        signing_session_id,
        participating_peers,
        status,
        tx_hash
      ) VALUES (
        v_existing.id,
        'IDEMPOTENT_REPLAY',
        v_req,
        v_existing.operation_id,
        v_existing.idempotency_key,
        v_existing.key_id,
        v_existing.intent_digest,
        v_existing.signing_session_id,
        v_existing.participating_peers,
        v_existing.status,
        v_existing.tx_hash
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

    RAISE EXCEPTION 'CUSTODY_SIGNER_IDEMPOTENCY_PREVIOUSLY_FAILED'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.custody_signer_operations WHERE request_id = v_req
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_REQUEST_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.custody_signer_operations
    WHERE operation_id = v_op
      AND LOWER(intent_digest) = v_digest
  ) THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OPERATION_REPLAY_DETECTED'
      USING ERRCODE = 'P0001';
  END IF;

  -- Resolve canonical onchain_kyt_screenings UUID using explicit ::text equality (no uuid/text mixing).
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
    request_id,
    operation_id,
    idempotency_key,
    operation_type,
    user_id,
    network_code,
    asset_code,
    token_contract,
    source_address,
    destination_address,
    amount_base_units,
    max_fee_base_units,
    intent_digest,
    key_id,
    signer_provider,
    kyt_screening_id,
    status,
    expires_at,
    signing_session_id,
    threshold_required,
    updated_at
  ) VALUES (
    v_req,
    v_op,
    v_idem,
    p_operation_type,
    p_user_id,
    p_network_code,
    p_asset_code,
    p_token_contract,
    p_source_address,
    p_destination_address,
    p_amount_base_units,
    p_max_fee_base_units,
    v_digest,
    p_key_id,
    p_signer_provider,
    v_kyt_uuid,
    'RESERVED',
    p_expires_at,
    p_signing_session_id,
    COALESCE(p_threshold_required, 2),
    now()
  )
  RETURNING * INTO v_inserted;

  INSERT INTO public.custody_signer_audit_events (
    operation_row_id,
    event_type,
    request_id,
    operation_id,
    idempotency_key,
    key_id,
    intent_digest,
    signing_session_id,
    participating_peers,
    status
  ) VALUES (
    v_inserted.id,
    'RESERVED',
    v_inserted.request_id,
    v_inserted.operation_id,
    v_inserted.idempotency_key,
    v_inserted.key_id,
    v_inserted.intent_digest,
    v_inserted.signing_session_id,
    v_inserted.participating_peers,
    v_inserted.status
  );

  RETURN jsonb_build_object(
    'outcome', 'RESERVED',
    'id', v_inserted.id,
    'status', v_inserted.status,
    'kyt_screening_id', v_inserted.kyt_screening_id
  );
END
$$;

-- Record final outcome (or transition RESERVED -> SIGNING -> SIGNED/REJECTED/FAILED) atomically.
CREATE OR REPLACE FUNCTION public.record_custody_signer_outcome(
  p_operation_row_id uuid,
  p_status text,
  p_tx_hash text DEFAULT NULL,
  p_signed_envelope_sha256 text DEFAULT NULL,
  p_signing_session_id text DEFAULT NULL,
  p_participating_peers smallint[] DEFAULT NULL,
  p_failure_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  v_row public.custody_signer_operations%ROWTYPE;
  v_next text := UPPER(BTRIM(COALESCE(p_status, '')));
  v_event text;
BEGIN
  IF v_next NOT IN ('SIGNING', 'SIGNED', 'BROADCASTED', 'CONFIRMED', 'REJECTED', 'FAILED') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_INVALID_STATUS_TRANSITION'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT *
  INTO v_row
  FROM public.custody_signer_operations
  WHERE id = p_operation_row_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_OPERATION_NOT_FOUND'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_row.status IN ('SIGNED', 'BROADCASTED', 'CONFIRMED') AND v_next IN ('RESERVED', 'SIGNING', 'REJECTED', 'FAILED') THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_TERMINAL_STATE_LOCKED'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_next IN ('SIGNED', 'BROADCASTED', 'CONFIRMED')
     AND COALESCE(array_length(COALESCE(p_participating_peers, v_row.participating_peers), 1), 0) < v_row.threshold_required THEN
    RAISE EXCEPTION 'CUSTODY_SIGNER_QUORUM_NOT_MET'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.custody_signer_operations
  SET
    status = v_next,
    tx_hash = COALESCE(NULLIF(BTRIM(p_tx_hash), ''), tx_hash),
    signed_envelope_sha256 = COALESCE(NULLIF(BTRIM(p_signed_envelope_sha256), ''), signed_envelope_sha256),
    signing_session_id = COALESCE(NULLIF(BTRIM(p_signing_session_id), ''), signing_session_id),
    participating_peers = COALESCE(p_participating_peers, participating_peers),
    failure_reason = COALESCE(NULLIF(BTRIM(p_failure_reason), ''), failure_reason),
    updated_at = now()
  WHERE id = p_operation_row_id
  RETURNING * INTO v_row;

  v_event := CASE
    WHEN v_next = 'SIGNING' THEN 'SIGNING_STARTED'
    ELSE v_next
  END;

  INSERT INTO public.custody_signer_audit_events (
    operation_row_id,
    event_type,
    request_id,
    operation_id,
    idempotency_key,
    key_id,
    intent_digest,
    signing_session_id,
    participating_peers,
    status,
    reason,
    tx_hash
  ) VALUES (
    v_row.id,
    v_event,
    v_row.request_id,
    v_row.operation_id,
    v_row.idempotency_key,
    v_row.key_id,
    v_row.intent_digest,
    v_row.signing_session_id,
    v_row.participating_peers,
    v_row.status,
    v_row.failure_reason,
    v_row.tx_hash
  );

  RETURN jsonb_build_object(
    'id', v_row.id,
    'status', v_row.status,
    'tx_hash', v_row.tx_hash,
    'signing_session_id', v_row.signing_session_id,
    'participating_peers', v_row.participating_peers,
    'updated_at', v_row.updated_at
  );
END
$$;

REVOKE ALL ON FUNCTION public.reserve_custody_signer_operation(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_custody_signer_operation(
  text, text, text, text, uuid, text, text, text, text, text, text, text, text, text, text, text, timestamptz, text, smallint
) TO service_role;

REVOKE ALL ON FUNCTION public.record_custody_signer_outcome(
  uuid, text, text, text, text, smallint[], text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_custody_signer_outcome(
  uuid, text, text, text, text, smallint[], text
) TO service_role;
