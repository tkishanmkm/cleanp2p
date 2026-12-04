CREATE OR REPLACE FUNCTION public.verify_deposit_confirmation_worker_signature(
  p_timestamp TEXT,
  p_request_id UUID,
  p_task TEXT,
  p_signature TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_expected_hash BYTEA;
  v_secret TEXT;
  v_actual_hash BYTEA;
  v_expected_signature BYTEA;
  v_provided_signature BYTEA;
  v_difference INTEGER := 0;
  v_index INTEGER;
  v_epoch BIGINT;
  v_claimed_request_id UUID;
  v_message TEXT;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_timestamp IS NULL
     OR p_timestamp !~ '^[0-9]{10}$'
     OR p_request_id IS NULL
     OR p_task IS DISTINCT FROM 'deposit_confirmation'
     OR p_signature IS NULL
     OR p_signature !~ '^[0-9a-fA-F]{64}$' THEN
    RETURN FALSE;
  END IF;

  v_epoch := p_timestamp::BIGINT;
  IF pg_catalog.abs(
       EXTRACT(epoch FROM pg_catalog.clock_timestamp())::BIGINT - v_epoch
     ) > 120 THEN
    RETURN FALSE;
  END IF;

  SELECT auth.token_hash, secret.decrypted_secret
    INTO v_expected_hash, v_secret
    FROM internal.deposit_confirmation_worker_auth AS auth
    JOIN vault.decrypted_secrets AS secret
      ON secret.id = auth.vault_secret_id
   WHERE auth.singleton IS TRUE
     AND auth.is_active IS TRUE;

  IF v_expected_hash IS NULL
     OR pg_catalog.octet_length(v_expected_hash) <> 32
     OR v_secret IS NULL
     OR pg_catalog.octet_length(v_secret) < 32 THEN
    RETURN FALSE;
  END IF;

  -- Detect a Vault/key-record mismatch before using the signing key.
  v_actual_hash := extensions.digest(pg_catalog.convert_to(v_secret, 'UTF8'), 'sha256');
  v_difference := 0;
  FOR v_index IN 0..31 LOOP
    v_difference := v_difference |
      (pg_catalog.get_byte(v_expected_hash, v_index) # pg_catalog.get_byte(v_actual_hash, v_index));
  END LOOP;
  IF v_difference <> 0 THEN
    RETURN FALSE;
  END IF;

  v_message := p_timestamp || '.' || p_request_id::TEXT || '.' || p_task;
  v_expected_signature := extensions.hmac(
    pg_catalog.convert_to(v_message, 'UTF8'),
    pg_catalog.convert_to(v_secret, 'UTF8'),
    'sha256'
  );
  v_provided_signature := pg_catalog.decode(p_signature, 'hex');

  v_difference := 0;
  FOR v_index IN 0..31 LOOP
    v_difference := v_difference |
      (pg_catalog.get_byte(v_expected_signature, v_index) # pg_catalog.get_byte(v_provided_signature, v_index));
  END LOOP;
  IF v_difference <> 0 THEN
    RETURN FALSE;
  END IF;

  -- Keep the replay ledger bounded. A valid request ID can be accepted once.
  DELETE FROM internal.deposit_confirmation_worker_requests
   WHERE requested_at < pg_catalog.clock_timestamp() - INTERVAL '1 day';

  INSERT INTO internal.deposit_confirmation_worker_requests(request_id, requested_at)
  VALUES (p_request_id, pg_catalog.to_timestamp(v_epoch))
  ON CONFLICT (request_id) DO NOTHING
  RETURNING request_id INTO v_claimed_request_id;

  RETURN v_claimed_request_id IS NOT NULL;
END;
$function$;
ALTER FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) TO service_role;
