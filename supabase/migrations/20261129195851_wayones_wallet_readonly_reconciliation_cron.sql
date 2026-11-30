BEGIN;

DO $schedule_wallet_cron$
DECLARE
  v_job_id BIGINT;
  v_command TEXT := $cron$
    SELECT net.http_post(
      url := (
        SELECT decrypted_secret
        FROM vault.decrypted_secrets
        WHERE name = 'wayones_project_url'
      ) || '/functions/v1/wallet-cron-runner',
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
        'task', 'read_only_reconciliation'
      ),
      timeout_milliseconds := 30000
    ) AS request_id;
  $cron$;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'wayones-wallet-readonly-reconciliation';

  IF v_job_id IS NULL THEN
    PERFORM cron.schedule(
      'wayones-wallet-readonly-reconciliation',
      '*/15 * * * *',
      v_command
    );
  ELSE
    PERFORM cron.alter_job(
      job_id := v_job_id,
      schedule := '*/15 * * * *',
      command := v_command,
      active := TRUE
    );
  END IF;
END;
$schedule_wallet_cron$;

COMMIT;
