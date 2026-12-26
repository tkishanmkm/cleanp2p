-- Durable replay protection for the isolated policy attestor.
-- The 121-second claim expiry covers the full +/-60 second timestamp acceptance window.
CREATE TABLE IF NOT EXISTS public.custody_policy_attestor_requests (
  request_id uuid PRIMARY KEY,
  key_id text NOT NULL CHECK (pg_catalog.length(key_id) BETWEEN 1 AND 128),
  intent_digest text NOT NULL CHECK (intent_digest ~ '^[0-9a-f]{64}$'),
  received_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT custody_policy_attestor_requests_expiry_check
    CHECK (expires_at > received_at)
);

CREATE INDEX IF NOT EXISTS idx_custody_policy_attestor_requests_expires_at
  ON public.custody_policy_attestor_requests (expires_at);

ALTER TABLE public.custody_policy_attestor_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.custody_policy_attestor_requests
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.claim_custody_policy_attestor_request(
  p_request_id uuid,
  p_key_id text,
  p_intent_digest text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_rows integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'POLICY_ATTESTOR_REPLAY_SERVICE_ROLE_REQUIRED'
      USING ERRCODE = '42501';
  END IF;

  IF p_request_id IS NULL
     OR p_key_id IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_key_id)) NOT BETWEEN 1 AND 128
     OR p_intent_digest IS NULL
     OR p_intent_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'POLICY_ATTESTOR_REPLAY_CLAIM_INVALID'
      USING ERRCODE = '22023';
  END IF;

  -- Opportunistically prune a bounded batch; no request can evict a live claim.
  WITH expired AS (
    SELECT r.request_id
    FROM public.custody_policy_attestor_requests r
    WHERE r.expires_at <= v_now
    ORDER BY r.expires_at
    LIMIT 250
    FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.custody_policy_attestor_requests r
  USING expired e
  WHERE r.request_id = e.request_id;

  INSERT INTO public.custody_policy_attestor_requests (
    request_id, key_id, intent_digest, received_at, expires_at
  )
  VALUES (
    p_request_id, pg_catalog.btrim(p_key_id), p_intent_digest,
    v_now, v_now + interval '121 seconds'
  )
  ON CONFLICT (request_id) DO NOTHING;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 1 THEN
    RETURN true;
  END IF;

  -- An expired UUID may be reclaimed; a still-live UUID is a replay regardless
  -- of whether the caller tries to bind it to different request content.
  UPDATE public.custody_policy_attestor_requests
  SET key_id = pg_catalog.btrim(p_key_id),
      intent_digest = p_intent_digest,
      received_at = v_now,
      expires_at = v_now + interval '121 seconds'
  WHERE request_id = p_request_id
    AND expires_at <= v_now;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_custody_policy_attestor_request(uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_custody_policy_attestor_request(uuid, text, text)
  TO service_role;

COMMENT ON TABLE public.custody_policy_attestor_requests
  IS 'Short-lived durable replay claims for the isolated custody policy attestor; direct access denied.';
COMMENT ON FUNCTION public.claim_custody_policy_attestor_request(uuid, text, text)
  IS 'Atomically claims a signed attestor request UUID for 121 seconds; service_role only, returns false for a live replay.';
