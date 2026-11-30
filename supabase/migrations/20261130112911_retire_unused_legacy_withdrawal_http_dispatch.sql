-- Retire the dormant legacy withdrawal trigger dispatcher.
-- It embedded a reusable Vault bearer in pg_net headers and targeted the old paxones.com host.
-- The production preflight proved there were no triggers, function-body callers,
-- Cron callers, or event-trigger references before this migration was applied.
DO $migration$
DECLARE
  v_function oid := pg_catalog.to_regprocedure('public.trigger_withdrawal_worker()');
BEGIN
  IF v_function IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_trigger t
    WHERE NOT t.tgisinternal
      AND t.tgfoid = v_function
  ) THEN
    RAISE EXCEPTION 'Legacy withdrawal HTTP dispatch is still attached to a trigger; refusing retirement.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    WHERE p.oid <> v_function
      AND p.prosrc ILIKE '%trigger_withdrawal_worker%'
  ) THEN
    RAISE EXCEPTION 'Legacy withdrawal HTTP dispatch has a function-body caller; refusing retirement.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM cron.job j
    WHERE j.command ILIKE '%trigger_withdrawal_worker%'
  ) THEN
    RAISE EXCEPTION 'Legacy withdrawal HTTP dispatch has a Cron caller; refusing retirement.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_event_trigger e
    WHERE e.evtfoid = v_function
  ) THEN
    RAISE EXCEPTION 'Legacy withdrawal HTTP dispatch is bound to an event trigger; refusing retirement.';
  END IF;

  EXECUTE 'DROP FUNCTION public.trigger_withdrawal_worker()';
END;
$migration$;
