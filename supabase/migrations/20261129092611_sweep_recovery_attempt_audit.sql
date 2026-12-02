-- Record each leased ambiguous-sweep recovery/retry attempt, even without a status change.
BEGIN;

ALTER TABLE public.sweep_operation_audit_events
  DROP CONSTRAINT IF EXISTS sweep_operation_audit_events_event_type_check;
ALTER TABLE public.sweep_operation_audit_events
  ADD CONSTRAINT sweep_operation_audit_events_event_type_check
  CHECK (event_type IN (
    'SWEEP_CREATED',
    'STATUS_TRANSITION',
    'SIGNED_TRANSACTION_IDENTITY_UPDATED',
    'RECOVERY_NOTE_UPDATED',
    'RECOVERY_ATTEMPT'
  ));

CREATE OR REPLACE FUNCTION public.record_sweep_recovery_attempt(
  p_sweep_id UUID,
  p_worker_id TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sweep public.sweep_operations%ROWTYPE;
  v_actor_role TEXT;
  v_actor_subject TEXT;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to record sweep recovery attempts'
      USING ERRCODE = '42501';
  END IF;
  IF p_sweep_id IS NULL OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = ''
     OR pg_catalog.length(p_worker_id) > 128
     OR (p_reason IS NOT NULL AND pg_catalog.length(p_reason) > 500) THEN
    RAISE EXCEPTION 'Invalid sweep recovery attempt payload'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sweep
  FROM public.sweep_operations
  WHERE id = p_sweep_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_sweep.worker_id IS DISTINCT FROM p_worker_id
     OR v_sweep.lease_expires_at IS NULL
     OR v_sweep.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'Active sweep worker lease required to record recovery attempt'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.upper(coalesce(v_sweep.status, '')) NOT IN (
    'READY_TO_BROADCAST', 'BROADCASTED', 'RECOVERY_REQUIRED', 'GAS_FUNDING', 'GAS_FUNDED'
  ) THEN
    RAISE EXCEPTION 'Sweep status is not eligible for recovery attempt audit'
      USING ERRCODE = '55000';
  END IF;

  v_actor_role := nullif(pg_catalog.current_setting('request.jwt.claim.role', true), '');
  v_actor_subject := nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), '');

  INSERT INTO public.sweep_operation_audit_events (
    sweep_id, event_type, from_status, to_status, network, asset_symbol,
    worker_id, tx_hash, nonce, signed_payload_present, amount_swept,
    error_message, actor_role, actor_subject, db_session_user
  ) VALUES (
    v_sweep.id, 'RECOVERY_ATTEMPT', v_sweep.status, v_sweep.status,
    v_sweep.network, v_sweep.asset_symbol, v_sweep.worker_id,
    v_sweep.sweep_tx_hash, v_sweep.nonce,
    (nullif(pg_catalog.btrim(coalesce(v_sweep.signed_tx_hex, '')), '') IS NOT NULL),
    v_sweep.amount_swept, nullif(pg_catalog.btrim(coalesce(p_reason, '')), ''),
    v_actor_role, v_actor_subject, session_user
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sweep_id', v_sweep.id,
    'event_type', 'RECOVERY_ATTEMPT',
    'status', v_sweep.status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_sweep_recovery_attempt(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.record_sweep_recovery_attempt(UUID, TEXT, TEXT)
  TO service_role, postgres;

COMMIT;
