BEGIN;

CREATE SCHEMA IF NOT EXISTS internal AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE IF NOT EXISTS internal.wallet_cron_auth (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
  token_hash BYTEA NOT NULL CHECK (octet_length(token_hash) = 32),
  vault_secret_id UUID NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  rotated_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS internal.wallet_cron_state (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton IS TRUE),
  worker_id TEXT,
  lease_expires_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CHECK (lease_expires_at IS NULL OR worker_id IS NOT NULL)
);

INSERT INTO internal.wallet_cron_state(singleton)
VALUES (TRUE)
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS internal.wallet_cron_runs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_name TEXT NOT NULL CHECK (job_name = 'read_only_reconciliation'),
  status TEXT NOT NULL CHECK (status IN ('succeeded', 'failed', 'skipped')),
  summary JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (pg_catalog.jsonb_typeof(summary) = 'object')
    CHECK (pg_catalog.pg_column_size(summary) <= 4096),
  failure_code TEXT CHECK (
    failure_code IS NULL OR failure_code ~ '^[A-Z0-9_]{3,80}$'
  ),
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_wallet_cron_runs_created
  ON internal.wallet_cron_runs (completed_at DESC);

REVOKE ALL ON ALL TABLES IN SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal
  REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA internal
  REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated, service_role;

DO $bootstrap_vault$
DECLARE
  v_token TEXT;
  v_token_id UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'wayones_project_url') THEN
    PERFORM vault.create_secret(
      'https://eaiwgfxoiwxepinvcykg.supabase.co',
      'wayones_project_url',
      'Supabase project URL used by the WAYONES wallet Cron job.',
      NULL
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'wayones_wallet_cron_apikey') THEN
    PERFORM vault.create_secret(
      'sb_publishable_jsHAc1XreMOAkVXuQI2X5A_c68y_6t0',
      'wayones_wallet_cron_apikey',
      'Public publishable API key for Supabase pg_net gateway requests; not a worker authorization credential.',
      NULL
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM internal.wallet_cron_auth WHERE singleton IS TRUE) THEN
    IF EXISTS (SELECT 1 FROM vault.secrets WHERE name = 'wayones_wallet_cron_token') THEN
      RAISE EXCEPTION 'A wallet Cron token exists in Vault but the internal token hash is missing; manual rotation is required';
    END IF;

    v_token := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
    v_token_id := vault.create_secret(
      v_token,
      'wayones_wallet_cron_token',
      'Dedicated 256-bit worker-only token. It authorizes only the read-only WAYONES wallet reconciliation Edge Function.',
      NULL
    );

    INSERT INTO internal.wallet_cron_auth(singleton, token_hash, vault_secret_id, is_active)
    VALUES (
      TRUE,
      extensions.digest(pg_catalog.convert_to(v_token, 'UTF8'), 'sha256'),
      v_token_id,
      TRUE
    );
  END IF;
END;
$bootstrap_vault$;

CREATE OR REPLACE FUNCTION public.validate_wallet_cron_token(p_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_expected BYTEA;
  v_candidate BYTEA;
  v_difference INTEGER := 0;
  v_index INTEGER;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_token IS NULL OR pg_catalog.octet_length(p_token) NOT BETWEEN 32 AND 256 THEN
    RETURN FALSE;
  END IF;

  SELECT token_hash INTO v_expected
  FROM internal.wallet_cron_auth
  WHERE singleton IS TRUE AND is_active IS TRUE;

  IF v_expected IS NULL OR pg_catalog.octet_length(v_expected) <> 32 THEN
    RETURN FALSE;
  END IF;

  v_candidate := extensions.digest(pg_catalog.convert_to(p_token, 'UTF8'), 'sha256');
  IF pg_catalog.octet_length(v_candidate) <> 32 THEN
    RETURN FALSE;
  END IF;

  FOR v_index IN 0..31 LOOP
    v_difference := v_difference |
      (pg_catalog.get_byte(v_expected, v_index) # pg_catalog.get_byte(v_candidate, v_index));
  END LOOP;

  RETURN v_difference = 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_wallet_cron_lease(
  p_worker_id TEXT,
  p_lease_seconds INTEGER DEFAULT 180
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_claimed BOOLEAN := FALSE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = ''
     OR pg_catalog.length(p_worker_id) > 128
     OR p_lease_seconds IS NULL
     OR p_lease_seconds < 30
     OR p_lease_seconds > 600 THEN
    RAISE EXCEPTION 'Invalid wallet Cron lease request' USING ERRCODE = '22023';
  END IF;

  UPDATE internal.wallet_cron_state
  SET worker_id = p_worker_id,
      lease_expires_at = pg_catalog.clock_timestamp()
        + pg_catalog.make_interval(secs => p_lease_seconds),
      updated_at = pg_catalog.clock_timestamp()
  WHERE singleton IS TRUE
    AND (lease_expires_at IS NULL OR lease_expires_at <= pg_catalog.clock_timestamp())
  RETURNING TRUE INTO v_claimed;

  RETURN COALESCE(v_claimed, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_wallet_cron_lease(p_worker_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_released BOOLEAN := FALSE;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  UPDATE internal.wallet_cron_state
  SET worker_id = NULL,
      lease_expires_at = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE singleton IS TRUE
    AND worker_id = p_worker_id
  RETURNING TRUE INTO v_released;

  RETURN COALESCE(v_released, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_wallet_cron_run(
  p_job_name TEXT,
  p_status TEXT,
  p_summary JSONB,
  p_started_at TIMESTAMPTZ,
  p_failure_code TEXT DEFAULT NULL
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_id BIGINT;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_job_name IS DISTINCT FROM 'read_only_reconciliation'
     OR p_status NOT IN ('succeeded', 'failed', 'skipped')
     OR p_summary IS NULL
     OR pg_catalog.jsonb_typeof(p_summary) IS DISTINCT FROM 'object'
     OR pg_catalog.pg_column_size(p_summary) > 4096
     OR p_started_at IS NULL
     OR (p_failure_code IS NOT NULL AND p_failure_code !~ '^[A-Z0-9_]{3,80}$') THEN
    RAISE EXCEPTION 'Invalid wallet Cron run record' USING ERRCODE = '22023';
  END IF;

  INSERT INTO internal.wallet_cron_runs(job_name, status, summary, failure_code, started_at)
  VALUES (p_job_name, p_status, p_summary, p_failure_code, p_started_at)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.validate_wallet_cron_token(TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_wallet_cron_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.claim_wallet_cron_lease(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_wallet_cron_lease(TEXT, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.release_wallet_cron_lease(TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_wallet_cron_lease(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.record_wallet_cron_run(TEXT, TEXT, JSONB, TIMESTAMPTZ, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_wallet_cron_run(TEXT, TEXT, JSONB, TIMESTAMPTZ, TEXT)
  TO service_role;

COMMENT ON SCHEMA internal IS
  'Private backend-only objects for the WAYONES Supabase Cron runner; not exposed through PostgREST.';
COMMENT ON FUNCTION public.validate_wallet_cron_token(TEXT) IS
  'Service-only constant-time validation of the dedicated Vault-backed wallet Cron token.';
COMMENT ON FUNCTION public.claim_wallet_cron_lease(TEXT, INTEGER) IS
  'Service-only single-run lease for the read-only wallet reconciliation Cron task.';
COMMENT ON FUNCTION public.record_wallet_cron_run(TEXT, TEXT, JSONB, TIMESTAMPTZ, TEXT) IS
  'Stores bounded, non-sensitive summaries for the read-only wallet reconciliation Cron task.';

COMMIT;
