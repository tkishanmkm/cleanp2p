-- Harden authenticated custody approval RPCs against search_path shadowing.
-- Their REST/RPC access is intentional and caller-bound to the authenticated
-- full-admin AAL2 session; relation/function calls inside are schema-qualified.
BEGIN;

DO $preflight$
DECLARE
  v_approve regprocedure := pg_catalog.to_regprocedure(
    'public.record_authoritative_custody_approval_authenticated(text,text,text,uuid,text,text,text,text,text,text,text,timestamp with time zone)'
  );
  v_revoke regprocedure := pg_catalog.to_regprocedure(
    'public.revoke_authoritative_custody_approval_authenticated(uuid,text)'
  );
  v_approve_def text;
  v_revoke_def text;
BEGIN
  IF v_approve IS NULL OR v_revoke IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SEARCH_PATH_FUNCTION_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_approve
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_revoke
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SEARCH_PATH_OWNER_OR_ACL_MISMATCH';
  END IF;

  v_approve_def := pg_catalog.pg_get_functiondef(v_approve);
  v_revoke_def := pg_catalog.pg_get_functiondef(v_revoke);

  IF pg_catalog.strpos(v_approve_def, 'auth.uid()') = 0
     OR pg_catalog.strpos(v_approve_def, 'auth.jwt()') = 0
     OR pg_catalog.strpos(v_approve_def, 'auth.role()') = 0
     OR pg_catalog.strpos(v_approve_def, 'public.is_active_admin_identity') = 0
     OR pg_catalog.strpos(v_approve_def, 'public.record_authoritative_custody_approval') = 0
     OR pg_catalog.strpos(v_revoke_def, 'auth.uid()') = 0
     OR pg_catalog.strpos(v_revoke_def, 'auth.jwt()') = 0
     OR pg_catalog.strpos(v_revoke_def, 'auth.role()') = 0
     OR pg_catalog.strpos(v_revoke_def, 'public.is_active_admin_identity') = 0
     OR pg_catalog.strpos(v_revoke_def, 'public.custody_operation_approvals') = 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SEARCH_PATH_CALLER_BOUNDARY_ANCHOR_MISSING';
  END IF;
END;
$preflight$;

ALTER FUNCTION public.record_authoritative_custody_approval_authenticated(
  text,text,text,uuid,text,text,text,text,text,text,text,timestamptz
) SET search_path = '';

ALTER FUNCTION public.revoke_authoritative_custody_approval_authenticated(
  uuid,text
) SET search_path = '';

COMMENT ON FUNCTION public.record_authoritative_custody_approval_authenticated(
  text,text,text,uuid,text,text,text,text,text,text,text,timestamptz
) IS
  'Intentional authenticated custody-approval RPC. Requires auth.uid(), AAL2, active full-admin identity, fresh token/session evidence, and delegates to the database-owned approval recorder. Uses an empty search_path and fully qualified relations/functions.';

COMMENT ON FUNCTION public.revoke_authoritative_custody_approval_authenticated(uuid,text) IS
  'Intentional authenticated custody-approval revocation RPC. Requires auth.uid(), AAL2, active full-admin identity, and revokes only the caller-owned approval record. Uses an empty search_path and fully qualified relations/functions.';

DO $postflight$
DECLARE
  v_approve regprocedure := pg_catalog.to_regprocedure(
    'public.record_authoritative_custody_approval_authenticated(text,text,text,uuid,text,text,text,text,text,text,text,timestamp with time zone)'
  );
  v_revoke regprocedure := pg_catalog.to_regprocedure(
    'public.revoke_authoritative_custody_approval_authenticated(uuid,text)'
  );
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_approve
      AND p.proconfig @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.oid = v_revoke
      AND p.proconfig @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SEARCH_PATH_POSTFLIGHT_FAILED';
  END IF;
END;
$postflight$;

COMMIT;
