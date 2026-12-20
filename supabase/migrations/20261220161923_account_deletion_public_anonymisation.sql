-- Final account-closure anonymisation.
-- Preserve the stable user UUID, trade/escrow/dispute/feedback/block records, and the
-- private Auth email reservation. Remove personal profile and public metadata only
-- after media cleanup has completed and the existing 20-day grace period expires.
BEGIN;

DO $preflight$
DECLARE
  v_username_fn oid;
  v_finalizer oid;
  v_claim_rpc oid;
  v_username_source text;
  v_required_columns text[] := ARRAY[
    'id','username','username_changed_count','account_status','deletion_completed_at',
    'deletion_scheduled_for','full_name','name','display_name','photo_url','avatar_url',
    'dob','date_of_birth','email','country','country_code','address','address_street',
    'address_city','address_postal_code','id_document_number','name_visibility','name_privacy','is_online',
    'last_seen_at','updated_at'
  ];
  v_missing_count integer;
BEGIN
  IF pg_catalog.to_regclass('public.profiles') IS NULL
     OR pg_catalog.to_regclass('public.public_profiles') IS NULL
     OR pg_catalog.to_regclass('auth.users') IS NULL
     OR pg_catalog.to_regclass('public.account_deletion_cleanup_queue') IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: required tables are missing';
  END IF;

  SELECT count(*) INTO v_missing_count
  FROM pg_catalog.unnest(v_required_columns) AS required(column_name)
  WHERE NOT EXISTS (
    SELECT 1 FROM information_schema.columns c
    WHERE c.table_schema='public' AND c.table_name='profiles'
      AND c.column_name=required.column_name
  );
  IF v_missing_count <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: % profile columns are missing', v_missing_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='auth' AND table_name='users'
      AND column_name='raw_user_meta_data' AND data_type='jsonb'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: auth.users raw_user_meta_data is unavailable';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.oid='public.profiles'::regclass
      AND c.relrowsecurity IS TRUE
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: profiles RLS is not enabled';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class idx ON idx.oid=i.indexrelid
    WHERE i.indrelid='public.profiles'::regclass
      AND idx.relname='idx_profiles_username_unique'
      AND i.indisunique AND i.indisvalid AND i.indisready
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: unique username index is missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint c
    WHERE c.conrelid='public.profiles'::regclass
      AND c.conname='username_format_check'
      AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%{5,25}%'
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: username format constraint is not the expected 5-25 character contract';
  END IF;

  v_username_fn := pg_catalog.to_regprocedure('public.check_username_change_limit()');
  IF v_username_fn IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: username trigger function is missing';
  END IF;
  SELECT pg_catalog.pg_get_functiondef(v_username_fn) INTO v_username_source;
  IF pg_catalog.pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc WHERE oid=v_username_fn)) <> 'postgres'
     OR pg_catalog.strpos(v_username_source, 'OLD.username IS DISTINCT FROM NEW.username') = 0
     OR pg_catalog.strpos(v_username_source, 'COALESCE(OLD.username_changed_count, 0) >= 1') = 0 THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: username one-time guard drifted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid='public.profiles'::regclass
      AND t.tgname='enforce_username_change_limit'
      AND NOT t.tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid='public.profiles'::regclass
      AND t.tgname='trg_sync_public_profile_projection'
      AND NOT t.tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    WHERE t.tgrelid='public.profiles'::regclass
      AND t.tgname='on_profile_username_update'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: required username/public projection triggers are missing';
  END IF;

  v_finalizer := pg_catalog.to_regprocedure('public.finalize_due_account_deletions()');
  IF v_finalizer IS NULL THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: account deletion finalizer is missing';
  END IF;
  IF pg_catalog.pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc WHERE oid=v_finalizer)) <> 'postgres'
     OR NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid=v_finalizer)
     OR NOT ((SELECT proconfig FROM pg_catalog.pg_proc WHERE oid=v_finalizer) @> ARRAY['search_path=""']::text[])
     OR pg_catalog.has_function_privilege('anon', v_finalizer, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_finalizer, 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', v_finalizer, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('postgres', v_finalizer, 'EXECUTE') THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: existing finalizer owner/security/ACL drifted';
  END IF;

  -- Validate the already-applied lease-backed queue and claim RPC directly.
  -- The pre-existing finalizer itself is intentionally upgraded by this migration.
  v_claim_rpc := pg_catalog.to_regprocedure('public.claim_account_deletion_cleanup_batch(integer,integer)');
  IF v_claim_rpc IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc AS claim_rpc
       WHERE claim_rpc.oid = v_claim_rpc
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
     ) <> 4
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class AS queue_table
       WHERE queue_table.oid = 'public.account_deletion_cleanup_queue'::regclass
         AND pg_catalog.pg_get_userbyid(queue_table.relowner) = 'postgres'
         AND queue_table.relrowsecurity IS TRUE
     )
     OR pg_catalog.has_table_privilege('anon','public.account_deletion_cleanup_queue','SELECT')
     OR pg_catalog.has_table_privilege('authenticated','public.account_deletion_cleanup_queue','SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role','public.account_deletion_cleanup_queue','SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role','public.account_deletion_cleanup_queue','INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role','public.account_deletion_cleanup_queue','UPDATE')
     OR NOT pg_catalog.has_table_privilege('service_role','public.account_deletion_cleanup_queue','DELETE') THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_PREFLIGHT_FAILED: lease claim RPC or queue owner/RLS/ACL/columns are not ready';
  END IF;
END;
$preflight$;

-- The username guard has one narrowly defined exception: a postgres-owned
-- finalizer can replace a username only during DELETION_PENDING -> DELETED,
-- while setting deletion_completed_at and the exact deterministic tombstone.
CREATE OR REPLACE FUNCTION public.check_username_change_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF OLD.username IS DISTINCT FROM NEW.username THEN
    IF current_user = 'postgres'
       AND OLD.account_status = 'DELETION_PENDING'
       AND NEW.account_status = 'DELETED'
       AND OLD.deletion_completed_at IS NULL
       AND NEW.deletion_completed_at IS NOT NULL
       AND NEW.username = ('deleted' || pg_catalog.substr(pg_catalog.md5(OLD.id::text), 1, 18)) THEN
      RETURN NEW;
    END IF;

    IF COALESCE(OLD.username_changed_count, 0) >= 1 THEN
      RAISE EXCEPTION 'Username can only be changed once! You have already changed it.';
    ELSE
      NEW.username_changed_count := COALESCE(OLD.username_changed_count, 0) + 1;
      NEW.updated_at := pg_catalog.now();
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.check_username_change_limit() OWNER TO postgres;

-- Replace only the already-installed postgres-owned finalizer. It retains its
-- lease prerequisite, media cleanup queueing, Vault checks, advisory lock and
-- server-only grants, but removes all public profile identifiers on completion.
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
REVOKE ALL ON FUNCTION public.finalize_due_account_deletions()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.finalize_due_account_deletions() TO postgres;

DO $postflight$
BEGIN
  IF pg_catalog.pg_get_userbyid((
       SELECT proowner FROM pg_catalog.pg_proc
       WHERE oid='public.finalize_due_account_deletions()'::regprocedure
     )) <> 'postgres'
     OR NOT (SELECT prosecdef FROM pg_catalog.pg_proc WHERE oid='public.finalize_due_account_deletions()'::regprocedure)
     OR NOT ((SELECT proconfig FROM pg_catalog.pg_proc WHERE oid='public.finalize_due_account_deletions()'::regprocedure) @> ARRAY['search_path=""']::text[])
     OR pg_catalog.has_function_privilege('anon','public.finalize_due_account_deletions()','EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated','public.finalize_due_account_deletions()','EXECUTE')
     OR pg_catalog.has_function_privilege('service_role','public.finalize_due_account_deletions()','EXECUTE')
     OR NOT pg_catalog.has_function_privilege('postgres','public.finalize_due_account_deletions()','EXECUTE') THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_POSTFLIGHT_FAILED: finalizer security/ACL changed';
  END IF;

  IF pg_catalog.strpos(
       pg_catalog.pg_get_functiondef('public.finalize_due_account_deletions()'::regprocedure),
       'address_postal_code = NULL'
     ) = 0
     OR pg_catalog.strpos(
       pg_catalog.pg_get_functiondef('public.finalize_due_account_deletions()'::regprocedure),
       'id_document_number = NULL'
     ) = 0 THEN
    RAISE EXCEPTION 'ACCOUNT_DELETION_ANONYMISATION_POSTFLIGHT_FAILED: PII clearing is incomplete';
  END IF;
END;
$postflight$;

COMMIT;
