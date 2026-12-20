BEGIN;

-- pg_net persists request headers in net.http_request_queue. Never place the
-- reusable Vault cron token in those headers: send a short-lived HMAC instead.
DO $wallet_cron_hmac_preflight$
BEGIN
  IF pg_catalog.to_regclass('internal.wallet_cron_auth') IS NULL
     OR pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL
     OR pg_catalog.to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL
     OR pg_catalog.to_regclass('cron.job') IS NULL THEN
    RAISE EXCEPTION 'Wallet Cron HMAC hardening prerequisites are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM internal.wallet_cron_auth auth
      JOIN vault.secrets secret ON secret.id = auth.vault_secret_id
      JOIN vault.decrypted_secrets decrypted ON decrypted.id = secret.id
     WHERE auth.singleton IS TRUE
       AND auth.is_active IS TRUE
       AND secret.name = 'wayones_wallet_cron_token'
       AND pg_catalog.octet_length(decrypted.decrypted_secret) >= 32
       AND auth.token_hash = extensions.digest(
         pg_catalog.convert_to(decrypted.decrypted_secret, 'UTF8'),
         'sha256'
       )
  ) THEN
    RAISE EXCEPTION 'Active wallet Cron Vault token/hash pair is missing, weak or inconsistent.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM vault.decrypted_secrets
    WHERE name = 'wayones_project_url'
      AND decrypted_secret ~ '^https://[^/[:space:]]+'
  ) OR NOT EXISTS (
    SELECT 1
    FROM vault.decrypted_secrets
    WHERE name = 'wayones_wallet_cron_apikey'
      AND pg_catalog.length(pg_catalog.btrim(decrypted_secret)) > 0
  ) THEN
    RAISE EXCEPTION 'Wallet Cron project URL or API key Vault configuration is missing or invalid.';
  END IF;

  IF pg_catalog.to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NULL
     OR pg_catalog.to_regprocedure('extensions.hmac(bytea,bytea,text)') IS NULL
     OR pg_catalog.to_regprocedure('extensions.digest(bytea,text)') IS NULL THEN
    RAISE EXCEPTION 'Wallet Cron HMAC or pg_cron command-update capability is unavailable.';
  END IF;
END;
$wallet_cron_hmac_preflight$;

CREATE TABLE IF NOT EXISTS internal.wallet_cron_requests (
  request_id UUID PRIMARY KEY,
  task TEXT NOT NULL CHECK (task IN ('read_only_reconciliation', 'market_price_update')),
  requested_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

ALTER TABLE internal.wallet_cron_requests OWNER TO postgres;
ALTER TABLE internal.wallet_cron_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.wallet_cron_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE internal.wallet_cron_requests FROM PUBLIC, anon, authenticated, service_role;
DROP POLICY IF EXISTS wallet_cron_requests_deny_all ON internal.wallet_cron_requests;
CREATE POLICY wallet_cron_requests_deny_all
  ON internal.wallet_cron_requests
  FOR ALL
  TO PUBLIC
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE OR REPLACE FUNCTION public.verify_wallet_cron_signature(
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
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_timestamp IS NULL
     OR p_timestamp !~ '^[0-9]{10}$'
     OR p_request_id IS NULL
     OR p_task IS NULL
     OR p_task NOT IN ('read_only_reconciliation', 'market_price_update')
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
    FROM internal.wallet_cron_auth AS auth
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

  DELETE FROM internal.wallet_cron_requests
   WHERE requested_at < pg_catalog.clock_timestamp() - INTERVAL '1 day';

  INSERT INTO internal.wallet_cron_requests(request_id, task, requested_at)
  VALUES (p_request_id, p_task, pg_catalog.to_timestamp(v_epoch))
  ON CONFLICT (request_id) DO NOTHING
  RETURNING request_id INTO v_claimed_request_id;

  RETURN v_claimed_request_id IS NOT NULL;
END;
$function$;

ALTER FUNCTION public.verify_wallet_cron_signature(TEXT, UUID, TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.verify_wallet_cron_signature(TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_wallet_cron_signature(TEXT, UUID, TEXT, TEXT)
  TO service_role;

COMMENT ON FUNCTION public.verify_wallet_cron_signature(TEXT, UUID, TEXT, TEXT) IS
  'Service-role-only wallet Cron HMAC validation; 120-second timestamp window, token-hash consistency, constant-time comparison and one-time request ID replay protection.';

DO $reschedule_wallet_cron_hmac$
DECLARE
  v_job_id BIGINT;
  v_schedule TEXT;
  v_active BOOLEAN;
  v_existing_command TEXT;
  v_expected_schedule TEXT;
  v_expected_active BOOLEAN;
  v_wallet_command TEXT := $wallet$
    DO $dispatch$
    DECLARE
      v_project_url TEXT;
      v_api_key TEXT;
      v_signing_key TEXT;
      v_timestamp TEXT;
      v_request_id UUID := pg_catalog.gen_random_uuid();
      v_signature TEXT;
      v_task TEXT := 'read_only_reconciliation';
    BEGIN
      SELECT pg_catalog.rtrim(decrypted_secret, '/')
        INTO v_project_url
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_project_url';
      SELECT decrypted_secret INTO v_api_key
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_wallet_cron_apikey';
      SELECT decrypted_secret INTO v_signing_key
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_wallet_cron_token';

      IF v_project_url IS NULL OR v_api_key IS NULL
         OR v_signing_key IS NULL OR pg_catalog.octet_length(v_signing_key) < 32 THEN
        RAISE EXCEPTION 'Wallet Cron HMAC Vault configuration is incomplete.';
      END IF;

      v_timestamp := EXTRACT(epoch FROM pg_catalog.clock_timestamp())::BIGINT::TEXT;
      v_signature := pg_catalog.encode(
        extensions.hmac(
          pg_catalog.convert_to(v_timestamp || '.' || v_request_id::TEXT || '.' || v_task, 'UTF8'),
          pg_catalog.convert_to(v_signing_key, 'UTF8'),
          'sha256'
        ),
        'hex'
      );

      PERFORM net.http_post(
        url := v_project_url || '/functions/v1/wallet-cron-runner',
        headers := pg_catalog.jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', v_api_key,
          'x-wayones-cron-timestamp', v_timestamp,
          'x-wayones-cron-request-id', v_request_id::TEXT,
          'x-wayones-cron-signature', v_signature
        ),
        body := pg_catalog.jsonb_build_object('task', v_task),
        timeout_milliseconds := 30000
      );
    END;
    $dispatch$;
  $wallet$;
  v_market_command TEXT := $market$
    DO $dispatch$
    DECLARE
      v_project_url TEXT;
      v_api_key TEXT;
      v_signing_key TEXT;
      v_timestamp TEXT;
      v_request_id UUID := pg_catalog.gen_random_uuid();
      v_signature TEXT;
      v_task TEXT := 'market_price_update';
    BEGIN
      SELECT pg_catalog.rtrim(decrypted_secret, '/')
        INTO v_project_url
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_project_url';
      SELECT decrypted_secret INTO v_api_key
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_wallet_cron_apikey';
      SELECT decrypted_secret INTO v_signing_key
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_wallet_cron_token';

      IF v_project_url IS NULL OR v_api_key IS NULL
         OR v_signing_key IS NULL OR pg_catalog.octet_length(v_signing_key) < 32 THEN
        RAISE EXCEPTION 'Market-price Cron HMAC Vault configuration is incomplete.';
      END IF;

      v_timestamp := EXTRACT(epoch FROM pg_catalog.clock_timestamp())::BIGINT::TEXT;
      v_signature := pg_catalog.encode(
        extensions.hmac(
          pg_catalog.convert_to(v_timestamp || '.' || v_request_id::TEXT || '.' || v_task, 'UTF8'),
          pg_catalog.convert_to(v_signing_key, 'UTF8'),
          'sha256'
        ),
        'hex'
      );

      PERFORM net.http_post(
        url := v_project_url || '/functions/v1/market-price-runner',
        headers := pg_catalog.jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', v_api_key,
          'x-wayones-cron-timestamp', v_timestamp,
          'x-wayones-cron-request-id', v_request_id::TEXT,
          'x-wayones-cron-signature', v_signature
        ),
        body := pg_catalog.jsonb_build_object('task', v_task),
        timeout_milliseconds := 30000
      );
    END;
    $dispatch$;
  $market$;
BEGIN
  SELECT jobid, schedule, active, command
    INTO v_job_id, v_schedule, v_active, v_existing_command
    FROM cron.job
   WHERE jobname = 'wayones-wallet-readonly-reconciliation'
     AND username = 'postgres';
  IF v_job_id IS NULL OR v_schedule IS NULL OR v_existing_command IS NULL THEN
    RAISE EXCEPTION 'Expected postgres-owned wallet reconciliation Cron job is missing.';
  END IF;
  IF NOT (
    (pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') > 0
      AND pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') = 0)
    OR
    (pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') > 0
      AND pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') = 0)
  ) THEN
    RAISE EXCEPTION 'Wallet reconciliation Cron command is not the reviewed legacy or HMAC protocol.';
  END IF;
  v_expected_schedule := v_schedule;
  v_expected_active := v_active;
  PERFORM cron.alter_job(job_id := v_job_id, command := v_wallet_command, active := v_active);

  SELECT schedule, active, command
    INTO v_schedule, v_active, v_existing_command
    FROM cron.job
   WHERE jobid = v_job_id
     AND username = 'postgres';
  IF v_schedule IS NULL OR v_active IS NULL OR v_existing_command IS NULL
     OR v_schedule IS DISTINCT FROM v_expected_schedule
     OR v_active IS DISTINCT FROM v_expected_active
     OR pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') = 0
     OR pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') > 0 THEN
    RAISE EXCEPTION 'Wallet reconciliation Cron HMAC command postflight failed.';
  END IF;

  SELECT jobid, schedule, active, command
    INTO v_job_id, v_schedule, v_active, v_existing_command
    FROM cron.job
   WHERE jobname = 'wayones-market-price-update'
     AND username = 'postgres';
  IF v_job_id IS NULL OR v_schedule IS NULL OR v_existing_command IS NULL THEN
    RAISE EXCEPTION 'Expected postgres-owned market-price Cron job is missing.';
  END IF;
  IF NOT (
    (pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') > 0
      AND pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') = 0)
    OR
    (pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') > 0
      AND pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') = 0)
  ) THEN
    RAISE EXCEPTION 'Market-price Cron command is not the reviewed legacy or HMAC protocol.';
  END IF;
  v_expected_schedule := v_schedule;
  v_expected_active := v_active;
  PERFORM cron.alter_job(job_id := v_job_id, command := v_market_command, active := v_active);

  SELECT schedule, active, command
    INTO v_schedule, v_active, v_existing_command
    FROM cron.job
   WHERE jobid = v_job_id
     AND username = 'postgres';
  IF v_schedule IS NULL OR v_active IS NULL OR v_existing_command IS NULL
     OR v_schedule IS DISTINCT FROM v_expected_schedule
     OR v_active IS DISTINCT FROM v_expected_active
     OR pg_catalog.strpos(v_existing_command, 'x-wayones-cron-signature') = 0
     OR pg_catalog.strpos(v_existing_command, 'x-wayones-cron-token') > 0 THEN
    RAISE EXCEPTION 'Market-price Cron HMAC command postflight failed.';
  END IF;
END;
$reschedule_wallet_cron_hmac$;

COMMIT;
