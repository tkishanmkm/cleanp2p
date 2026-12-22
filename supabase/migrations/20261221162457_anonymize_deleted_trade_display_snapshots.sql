-- Preserve transactional history while replacing denormalized public identity labels on account closure.
CREATE OR REPLACE FUNCTION public.finalize_due_account_deletions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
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

  -- Preserve the trade, feedback and block ledgers, but replace denormalized
  -- identity display snapshots so deleted personal names/usernames are not
  -- exposed in historical marketplace views.
  IF pg_catalog.cardinality(v_anonymized_ids) > 0 THEN
    UPDATE public.p2p_trades AS t
       SET buyer_display_name_snapshot = CASE
             WHEN t.buyer_id = ANY(v_anonymized_ids) THEN 'Deleted Account'
             ELSE t.buyer_display_name_snapshot
           END,
           seller_display_name_snapshot = CASE
             WHEN t.seller_id = ANY(v_anonymized_ids) THEN 'Deleted Account'
             ELSE t.seller_display_name_snapshot
           END
     WHERE t.buyer_id = ANY(v_anonymized_ids)
        OR t.seller_id = ANY(v_anonymized_ids);

    UPDATE public.feedback AS f
       SET from_username = 'Deleted Account'
     WHERE f.from_user = ANY(v_anonymized_ids);

    UPDATE public.trade_messages AS m
       SET sender_username = 'Deleted Account'
     WHERE m.sender_id = ANY (
       SELECT deleted_id::text FROM pg_catalog.unnest(v_anonymized_ids) AS deleted_id
     );

    UPDATE public.trade_system_events AS e
       SET sender_username = 'Deleted Account'
     WHERE e.sender_id = ANY(v_anonymized_ids);

    UPDATE public.public_profiles AS pp
       SET username = 'deleted' || pg_catalog.substr(pg_catalog.md5(pp.id::text), 1, 18),
           display_name = 'Deleted Account',
           avatar_url = NULL,
           photo_url = NULL
     WHERE pp.id = ANY(v_anonymized_ids);
  END IF;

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
$function$

