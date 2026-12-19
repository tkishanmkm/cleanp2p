-- Restrict the raw withdrawal reservation primitive to its postgres-owned wrapper.
-- Customer/server callers must enter through request_withdrawal_idempotent so the
-- idempotency record is created and finalized atomically with the reservation.
-- Function EXECUTE ACLs only; no balances, withdrawal rows, or release controls change.

BEGIN;

DO $migration$
DECLARE
  v_raw regprocedure;
  v_wrapper regprocedure;
  v_readiness regprocedure;
  v_raw_owner oid;
  v_wrapper_owner oid;
  v_raw_definer boolean;
  v_wrapper_definer boolean;
  v_raw_config text[];
  v_wrapper_config text[];
  v_raw_acl aclitem[];
  v_wrapper_definition text;
  v_readiness_source text;
  v_unexpected_grantees text;
  v_unreviewed_callers text;
BEGIN
  v_raw := pg_catalog.to_regprocedure('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)');
  v_wrapper := pg_catalog.to_regprocedure('public.request_withdrawal_idempotent(uuid,text,text,numeric,numeric,text,numeric,text)');
  v_readiness := pg_catalog.to_regprocedure('public.get_wallet_custody_runtime_readiness()');

  IF v_raw IS NULL OR v_wrapper IS NULL OR v_readiness IS NULL THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_REQUIRED_FUNCTION_MISSING';
  END IF;

  SELECT p.proowner, p.prosecdef, p.proconfig, p.proacl
    INTO v_raw_owner, v_raw_definer, v_raw_config, v_raw_acl
  FROM pg_catalog.pg_proc AS p WHERE p.oid = v_raw;
  SELECT p.proowner, p.prosecdef, p.proconfig
    INTO v_wrapper_owner, v_wrapper_definer, v_wrapper_config
  FROM pg_catalog.pg_proc AS p WHERE p.oid = v_wrapper;

  IF pg_catalog.pg_get_userbyid(v_raw_owner) <> 'postgres'
     OR v_raw_definer IS DISTINCT FROM TRUE
     OR v_raw_config IS NULL OR NOT (v_raw_config @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_RAW_OWNER_SECURITY_MODE_OR_SEARCH_PATH_INVALID';
  END IF;
  IF v_wrapper_owner <> v_raw_owner
     OR pg_catalog.pg_get_userbyid(v_wrapper_owner) <> 'postgres'
     OR v_wrapper_definer IS DISTINCT FROM TRUE
     OR v_wrapper_config IS NULL OR NOT (v_wrapper_config @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_WRAPPER_OWNER_SECURITY_MODE_OR_SEARCH_PATH_INVALID';
  END IF;
  IF NOT pg_catalog.has_function_privilege('service_role', v_wrapper, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_wrapper, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_wrapper, 'EXECUTE') THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_IDEMPOTENT_WRAPPER_ACL_INVALID';
  END IF;

  v_wrapper_definition := pg_catalog.pg_get_functiondef(v_wrapper);
  IF pg_catalog.regexp_count(v_wrapper_definition, 'v_result := public[.]request_withdrawal[(]') <> 1 THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_WRAPPER_MUST_CALL_RAW_RPC_EXACTLY_ONCE';
  END IF;

  SELECT p.prosrc INTO v_readiness_source FROM pg_catalog.pg_proc AS p WHERE p.oid = v_readiness;
  IF pg_catalog.strpos(v_readiness_source,
       'to_regprocedure(''public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'')') = 0
     OR v_readiness_source ~* '(PERFORM|RETURN|SELECT|:=)[[:space:]]+public[.]request_withdrawal[(]' THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_READINESS_REFERENCE_IS_NOT_CHECK_ONLY';
  END IF;

  -- PL/pgSQL callers are not reliably captured by pg_depend. Scan routine bodies;
  -- only the wrapper's real invocation and the readiness check are expected.
  SELECT pg_catalog.string_agg(p.oid::regprocedure::text, ', ' ORDER BY p.oid::regprocedure::text)
    INTO v_unreviewed_callers
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid NOT IN (v_raw, v_wrapper, v_readiness)
    AND p.prosrc ILIKE '%public.request_withdrawal(%';
  IF v_unreviewed_callers IS NOT NULL THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_UNREVIEWED_DATABASE_CALLERS: %', v_unreviewed_callers;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_views WHERE definition ILIKE '%public.request_withdrawal(%'
    UNION ALL
    SELECT 1 FROM pg_catalog.pg_matviews WHERE definition ILIKE '%public.request_withdrawal(%'
    UNION ALL
    SELECT 1 FROM pg_catalog.pg_rules WHERE definition ILIKE '%public.request_withdrawal(%'
  ) THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_VIEW_OR_RULE_REFERENCE_FOUND';
  END IF;

  SELECT pg_catalog.string_agg(COALESCE(r.rolname, 'PUBLIC'), ', ' ORDER BY COALESCE(r.rolname, 'PUBLIC'))
    INTO v_unexpected_grantees
  FROM pg_catalog.aclexplode(COALESCE(v_raw_acl, pg_catalog.acldefault('f', v_raw_owner))) AS a
  LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = a.grantee
  WHERE a.privilege_type = 'EXECUTE'
    AND a.grantee <> v_raw_owner
    AND COALESCE(r.rolname, 'PUBLIC') <> 'service_role';

  IF v_unexpected_grantees IS NOT NULL
     OR pg_catalog.has_function_privilege('anon', v_raw, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_raw, 'EXECUTE') THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_PREFLIGHT_UNEXPECTED_RAW_RPC_GRANTS: %',
      COALESCE(v_unexpected_grantees, 'anon/authenticated');
  END IF;

  -- SECURITY DEFINER wrapper ownership lets its internal call run as postgres.
  -- The service-role API may call only the idempotent wrapper, not this primitive.
  REVOKE ALL ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)
    FROM PUBLIC, anon, authenticated, service_role;
  GRANT EXECUTE ON FUNCTION public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)
    TO postgres;

  IF pg_catalog.has_function_privilege('service_role', v_raw, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_raw, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_raw, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('postgres', v_raw, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_wrapper, 'EXECUTE') THEN
    RAISE EXCEPTION 'WITHDRAWAL_RAW_RPC_ACL_POSTCONDITION_FAILED';
  END IF;
END;
$migration$;

COMMIT;
