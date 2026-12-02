-- Step 87: reduce abandoned Didit event leases below the provider retry interval.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.kyc_webhook_events') IS NULL
     OR to_regprocedure('public.claim_didit_webhook_event(text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Didit durable event ledger/claim RPC is missing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid='public.kyc_webhook_events'::regclass
       AND conname='kyc_webhook_events_session_event_key'
  ) THEN
    RAISE EXCEPTION 'Didit event idempotency unique constraint is missing.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.claim_didit_webhook_event(
  p_session_id TEXT,
  p_event_key TEXT,
  p_payload_digest TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_existing public.kyc_webhook_events%ROWTYPE;
  v_lease_token UUID;
  v_now timestamptz := clock_timestamp();
  v_lease_expires_at timestamptz;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server execution required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_session_id IS NULL OR BTRIM(p_session_id) = '' OR LENGTH(p_session_id) > 512
     OR p_event_key IS NULL OR BTRIM(p_event_key) = '' OR LENGTH(p_event_key) > 320
     OR p_payload_digest IS NULL OR p_payload_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid Didit webhook event identity.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('didit-webhook:' || p_session_id || ':' || p_event_key, 0)
  );

  SELECT *
    INTO v_existing
    FROM public.kyc_webhook_events
   WHERE session_id = p_session_id
     AND event_key = p_event_key
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.payload_digest <> p_payload_digest THEN
      RETURN jsonb_build_object('status', 'conflict');
    END IF;

    IF v_existing.status = 'PROCESSED' THEN
      RETURN jsonb_build_object('status', 'duplicate');
    END IF;

    IF v_existing.lease_expires_at > v_now THEN
      RETURN jsonb_build_object('status', 'busy');
    END IF;
  END IF;

  v_lease_token := gen_random_uuid();
  -- Didit retries at about 1 minute and again about 4 minutes. A 30-second
  -- lease allows the first retry to recover a crashed worker, while the
  -- lease token continues to fence any late original worker.
  v_lease_expires_at := v_now + INTERVAL '30 seconds';

  IF v_existing.id IS NULL THEN
    INSERT INTO public.kyc_webhook_events (
      session_id, event_key, payload_digest, status,
      lease_token, lease_expires_at, first_seen_at, updated_at
    )
    VALUES (
      p_session_id, p_event_key, p_payload_digest, 'PROCESSING',
      v_lease_token, v_lease_expires_at, v_now, v_now
    );
  ELSE
    UPDATE public.kyc_webhook_events
       SET status = 'PROCESSING',
           lease_token = v_lease_token,
           lease_expires_at = v_lease_expires_at,
           updated_at = v_now,
           processed_at = NULL
     WHERE id = v_existing.id;
  END IF;

  RETURN jsonb_build_object(
    'status', 'claimed',
    'lease_token', v_lease_token,
    'lease_expires_at', v_lease_expires_at
  );
END;
$function$;

ALTER FUNCTION public.claim_didit_webhook_event(text,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_didit_webhook_event(text,text,text)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.claim_didit_webhook_event(text,text,text) TO service_role, postgres;

COMMIT;
