-- Remove the obsolete six-argument refund overload left by historical migrations.
-- Preserve the canonical five-argument internal RPC and all lease-bound wrappers.
-- No CASCADE: unexpected database dependencies must stop this migration safely.
BEGIN;

DO $migration$
DECLARE
  v_canonical regprocedure := to_regprocedure(
    'public.process_failed_withdrawal(uuid,text,numeric,text,boolean)'
  );
  v_legacy regprocedure := to_regprocedure(
    'public.process_failed_withdrawal(uuid,text,numeric,text,boolean,boolean)'
  );
BEGIN
  IF v_canonical IS NULL THEN
    RAISE EXCEPTION 'Canonical five-argument process_failed_withdrawal RPC is missing; refusing overload cleanup.';
  END IF;

  IF v_legacy IS NOT NULL THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.process_failed_withdrawal(uuid,text,numeric,text,boolean,boolean) FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'DROP FUNCTION public.process_failed_withdrawal(uuid,text,numeric,text,boolean,boolean)';
  END IF;

  IF to_regprocedure('public.process_failed_withdrawal(uuid,text,numeric,text,boolean,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'Obsolete six-argument process_failed_withdrawal overload remains after cleanup.';
  END IF;
END
$migration$;

COMMIT;
