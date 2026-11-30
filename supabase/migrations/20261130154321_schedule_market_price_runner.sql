-- Schedule the private market-price runner through Supabase Cron and Vault.
-- The function validates the existing cron token and only upserts market reference prices.
-- No wallet, balance, deposit, withdrawal, escrow, or broadcast state is mutated.
DO $migration$
DECLARE
  v_job_id BIGINT;
  v_project_url TEXT;
  v_api_key TEXT;
  v_cron_token TEXT;
BEGIN
  IF to_regclass('cron.job') IS NULL
     OR to_regclass('vault.secrets') IS NULL
     OR to_regclass('vault.decrypted_secrets') IS NULL
     OR to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') IS NULL THEN
    RAISE EXCEPTION 'Supabase Cron, Vault, or pg_net is unavailable; market-price schedule was not installed.';
  END IF;

  SELECT decrypted_secret INTO v_project_url
  FROM vault.decrypted_secrets
  WHERE name = 'wayones_project_url';
  SELECT decrypted_secret INTO v_api_key
  FROM vault.decrypted_secrets
  WHERE name = 'wayones_wallet_cron_apikey';
  SELECT decrypted_secret INTO v_cron_token
  FROM vault.decrypted_secrets
  WHERE name = 'wayones_wallet_cron_token';

  IF v_project_url IS NULL
     OR v_project_url !~ '^https://[a-z0-9-]+[.]supabase[.]co/?$'
     OR v_api_key IS NULL OR length(v_api_key) < 20
     OR v_cron_token IS NULL OR length(v_cron_token) < 32 THEN
    RAISE EXCEPTION 'Supabase Vault market-price runner configuration is invalid; schedule was not installed.';
  END IF;

  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'wayones-market-price-update';

  IF v_job_id IS NOT NULL THEN
    PERFORM cron.unschedule(v_job_id);
  END IF;

  PERFORM cron.schedule(
    'wayones-market-price-update',
    '2-59/5 * * * *',
    $cron$
      SELECT net.http_post(
        url := (
          SELECT decrypted_secret
          FROM vault.decrypted_secrets
          WHERE name = 'wayones_project_url'
        ) || '/functions/v1/market-price-runner',
        headers := pg_catalog.jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (
            SELECT decrypted_secret
            FROM vault.decrypted_secrets
            WHERE name = 'wayones_wallet_cron_apikey'
          ),
          'x-wayones-cron-token', (
            SELECT decrypted_secret
            FROM vault.decrypted_secrets
            WHERE name = 'wayones_wallet_cron_token'
          )
        ),
        body := pg_catalog.jsonb_build_object(
          'task', 'market_price_update'
        ),
        timeout_milliseconds := 30000
      ) AS request_id;
    $cron$
  );
END;
$migration$;
