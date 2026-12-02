-- Keep public trader presence in sync with a private, server-owned heartbeat.
-- The public projection intentionally exposes only is_online, never last_seen_at.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL
     OR to_regclass('public.public_profiles') IS NULL THEN
    RAISE EXCEPTION 'Presence tables are missing; refusing to install expiry contract.';
  END IF;

  IF to_regprocedure('public.set_my_presence(boolean)') IS NULL THEN
    RAISE EXCEPTION 'Authenticated set_my_presence(boolean) RPC is required.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'pg_cron is required for automatic presence expiry.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'is_online'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles' AND column_name = 'last_seen_at'
  ) THEN
    RAISE EXCEPTION 'Required private profile presence columns are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'public_profiles' AND column_name = 'is_online'
  ) THEN
    RAISE EXCEPTION 'The public profile projection does not expose is_online.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.sync_public_profile_presence_freshness()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_last_seen timestamptz;
  v_is_online boolean;
BEGIN
  v_last_seen := GREATEST(
    COALESCE(NEW.last_seen_at, '-infinity'::timestamptz),
    COALESCE(NEW.last_seen, '-infinity'::timestamptz)
  );
  v_is_online := COALESCE(NEW.is_online, FALSE)
    AND v_last_seen >= pg_catalog.clock_timestamp() - interval '120 seconds';

  UPDATE public.public_profiles
     SET is_online = v_is_online
   WHERE id = NEW.id;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.sync_public_profile_presence_freshness() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.sync_public_profile_presence_freshness()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.sync_public_profile_presence_freshness() TO postgres;

DROP TRIGGER IF EXISTS zz_sync_public_profile_presence_freshness ON public.profiles;
CREATE TRIGGER zz_sync_public_profile_presence_freshness
AFTER INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.sync_public_profile_presence_freshness();

UPDATE public.profiles
   SET is_online = FALSE
 WHERE is_online IS TRUE
   AND GREATEST(
     COALESCE(last_seen_at, '-infinity'::timestamptz),
     COALESCE(last_seen, '-infinity'::timestamptz)
   ) < pg_catalog.clock_timestamp() - interval '120 seconds';

DO $schedule_presence_expiry$
DECLARE
  v_job_id bigint;
BEGIN
  FOR v_job_id IN
    SELECT jobid FROM cron.job WHERE jobname = 'wayones-presence-expiry'
  LOOP
    PERFORM cron.unschedule(v_job_id);
  END LOOP;

  PERFORM cron.schedule(
    'wayones-presence-expiry',
    '* * * * *',
    $presence_expiry$
      UPDATE public.profiles
         SET is_online = FALSE
       WHERE is_online IS TRUE
         AND GREATEST(
           COALESCE(last_seen_at, '-infinity'::timestamptz),
           COALESCE(last_seen, '-infinity'::timestamptz)
         ) < pg_catalog.clock_timestamp() - interval '120 seconds';
    $presence_expiry$
  );
END;
$schedule_presence_expiry$;

COMMENT ON FUNCTION public.sync_public_profile_presence_freshness() IS
  'Maintains the allowlisted public is_online boolean using a 120-second private heartbeat freshness window; never exposes heartbeat timestamps.';

NOTIFY pgrst, 'reload schema';
COMMIT;
