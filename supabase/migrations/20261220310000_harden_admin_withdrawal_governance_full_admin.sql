-- Require the canonical full-admin actor predicate at the withdrawal-governance
-- RPC boundary; do not rely solely on the application route's role check.
BEGIN;

DO $preflight$
DECLARE
  v_oid regprocedure := pg_catalog.to_regprocedure(
    'public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric)'
  );
  v_definition text;
  v_old_authorization constant text := $old$
  IF p_admin_id IS NULL OR NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A full active administrator is required.' USING ERRCODE='42501';
  END IF;
$old$;
  v_new_authorization constant text := $new$
  -- Serialize with Support Admin grant changes, then require the canonical
  -- full-admin verifier and reject every active Support Admin grant.
  PERFORM public.acquire_support_admin_actor_lock(p_admin_id);

  IF p_admin_id IS NULL
     OR NOT public.is_active_full_admin_actor(p_admin_id)
     OR EXISTS (
       SELECT 1
       FROM public.support_admin_grants AS support_grant
       WHERE support_grant.user_id = p_admin_id
         AND support_grant.is_enabled IS TRUE
     ) THEN
    RAISE EXCEPTION 'A full active administrator is required.' USING ERRCODE='42501';
  END IF;
  -- WAYONES_WITHDRAWAL_GOVERNANCE_FULL_ADMIN_BOUNDARY_V1
$new$;
  v_position integer;
BEGIN
  IF v_oid IS NULL
     OR pg_catalog.to_regprocedure('public.is_active_full_admin_actor(uuid)') IS NULL
     OR pg_catalog.to_regprocedure('public.acquire_support_admin_actor_lock(uuid)') IS NULL
     OR pg_catalog.to_regclass('public.support_admin_grants') IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM information_schema.columns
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
    RAISE EXCEPTION 'Withdrawal governance RPC owner, SECURITY DEFINER, search_path or server-only grants changed';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  IF pg_catalog.strpos(v_definition,'WAYONES_WITHDRAWAL_GOVERNANCE_FULL_ADMIN_BOUNDARY_V1')>0 THEN
    RETURN;
  END IF;

  v_position := pg_catalog.strpos(v_definition,v_old_authorization);
  IF v_position=0
     OR pg_catalog.strpos(
       pg_catalog.substr(v_definition,v_position+pg_catalog.length(v_old_authorization)),
       v_old_authorization
     )<>0 THEN
    RAISE EXCEPTION 'Withdrawal governance authorization block differs from reviewed source; refusing a blind patch';
  END IF;

  v_definition := pg_catalog.replace(v_definition,v_old_authorization,v_new_authorization);
  EXECUTE v_definition;
END;
$preflight$;

DO $postconditions$
DECLARE
  v_oid regprocedure := pg_catalog.to_regprocedure(
    'public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric)'
  );
  v_definition text;
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Withdrawal governance RPC disappeared after hardening';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_oid) INTO v_definition;
  IF pg_catalog.strpos(v_definition,'WAYONES_WITHDRAWAL_GOVERNANCE_FULL_ADMIN_BOUNDARY_V1')=0
     OR pg_catalog.strpos(v_definition,'public.acquire_support_admin_actor_lock(p_admin_id)')=0
     OR pg_catalog.strpos(v_definition,'public.is_active_full_admin_actor(p_admin_id)')=0
     OR pg_catalog.strpos(v_definition,'FROM public.support_admin_grants AS support_grant')=0
     OR pg_catalog.strpos(v_definition,'public.is_active_admin_identity(p_admin_id)')>0
     OR NOT EXISTS (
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
    RAISE EXCEPTION 'Withdrawal governance full-admin boundary or existing RPC contract was not preserved';
  END IF;
END;
$postconditions$;

COMMIT;
