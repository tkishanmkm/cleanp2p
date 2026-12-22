-- Harden withdrawal approval with the canonical full-admin identity check.
-- Forward-only, exact-definition patch. Do not apply before PG17 rehearsal.
BEGIN;

DO $migration$
DECLARE
  v_oid oid := 'public.approve_withdrawal(uuid,uuid)'::regprocedure;
  v_definition text;
  v_updated text;
  v_occurrences integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = v_oid
      AND pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND p.proconfig @> ARRAY['search_path=""']
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'approve_withdrawal owner, SECURITY DEFINER, search_path or ACL preflight failed';
  END IF;

  IF to_regprocedure('public.is_active_full_admin_actor(uuid)') IS NULL
     OR to_regprocedure('public.acquire_support_admin_actor_lock(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Canonical full-admin identity or actor lock helper is missing';
  END IF;

  v_definition := pg_get_functiondef(v_oid);
  v_occurrences := (
    length(v_definition) - length(replace(
      v_definition,
      'IF NOT public.is_active_admin_identity(p_admin_id) THEN',
      ''
    ))
  ) / length('IF NOT public.is_active_admin_identity(p_admin_id) THEN');

  IF v_occurrences <> 1
     OR strpos(v_definition, 'WAYONES_WITHDRAWAL_ADMIN_PAIR_IDENTITY_TOTALS_V1') = 0
     OR strpos(v_definition, 'ADMIN_APPROVED_WITHDRAWAL') = 0
     OR strpos(v_definition, 'FOR UPDATE') = 0 THEN
    RAISE EXCEPTION 'approve_withdrawal definition differs from audited contract; migration stopped';
  END IF;

  v_updated := replace(
    v_definition,
    'IF NOT public.is_active_admin_identity(p_admin_id) THEN',
    'PERFORM public.acquire_support_admin_actor_lock(p_admin_id);' || E'\n' ||
    '  IF NOT public.is_active_full_admin_actor(p_admin_id)' || E'\n' ||
    '     OR EXISTS (' || E'\n' ||
    '       SELECT 1 FROM public.support_admin_grants g' || E'\n' ||
    '       WHERE g.user_id = p_admin_id AND g.is_enabled IS TRUE' || E'\n' ||
    '     ) THEN'
  );

  IF v_updated = v_definition
     OR strpos(v_updated, 'public.is_active_full_admin_actor(p_admin_id)') = 0
     OR strpos(v_updated, 'support_admin_grants') = 0
     OR strpos(v_updated, 'acquire_support_admin_actor_lock(p_admin_id)') = 0 THEN
    RAISE EXCEPTION 'approve_withdrawal full-admin replacement postflight failed';
  END IF;

  EXECUTE v_updated;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = v_oid
      AND pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND p.proconfig @> ARRAY['search_path=""']
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND strpos(pg_get_functiondef(p.oid), 'public.is_active_full_admin_actor(p_admin_id)') > 0
      AND strpos(pg_get_functiondef(p.oid), 'support_admin_grants') > 0
  ) THEN
    RAISE EXCEPTION 'approve_withdrawal full-admin replacement or ACL postflight failed';
  END IF;
END
$migration$;

COMMIT;
