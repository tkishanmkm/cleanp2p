-- Make the audited admin wallet-balance RPC use the canonical full-admin
-- identity decision and serialize with support-admin grant changes.
BEGIN;

DO $preflight$
DECLARE
  v_oid regprocedure := pg_catalog.to_regprocedure(
    'public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text)'
  );
  v_definition text;
  v_old_authorization text := $old$
  SELECT EXISTS (
    SELECT 1
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE u.id = p_admin_id
      AND coalesce(p.is_banned, false) = false
      AND coalesce(p.is_suspended, false) = false
      AND coalesce(p.is_on_hold, false) = false
      AND lower(coalesce(p.status::text, '')) NOT IN ('banned', 'suspended')
      AND (
        lower(coalesce(p.role::text, '')) = 'admin'
        OR coalesce(p.is_admin, false) = true
        OR coalesce(p.is_admin_account, false) = true
        OR lower(coalesce(u.raw_app_meta_data->>'role', '')) = 'admin'
        OR lower(coalesce(u.raw_app_meta_data->>'is_admin', 'false')) = 'true'
        OR EXISTS (
          SELECT 1 FROM public.app_admins a WHERE a.user_id = p_admin_id
        )
      )
  ) INTO v_is_admin;
$old$;
  v_new_authorization text := $new$
  -- Serialize this decision with Support Admin grant mutations. Then require
  -- the canonical full-admin verifier and explicitly reject Support Admin grants.
  PERFORM public.acquire_support_admin_actor_lock(p_admin_id);

  v_is_admin := public.is_active_full_admin_actor(p_admin_id)
    AND NOT EXISTS (
      SELECT 1
      FROM public.support_admin_grants AS support_grant
      WHERE support_grant.user_id = p_admin_id
        AND support_grant.is_enabled IS TRUE
    );
  -- WAYONES_ADMIN_BALANCE_FULL_ADMIN_BOUNDARY_V1
$new$;
  v_position integer;
BEGIN
  v_old_authorization := pg_catalog.replace(v_old_authorization, E'\r\n', E'\n');
  v_new_authorization := pg_catalog.replace(v_new_authorization, E'\r\n', E'\n');
  IF v_oid IS NULL
     OR pg_catalog.to_regprocedure('public.is_active_full_admin_actor(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public.acquire_support_admin_actor_lock(uuid)') IS NULL
     OR pg_catalog.to_regclass('public.support_admin_grants') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema='public'
         AND table_name='support_admin_grants'
         AND column_name IN ('user_id','is_enabled')
       GROUP BY table_name HAVING count(*)=2
     ) THEN
    RAISE EXCEPTION 'Canonical full-admin and Support Admin grant dependencies are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid=v_oid
      AND p.prosecdef IS TRUE
      AND pg_catalog.pg_get_userbyid(p.proowner)='postgres'
      AND 'search_path=""' = ANY(coalesce(p.proconfig, ARRAY[]::text[]))
      AND pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
    ) THEN
    RAISE EXCEPTION 'Admin balance adjustment owner, SECURITY DEFINER, search_path, or server-only grants changed';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');
  v_position := pg_catalog.strpos(v_definition,v_old_authorization);
  IF v_position=0
     OR pg_catalog.strpos(
       pg_catalog.substr(v_definition,v_position+pg_catalog.length(v_old_authorization)),
       v_old_authorization
     )<>0 THEN
    RAISE EXCEPTION 'Admin balance adjustment authorization block does not match the reviewed source; refusing a blind patch';
  END IF;

  v_definition := pg_catalog.replace(v_definition,v_old_authorization,v_new_authorization);
  EXECUTE v_definition;
END;
$preflight$;

DO $postconditions$
DECLARE
  v_oid regprocedure := pg_catalog.to_regprocedure(
    'public.admin_adjust_wallet_asset_balance(uuid,uuid,text,text,numeric,text,text)'
  );
  v_definition text;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Admin balance adjustment RPC disappeared after hardening';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  v_definition := pg_catalog.replace(v_definition, E'\r\n', E'\n');

  IF pg_catalog.strpos(v_definition,'public.acquire_support_admin_actor_lock(p_admin_id)')=0
     OR pg_catalog.strpos(v_definition,'public.is_active_full_admin_actor(p_admin_id)')=0
     OR pg_catalog.strpos(v_definition,'FROM public.support_admin_grants AS support_grant')=0
     OR pg_catalog.strpos(v_definition,'WAYONES_ADMIN_BALANCE_FULL_ADMIN_BOUNDARY_V1')=0
     OR pg_catalog.strpos(v_definition,'raw_app_meta_data->>')>0
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_proc p
       WHERE p.oid=v_oid
         AND p.prosecdef IS TRUE
         AND pg_catalog.pg_get_userbyid(p.proowner)='postgres'
         AND 'search_path=""' = ANY(coalesce(p.proconfig, ARRAY[]::text[]))
         AND pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('anon',p.oid,'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('authenticated',p.oid,'EXECUTE')
     ) THEN
    RAISE EXCEPTION 'Admin balance adjustment full-admin boundary or existing server-only function contract was not preserved';
  END IF;
END;
$postconditions$;

COMMIT;
