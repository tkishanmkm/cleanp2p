-- Restore the canonical automatic P2P trade-expiry scheduler.
-- The historical cron row called auto_cancel_expired_p2p_trades(integer), which
-- mutates the retired p2p_orders table. The canonical worker RPC operates on
-- public.trades and routes every refund through expire_p2p_trade(uuid).

CREATE INDEX IF NOT EXISTS idx_trades_expiration_unpaid
  ON public.trades (expires_at)
  WHERE expires_at IS NOT NULL
    AND paid_at IS NULL
    AND marked_paid_at IS NULL;

DO $migration$
DECLARE
  v_job_id BIGINT;
  v_schedule CONSTANT TEXT := '* * * * *';
  v_command CONSTANT TEXT := 'SELECT public.cancel_expired_p2p_trades();';
BEGIN
  IF to_regprocedure('public.cancel_expired_p2p_trades()') IS NULL
     OR to_regprocedure('public.expire_p2p_trade(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Canonical P2P expiry RPCs are unavailable; refusing to schedule legacy cleanup';
  END IF;

  SELECT jobid
    INTO v_job_id
  FROM cron.job
  WHERE jobname = 'cancel-expired-p2p-trades-job'
  ORDER BY jobid
  LIMIT 1;

  IF v_job_id IS NULL THEN
    PERFORM cron.schedule(
      'cancel-expired-p2p-trades-job',
      v_schedule,
      v_command
    );
  ELSE
    PERFORM cron.alter_job(
      job_id := v_job_id,
      schedule := v_schedule,
      command := v_command,
      active := TRUE
    );
  END IF;
END
$migration$;
