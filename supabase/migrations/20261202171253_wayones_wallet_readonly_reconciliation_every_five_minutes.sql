BEGIN;

DO $reconcile_wallet_cron_schedule$
DECLARE
  v_job_id BIGINT;
BEGIN
  SELECT jobid INTO v_job_id
  FROM cron.job
  WHERE jobname = 'wayones-wallet-readonly-reconciliation';

  IF v_job_id IS NULL THEN
    RAISE EXCEPTION 'Required wallet reconciliation cron job is missing';
  END IF;

  PERFORM cron.alter_job(
    job_id := v_job_id,
    schedule := '*/5 * * * *'
  );
END;
$reconcile_wallet_cron_schedule$;

COMMIT;