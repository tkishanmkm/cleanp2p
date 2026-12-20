BEGIN;

DO $p2p_helper_acl_preflight$
DECLARE
  v_function regprocedure;
  v_functions regprocedure[] := ARRAY[
    'public.count_user_active_trades(uuid)'::regprocedure,
    'public.compute_user_p2p_30d_reputation(uuid)'::regprocedure,
    'public.get_user_p2p_trade_capacity(uuid)'::regprocedure
  ];
  v_owner name;
  v_security_definer boolean;
  v_config text[];
BEGIN
  FOREACH v_function IN ARRAY v_functions LOOP
    SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_security_definer, v_config
      FROM pg_catalog.pg_proc AS p
     WHERE p.oid = v_function;

    IF v_owner IS DISTINCT FROM 'postgres'
       OR v_security_definer IS DISTINCT FROM TRUE
       OR NOT (COALESCE(v_config, ARRAY[]::text[]) @> ARRAY['search_path=""']) THEN
      RAISE EXCEPTION 'P2P helper % is not the exact reviewed postgres-owned SECURITY DEFINER routine with an empty search_path.', v_function;
    END IF;

    -- Earlier isolated hardening migrations may already have removed the
    -- authenticated grant. Accept either starting state; this migration's
    -- postflight below requires the final least-privilege state.
    IF pg_catalog.has_function_privilege('anon', v_function, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_function, 'EXECUTE') THEN
      RAISE EXCEPTION 'P2P helper % has unexpected anon/service_role ACLs.', v_function;
    END IF;
  END LOOP;

  -- count_user_active_trades and compute_user_p2p_30d_reputation are invoked
  -- internally by postgres-owned SECURITY DEFINER trigger functions. Their
  -- direct authenticated RPC grants are not needed for trigger execution.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.proname = 'enforce_p2p_ad_spam_and_pair_limits'
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosrc ILIKE '%count_user_active_trades%'
      AND p.prosrc ILIKE '%compute_user_p2p_30d_reputation%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.proname = 'enforce_user_active_trade_limit'
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosrc ILIKE '%count_user_active_trades%'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    WHERE p.proname = 'sync_user_ad_capacity_visibility_for_user'
      AND p.prosecdef
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosrc ILIKE '%count_user_active_trades%'
      AND p.prosrc ILIKE '%compute_user_p2p_30d_reputation%'
  ) THEN
    RAISE EXCEPTION 'P2P trigger-side helper call graph differs from the reviewed postgres-owned SECURITY DEFINER contract.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS caller
     WHERE caller.prosrc ILIKE '%count_user_active_trades%'
       AND caller.proname NOT IN (
         'enforce_p2p_ad_spam_and_pair_limits',
         'enforce_user_active_trade_limit',
         'sync_user_ad_capacity_visibility_for_user'
       )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS caller
     WHERE caller.prosrc ILIKE '%compute_user_p2p_30d_reputation%'
       AND caller.proname NOT IN (
         'enforce_p2p_ad_spam_and_pair_limits',
         'sync_user_ad_capacity_visibility_for_user'
       )
  ) OR EXISTS (
    SELECT 1
      FROM pg_catalog.pg_proc AS caller
     WHERE caller.prosrc ILIKE '%get_user_p2p_trade_capacity%'
  ) THEN
    RAISE EXCEPTION 'Unexpected database function caller found for a P2P helper whose authenticated grant is being removed.';
  END IF;
END;
$p2p_helper_acl_preflight$;

REVOKE EXECUTE ON FUNCTION public.count_user_active_trades(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.get_user_p2p_trade_capacity(uuid) FROM authenticated;

DO $p2p_helper_acl_postflight$
DECLARE
  v_function regprocedure;
  v_functions regprocedure[] := ARRAY[
    'public.count_user_active_trades(uuid)'::regprocedure,
    'public.compute_user_p2p_30d_reputation(uuid)'::regprocedure,
    'public.get_user_p2p_trade_capacity(uuid)'::regprocedure
  ];
BEGIN
  FOREACH v_function IN ARRAY v_functions LOOP
    IF pg_catalog.has_function_privilege('authenticated', v_function, 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', v_function, 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', v_function, 'EXECUTE')
       OR NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_proc p
         WHERE p.oid = v_function
           AND p.prosecdef
           AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
           AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
       ) THEN
      RAISE EXCEPTION 'P2P helper % least-privilege ACL postcondition failed.', v_function;
    END IF;
  END LOOP;
END;
$p2p_helper_acl_postflight$;

COMMENT ON FUNCTION public.count_user_active_trades(uuid) IS
  'Backend/trigger-only active trade count; authenticated direct RPC execution revoked. Internal trigger callers execute through postgres-owned SECURITY DEFINER functions.';
COMMENT ON FUNCTION public.compute_user_p2p_30d_reputation(uuid) IS
  'Backend/trigger-only P2P reputation computation; authenticated direct RPC execution revoked. Server routes use the service role.';
COMMENT ON FUNCTION public.get_user_p2p_trade_capacity(uuid) IS
  'Backend-only P2P capacity report; authenticated direct RPC execution revoked. Server routes use the service role.';

COMMIT;
