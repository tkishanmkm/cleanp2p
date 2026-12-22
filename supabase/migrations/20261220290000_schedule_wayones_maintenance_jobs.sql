-- Supabase pg_cron maintenance for P2P restriction expiry, GCRA cleanup,
-- and fail-closed account deletion. The account job does nothing until both
-- media-cleanup Vault secrets exist; the finalizer itself rechecks them.
BEGIN;

DO $preflight$
DECLARE
  v_fn regprocedure;
  v_config text[];
  v_is_definer boolean;
  v_owner text;
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Maintenance jobs must be installed by postgres so cron runs with the trusted database owner.';
  END IF;

  IF to_regclass('cron.job') IS NULL
     OR to_regprocedure('cron.schedule(text,text,text)') IS NULL
     OR to_regprocedure('cron.unschedule(bigint)') IS NULL THEN
    RAISE EXCEPTION 'Supabase pg_cron is required for WayOnes maintenance scheduling.';
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Supabase Vault decrypted_secrets is required for fail-closed account deletion.';
  END IF;

  FOREACH v_fn IN ARRAY ARRAY[
    to_regprocedure('public.expire_and_restore_eligible_p2p_restrictions(uuid)'),
    to_regprocedure('public.purge_expired_api_rate_limit_buckets(integer)')
  ]::regprocedure[]
  LOOP
    IF v_fn IS NULL THEN
      RAISE EXCEPTION 'Required service-role maintenance RPC is missing.';
    END IF;
    SELECT p.proconfig, p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_config, v_is_definer, v_owner
      FROM pg_catalog.pg_proc p WHERE p.oid = v_fn;
    IF NOT v_is_definer
       OR v_config IS NULL
       OR NOT (v_config @> ARRAY['search_path=""']::text[])
       OR v_owner <> 'postgres'
       OR NOT pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Service-role maintenance RPC must be postgres-owned, SECURITY DEFINER, empty-search-path, and service_role-only: %', v_fn;
    END IF;
  END LOOP;

  FOREACH v_fn IN ARRAY ARRAY[
    to_regprocedure('public.finalize_due_account_deletions()'),
    to_regprocedure('public.schedule_account_deletion_media_cleanup()')
  ]::regprocedure[]
  LOOP
    IF v_fn IS NULL THEN
      RAISE EXCEPTION 'Required postgres-only account deletion function is missing.';
    END IF;
    SELECT p.proconfig, p.prosecdef, pg_catalog.pg_get_userbyid(p.proowner)
      INTO v_config, v_is_definer, v_owner
      FROM pg_catalog.pg_proc p WHERE p.oid = v_fn;
    IF NOT v_is_definer
       OR v_config IS NULL
       OR NOT (v_config @> ARRAY['search_path=""']::text[])
       OR v_owner <> 'postgres'
       OR pg_catalog.has_function_privilege('service_role', v_fn, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_fn, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Account deletion functions must remain postgres-only SECURITY DEFINER with empty search_path: %', v_fn;
    END IF;
  END LOOP;
END;
$preflight$;

-- Harden account deletion itself: empty Vault rows are not valid configuration.
CREATE OR REPLACE FUNCTION public.finalize_due_account_deletions()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_anonymized_count bigint := 0;
  v_anonymized_ids uuid[] := ARRAY[]::uuid[];
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(2070110805, 1);

  IF NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
       WHERE name = 'paxones_app_url'
         AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> ''
     )
     OR NOT EXISTS (
       SELECT 1 FROM vault.decrypted_secrets
       WHERE name = 'paxones_cron_secret'
         AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> ''
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'profiles_anonymized', 0,
      'blocked', true,
      'reason', 'Account-deletion media-cleanup Vault secrets are missing or empty.',
      'checked_at', pg_catalog.clock_timestamp()
    );
  END IF;

  -- WAYONES_ACCOUNT_DELETION_LEASE_DEPENDENCY_V1
  IF pg_catalog.to_regprocedure('public.claim_account_deletion_cleanup_batch(integer,integer)') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS claim_rpc
       WHERE claim_rpc.oid = pg_catalog.to_regprocedure('public.claim_account_deletion_cleanup_batch(integer,integer)')
         AND claim_rpc.prosecdef IS TRUE
         AND pg_catalog.pg_get_userbyid(claim_rpc.proowner) = 'postgres'
         AND claim_rpc.proconfig @> ARRAY['search_path=""']::text[]
         AND pg_catalog.has_function_privilege('service_role', claim_rpc.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('anon', claim_rpc.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('authenticated', claim_rpc.oid, 'EXECUTE')
     )
     OR (
       SELECT count(*)
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'account_deletion_cleanup_queue'
         AND column_name IN ('lease_token','lease_expires_at','next_attempt_at','attempt_count')
     ) <> 4 THEN
    RETURN pg_catalog.jsonb_build_object(
      'profiles_anonymized', 0,
      'blocked', true,
      'reason', 'Lease-backed account-deletion media cleanup migration is not installed.',
      'checked_at', pg_catalog.clock_timestamp()
    );
  END IF;

  PERFORM pg_catalog.set_config('request.jwt.claim.role', 'service_role', true);

  INSERT INTO public.account_deletion_cleanup_queue (
    user_id, b2_cleanup_required, avatar_url, photo_url
  )
  SELECT
    p.id,
    (
      COALESCE(p.avatar_url, '') LIKE '/api/media/avatar/%'
      OR COALESCE(p.photo_url, '') LIKE '/api/media/avatar/%'
      OR COALESCE(p.avatar_url, '') ILIKE '%backblazeb2.com%'
      OR COALESCE(p.photo_url, '') ILIKE '%backblazeb2.com%'
    ),
    p.avatar_url,
    p.photo_url
  FROM public.profiles AS p
  WHERE p.account_status = 'DELETION_PENDING'
    AND p.deletion_scheduled_for IS NOT NULL
    AND p.deletion_scheduled_for <= pg_catalog.clock_timestamp()
    AND p.deletion_completed_at IS NULL
  ON CONFLICT (user_id) DO NOTHING;

  WITH due_profiles AS (
    SELECT p.id
    FROM public.profiles AS p
    WHERE p.account_status = 'DELETION_PENDING'
      AND p.deletion_scheduled_for IS NOT NULL
      AND p.deletion_scheduled_for <= pg_catalog.clock_timestamp()
      AND p.deletion_completed_at IS NULL
    FOR UPDATE SKIP LOCKED
  ),
  anonymized_profiles AS (
    UPDATE public.profiles AS p
       SET status = 'deleted'::public.user_status_enum,
           account_status = 'DELETED',
           is_suspended = true,
           username = 'deleted' || pg_catalog.substr(pg_catalog.md5(p.id::text), 1, 18),
           full_name = NULL,
           name = NULL,
           display_name = 'Deleted Account',
           photo_url = NULL,
           avatar_url = NULL,
           dob = NULL,
           date_of_birth = NULL,
           email = NULL,
           country = NULL,
           country_code = NULL,
           address = NULL,
           address_street = NULL,
           address_city = NULL,
           address_postal_code = NULL,
           id_document_number = NULL,
           name_visibility = NULL,
           name_privacy = NULL,
           is_online = false,
           last_seen_at = NULL,
           deletion_completed_at = pg_catalog.clock_timestamp(),
           updated_at = pg_catalog.clock_timestamp()
      FROM due_profiles AS d
     WHERE p.id = d.id
    RETURNING p.id
  )
  SELECT
    COALESCE(pg_catalog.count(*)::bigint, 0),
    COALESCE(pg_catalog.array_agg(id), ARRAY[]::uuid[])
  INTO v_anonymized_count, v_anonymized_ids
  FROM anonymized_profiles;

  -- Keep the Auth identity/email internally reserved, but remove optional public
  -- identity metadata. The username synchronisation trigger has already written
  -- the neutral tombstone username above.
  IF pg_catalog.cardinality(v_anonymized_ids) > 0 THEN
    UPDATE auth.users AS u
       SET raw_user_meta_data = COALESCE(u.raw_user_meta_data, '{}'::jsonb)
         - ARRAY[
             'full_name','name','display_name','avatar_url','photo_url',
             'picture','given_name','family_name','phone','country','country_code',
             'address','dob','date_of_birth','email','phone_number','first_name',
             'last_name','middle_name','birthdate','postal_code','city','region','state'
           ]::text[]
     WHERE u.id = ANY(v_anonymized_ids);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'profiles_anonymized', v_anonymized_count,
    'blocked', false,
    'completed_at', pg_catalog.clock_timestamp()
  );
END;
$function$;
ALTER FUNCTION public.finalize_due_account_deletions() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finalize_due_account_deletions() FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.finalize_due_account_deletions() TO postgres;

CREATE OR REPLACE FUNCTION public.schedule_account_deletion_media_cleanup()
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_job_id bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'paxones_app_url' AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> '')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'paxones_cron_secret' AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> '') THEN
    RAISE EXCEPTION 'Configure non-empty paxones_app_url and paxones_cron_secret in Supabase Vault first.';
  END IF;

  -- WAYONES_ACCOUNT_DELETION_LEASE_DEPENDENCY_V1
  IF pg_catalog.to_regprocedure('public.claim_account_deletion_cleanup_batch(integer,integer)') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS claim_rpc
       WHERE claim_rpc.oid = pg_catalog.to_regprocedure('public.claim_account_deletion_cleanup_batch(integer,integer)')
         AND claim_rpc.prosecdef IS TRUE
         AND pg_catalog.pg_get_userbyid(claim_rpc.proowner) = 'postgres'
         AND claim_rpc.proconfig @> ARRAY['search_path=""']::text[]
         AND pg_catalog.has_function_privilege('service_role', claim_rpc.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('anon', claim_rpc.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('authenticated', claim_rpc.oid, 'EXECUTE')
     )
     OR (
       SELECT count(*)
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'account_deletion_cleanup_queue'
         AND column_name IN ('lease_token','lease_expires_at','next_attempt_at','attempt_count')
     ) <> 4 THEN
    RAISE EXCEPTION 'Apply the lease-backed account-deletion media cleanup migration before scheduling the worker.';
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'paxones-account-deletion-media-cleanup') THEN
    SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'paxones-account-deletion-media-cleanup' LIMIT 1;
    RETURN v_job_id;
  END IF;
  SELECT cron.schedule('paxones-account-deletion-media-cleanup', '17 4 * * *', 'SELECT public.invoke_account_deletion_media_cleanup();') INTO v_job_id;
  RETURN v_job_id;
END;
$function$;
ALTER FUNCTION public.schedule_account_deletion_media_cleanup() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.schedule_account_deletion_media_cleanup() FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.schedule_account_deletion_media_cleanup() TO postgres;

DO $schedule$
DECLARE
  v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'wayones-p2p-restriction-expiry' LIMIT 1;
  IF v_job_id IS NOT NULL THEN PERFORM cron.unschedule(v_job_id); END IF;
  PERFORM cron.schedule(
    'wayones-p2p-restriction-expiry',
    '1-59/5 * * * *',
    $p2p$
      DO $job$
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM public.expire_and_restore_eligible_p2p_restrictions(NULL);
      END;
      $job$;
    $p2p$
  );

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'wayones-gcra-bucket-purge' LIMIT 1;
  IF v_job_id IS NOT NULL THEN PERFORM cron.unschedule(v_job_id); END IF;
  PERFORM cron.schedule(
    'wayones-gcra-bucket-purge',
    '3,18,33,48 * * * *',
    $gcra$
      DO $job$
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM public.purge_expired_api_rate_limit_buckets(5000);
      END;
      $job$
    $gcra$
  );

  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'wayones-account-deletion-finalizer' LIMIT 1;
  IF v_job_id IS NOT NULL THEN PERFORM cron.unschedule(v_job_id); END IF;
  PERFORM cron.schedule(
    'wayones-account-deletion-finalizer',
    '15 4 * * *',
    $deletion$
      DO $job$
      DECLARE
        v_media_job_id bigint;
        v_media_job_active boolean;
      BEGIN
        IF EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'paxones_app_url' AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> '')
           AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'paxones_cron_secret' AND COALESCE(NULLIF(pg_catalog.btrim(decrypted_secret), ''), '') <> '') THEN
          SELECT jobid, active INTO v_media_job_id, v_media_job_active
            FROM cron.job
           WHERE jobname = 'paxones-account-deletion-media-cleanup'
           ORDER BY jobid DESC
           LIMIT 1;
          IF v_media_job_id IS NOT NULL AND v_media_job_active IS NOT TRUE THEN
            PERFORM cron.unschedule(v_media_job_id);
          END IF;
          PERFORM public.schedule_account_deletion_media_cleanup();
          PERFORM public.finalize_due_account_deletions();
        ELSE
          RAISE LOG 'WayOnes account deletion finalizer skipped: required Vault media-cleanup secrets are not configured.';
        END IF;
      END;
      $job$;
    $deletion$
  );
END;
$schedule$;

COMMIT;
