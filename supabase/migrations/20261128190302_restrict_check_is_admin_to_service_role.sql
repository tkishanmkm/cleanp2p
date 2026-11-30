-- The app calls check_is_admin only from the service-only admin balance
-- adjustment RPC. Do not expose this identity-check helper as a public RPC.
BEGIN;

DO $preflight$
DECLARE
  v_oid oid := to_regprocedure('public.check_is_admin(uuid,uuid)');
  v_admin_adjust_oid oid := to_regprocedure(
    'public.admin_adjust_balance(uuid,uuid,text,text,numeric,text)'
  );
  v_definition text;
BEGIN
  IF v_oid IS NULL OR v_admin_adjust_oid IS NULL THEN
    RAISE EXCEPTION 'Expected admin identity helper or wrapper is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid=v_oid
      AND p.prosecdef
      AND p.proconfig @> ARRAY['search_path=""']::text[]
      AND pg_get_userbyid(p.proowner)='postgres'
  ) THEN
    RAISE EXCEPTION 'check_is_admin security contract differs from reviewed source.';
  END IF;

  SELECT pg_get_functiondef(v_oid) INTO v_definition;
  IF position('p_user_id <> v_auth_uid' IN v_definition)=0
     OR position('user_uuid <> v_auth_uid' IN v_definition)=0
     OR position('v_is_banned OR v_is_suspended' IN v_definition)=0 THEN
    RAISE EXCEPTION 'check_is_admin actor binding or suspension guard is missing.';
  END IF;

  IF NOT has_function_privilege(
    'service_role',
    'public.admin_adjust_balance(uuid,uuid,text,text,numeric,text)',
    'EXECUTE'
  ) OR has_function_privilege(
    'anon',
    'public.admin_adjust_balance(uuid,uuid,text,text,numeric,text)',
    'EXECUTE'
  ) OR has_function_privilege(
    'authenticated',
    'public.admin_adjust_balance(uuid,uuid,text,text,numeric,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Admin balance wrapper is not service-role-only.';
  END IF;
END;
$preflight$;

REVOKE ALL ON FUNCTION public.check_is_admin(uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_is_admin(uuid,uuid)
  TO service_role, postgres;

COMMIT;
