-- Append-only audit history for custodial sweep state, identity and recovery changes.
BEGIN;

CREATE TABLE IF NOT EXISTS public.sweep_operation_audit_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sweep_id UUID NOT NULL REFERENCES public.sweep_operations(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'SWEEP_CREATED',
    'STATUS_TRANSITION',
    'SIGNED_TRANSACTION_IDENTITY_UPDATED',
    'RECOVERY_NOTE_UPDATED'
  )),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  from_status TEXT,
  to_status TEXT NOT NULL,
  network TEXT NOT NULL,
  asset_symbol TEXT NOT NULL,
  worker_id TEXT,
  tx_hash TEXT,
  nonce BIGINT,
  signed_payload_present BOOLEAN NOT NULL DEFAULT FALSE,
  amount_swept NUMERIC,
  error_message TEXT,
  actor_role TEXT,
  actor_subject TEXT,
  db_session_user TEXT NOT NULL DEFAULT session_user
);

CREATE INDEX IF NOT EXISTS idx_sweep_operation_audit_events_sweep
  ON public.sweep_operation_audit_events (sweep_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sweep_operation_audit_events_status
  ON public.sweep_operation_audit_events (to_status, recorded_at DESC);

ALTER TABLE public.sweep_operation_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.sweep_operation_audit_events
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT USAGE, SELECT ON SEQUENCE public.sweep_operation_audit_events_id_seq TO postgres;

CREATE OR REPLACE FUNCTION public.prevent_sweep_operation_audit_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Sweep operation audit events are append-only'
    USING ERRCODE = '55000';
END;
$$;

CREATE OR REPLACE FUNCTION public.record_sweep_operation_audit_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_event_type TEXT;
  v_from_status TEXT;
  v_actor_role TEXT;
  v_actor_subject TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_event_type := 'SWEEP_CREATED';
    v_from_status := NULL;
  ELSE
    IF OLD.status IS DISTINCT FROM NEW.status THEN
      v_event_type := 'STATUS_TRANSITION';
    ELSIF OLD.signed_tx_hex IS DISTINCT FROM NEW.signed_tx_hex
       OR OLD.sweep_tx_hash IS DISTINCT FROM NEW.sweep_tx_hash
       OR OLD.nonce IS DISTINCT FROM NEW.nonce THEN
      v_event_type := 'SIGNED_TRANSACTION_IDENTITY_UPDATED';
    ELSIF OLD.error_message IS DISTINCT FROM NEW.error_message THEN
      v_event_type := 'RECOVERY_NOTE_UPDATED';
    ELSE
      RETURN NEW;
    END IF;
    v_from_status := OLD.status;
  END IF;

  v_actor_role := nullif(pg_catalog.current_setting('request.jwt.claim.role', true), '');
  v_actor_subject := nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), '');

  INSERT INTO public.sweep_operation_audit_events (
    sweep_id, event_type, from_status, to_status, network, asset_symbol,
    worker_id, tx_hash, nonce, signed_payload_present, amount_swept,
    error_message, actor_role, actor_subject, db_session_user
  ) VALUES (
    NEW.id, v_event_type, v_from_status, NEW.status, NEW.network, NEW.asset_symbol,
    NEW.worker_id, CASE WHEN TG_OP = 'INSERT' THEN NEW.sweep_tx_hash ELSE coalesce(NEW.sweep_tx_hash, OLD.sweep_tx_hash) END, NEW.nonce,
    (nullif(pg_catalog.btrim(coalesce(NEW.signed_tx_hex, '')), '') IS NOT NULL),
    NEW.amount_swept, NEW.error_message, v_actor_role, v_actor_subject, session_user
  );

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_record_sweep_operation_created_audit
  ON public.sweep_operations;
CREATE TRIGGER trg_record_sweep_operation_created_audit
AFTER INSERT ON public.sweep_operations
FOR EACH ROW EXECUTE FUNCTION public.record_sweep_operation_audit_event();

DROP TRIGGER IF EXISTS trg_record_sweep_operation_change_audit
  ON public.sweep_operations;
CREATE TRIGGER trg_record_sweep_operation_change_audit
AFTER UPDATE OF status, signed_tx_hex, sweep_tx_hash, nonce, error_message
ON public.sweep_operations
FOR EACH ROW EXECUTE FUNCTION public.record_sweep_operation_audit_event();

DROP TRIGGER IF EXISTS trg_prevent_sweep_operation_audit_update
  ON public.sweep_operation_audit_events;
CREATE TRIGGER trg_prevent_sweep_operation_audit_update
BEFORE UPDATE OR DELETE ON public.sweep_operation_audit_events
FOR EACH ROW EXECUTE FUNCTION public.prevent_sweep_operation_audit_mutation();

REVOKE ALL ON FUNCTION public.prevent_sweep_operation_audit_mutation()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE ALL ON FUNCTION public.record_sweep_operation_audit_event()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.prevent_sweep_operation_audit_mutation()
  TO postgres;
GRANT EXECUTE ON FUNCTION public.record_sweep_operation_audit_event()
  TO postgres;

CREATE OR REPLACE FUNCTION public.get_sweep_operation_audit_events(
  p_sweep_id UUID,
  p_limit INTEGER DEFAULT 100
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_events JSONB;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to read sweep audit events'
      USING ERRCODE = '42501';
  END IF;
  IF p_sweep_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
    RAISE EXCEPTION 'Invalid sweep audit query'
      USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(
    pg_catalog.jsonb_agg(to_jsonb(e) ORDER BY e.id DESC),
    '[]'::jsonb
  )
  INTO v_events
  FROM (
    SELECT id, sweep_id, event_type, recorded_at, from_status, to_status,
           network, asset_symbol, worker_id, tx_hash, nonce,
           signed_payload_present, amount_swept, error_message,
           actor_role, actor_subject, db_session_user
    FROM public.sweep_operation_audit_events
    WHERE sweep_id = p_sweep_id
    ORDER BY id DESC
    LIMIT p_limit
  ) AS e;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sweep_id', p_sweep_id,
    'events', v_events
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_sweep_operation_audit_events(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.get_sweep_operation_audit_events(UUID, INTEGER)
  TO service_role, postgres;

COMMIT;
