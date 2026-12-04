BEGIN;

-- This credential is distinct from all shared CRON/WORKER secrets. The raw
-- value exists only in Supabase Vault; the private table stores its SHA-256 hash.
CREATE SCHEMA IF NOT EXISTS internal AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS internal.deposit_confirmation_worker_auth (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
  token_hash BYTEA NOT NULL CHECK (pg_catalog.octet_length(token_hash) = 32),
  vault_secret_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  rotated_at TIMESTAMPTZ
);

ALTER TABLE internal.deposit_confirmation_worker_auth OWNER TO postgres;
REVOKE ALL ON TABLE internal.deposit_confirmation_worker_auth
  FROM PUBLIC, anon, authenticated, service_role;

DO $bootstrap_confirmation_token$
DECLARE
  v_token TEXT;
  v_secret_id UUID;
  v_existing_secret_id UUID;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM internal.deposit_confirmation_worker_auth WHERE singleton IS TRUE
  ) THEN
    IF EXISTS (
      SELECT 1 FROM vault.secrets WHERE name = 'wayones_deposit_confirmation_worker_token'
    ) THEN
      RAISE EXCEPTION
        'A deposit confirmation token already exists in Vault without its hash record; rotate it manually before retrying.';
    END IF;

    v_token := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
    v_secret_id := vault.create_secret(
      v_token,
      'wayones_deposit_confirmation_worker_token',
      'Dedicated 256-bit credential for the WAYONES deposit confirmation POST endpoint.',
      NULL
    );

    INSERT INTO internal.deposit_confirmation_worker_auth(
      singleton, token_hash, vault_secret_id, is_active
    )
    VALUES (
      TRUE,
      extensions.digest(pg_catalog.convert_to(v_token, 'UTF8'), 'sha256'),
      v_secret_id,
      TRUE
    );
  ELSE
    SELECT vault_secret_id
      INTO v_existing_secret_id
      FROM internal.deposit_confirmation_worker_auth
     WHERE singleton IS TRUE AND is_active IS TRUE;

    IF v_existing_secret_id IS NULL OR NOT EXISTS (
      SELECT 1
        FROM vault.secrets
       WHERE id = v_existing_secret_id
         AND name = 'wayones_deposit_confirmation_worker_token'
    ) THEN
      RAISE EXCEPTION
        'Deposit confirmation token state is inconsistent; manual Vault/token rotation is required.';
    END IF;
  END IF;
END;
$bootstrap_confirmation_token$;

-- A signed, timestamped request prevents the raw Vault secret from ever
-- appearing in pg_net's transient HTTP header queue. A one-time request ID
-- prevents replay of a captured signature within the clock-skew window.
CREATE TABLE IF NOT EXISTS internal.deposit_confirmation_worker_requests (
  request_id UUID PRIMARY KEY,
  requested_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

ALTER TABLE internal.deposit_confirmation_worker_requests OWNER TO postgres;
REVOKE ALL ON TABLE internal.deposit_confirmation_worker_requests
  FROM PUBLIC, anon, authenticated, service_role;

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

ALTER FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT)
  TO service_role, postgres;

COMMENT ON FUNCTION public.verify_deposit_confirmation_worker_signature(TEXT, UUID, TEXT, TEXT) IS
  'Service-role-only HMAC validation with a 120-second timestamp window and one-time request-ID replay protection.';

-- Supabase Cron owns the schedule. It invokes the existing application route;
-- no Render Cron/background-worker service is created or required. Configure
-- wayones_app_base_url in Vault with the existing WAYONES HTTPS application origin
-- before applying this migration. The app must already contain the matching route.
DO $schedule_deposit_confirmation$
DECLARE
  v_app_base_url TEXT;
  v_job_id BIGINT;
  v_command TEXT := $cron$
    DO $dispatch$
    DECLARE
      v_app_base_url TEXT;
      v_signing_key TEXT;
      v_timestamp TEXT;
      v_request_id UUID := pg_catalog.gen_random_uuid();
      v_signature TEXT;
      v_body JSONB;
    BEGIN
      SELECT pg_catalog.rtrim(decrypted_secret, '/')
        INTO v_app_base_url
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_app_base_url';

      SELECT decrypted_secret
        INTO v_signing_key
        FROM vault.decrypted_secrets
       WHERE name = 'wayones_deposit_confirmation_worker_token';

      IF v_app_base_url IS NULL OR v_signing_key IS NULL THEN
        RAISE EXCEPTION 'Deposit confirmation dispatch Vault configuration is incomplete.';
      END IF;

      v_timestamp := EXTRACT(epoch FROM pg_catalog.clock_timestamp())::BIGINT::TEXT;
      v_body := pg_catalog.jsonb_build_object(
        'task', 'deposit_confirmation',
        'request_id', v_request_id
      );
      v_signature := pg_catalog.encode(
        extensions.hmac(
          pg_catalog.convert_to(
            v_timestamp || '.' || v_request_id::TEXT || '.deposit_confirmation',
            'UTF8'
          ),
          pg_catalog.convert_to(v_signing_key, 'UTF8'),
          'sha256'
        ),
        'hex'
      );

      PERFORM net.http_post(
        url := v_app_base_url || '/api/workers/confirmations',
        headers := pg_catalog.jsonb_build_object(
          'Content-Type', 'application/json',
          'x-wayones-deposit-confirmation-timestamp', v_timestamp,
          'x-wayones-deposit-confirmation-request-id', v_request_id::TEXT,
          'x-wayones-deposit-confirmation-signature', v_signature
        ),
        body := v_body,
        timeout_milliseconds := 55000
      );
    END;
    $dispatch$;
  $cron$;
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NULL THEN
    RAISE EXCEPTION 'Supabase pg_cron is not available; confirmation dispatch was not scheduled.';
  END IF;

  SELECT decrypted_secret
    INTO v_app_base_url
    FROM vault.decrypted_secrets
   WHERE name = 'wayones_app_base_url';

  v_app_base_url := pg_catalog.rtrim(COALESCE(v_app_base_url, ''), '/');
  IF v_app_base_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?$' THEN
    RAISE EXCEPTION
      'Set the wayones_app_base_url Vault secret to the WAYONES HTTPS application origin before scheduling confirmations.';
  END IF;

  SELECT jobid
    INTO v_job_id
    FROM cron.job
   WHERE jobname = 'wayones-deposit-confirmation-worker';

  IF v_job_id IS NULL THEN
    SELECT cron.schedule(
      'wayones-deposit-confirmation-worker',
      '* * * * *',
      v_command
    ) INTO v_job_id;
  END IF;

  -- Install the schedule in an inactive state. A separate operator-approved
  -- activation is required after app deployment, smoke tests and credit approval.
  PERFORM cron.alter_job(
    job_id := v_job_id,
    schedule := '* * * * *',
    command := v_command,
    active := FALSE
  );
END;
$schedule_deposit_confirmation$;

-- Extend the existing custody readiness RPC without replacing its full body:
-- a missing/disabled confirmation schedule must remain a launch blocker.
DO $extend_wallet_readiness$
DECLARE
  v_definition TEXT;
  v_needle TEXT := $$'/api/workers/withdrawal-worker'$$;
  v_added_route TEXT := $$'/api/workers/confirmations'$$;
BEGIN
  IF pg_catalog.to_regprocedure('public.get_wallet_custody_runtime_readiness()') IS NULL THEN
    RAISE EXCEPTION 'Wallet custody readiness RPC is missing; apply its prerequisite migration first.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(
    'public.get_wallet_custody_runtime_readiness()'::regprocedure
  ) INTO v_definition;

  IF pg_catalog.strpos(v_definition, v_added_route) = 0 THEN
    IF pg_catalog.length(v_definition)
         - pg_catalog.length(pg_catalog.replace(v_definition, v_needle, ''))
       <> pg_catalog.length(v_needle) THEN
      RAISE EXCEPTION
        'Wallet readiness RPC does not match the reviewed worker-route contract; refusing an ambiguous patch.';
    END IF;

    v_definition := pg_catalog.replace(
      v_definition,
      v_needle,
      v_needle || ', ' || v_added_route
    );
  END IF;

  EXECUTE v_definition;
END;
$extend_wallet_readiness$;

COMMIT;
