-- Retire legacy administrator escrow entrypoints that bypass the canonical
-- escrow settlement ledger. Keep the functions for postgres-only forensic/manual
-- access; application and API roles must use release_trade_escrow / audited RPCs.
BEGIN;

DO $preflight$
DECLARE
  v_legacy regprocedure;
  v_canonical regprocedure := to_regprocedure('public.release_trade_escrow(uuid,uuid)');
  v_config text[];
  v_is_definer boolean;
BEGIN
  FOREACH v_legacy IN ARRAY ARRAY[
    to_regprocedure('public.admin_refund_escrow(character varying,uuid,text)'),
    to_regprocedure('public.admin_release_escrow(character varying,uuid,text)'),
    to_regprocedure('public.admin_resolve_dispute(uuid,uuid,text,text)')
  ]::regprocedure[]
  LOOP
    IF v_legacy IS NULL THEN
      RAISE EXCEPTION 'Expected legacy administrator escrow RPC is missing; refusing partial retirement.';
    END IF;
  END LOOP;

  IF v_canonical IS NULL THEN
    RAISE EXCEPTION 'Canonical release_trade_escrow(uuid,uuid) is missing; refusing legacy RPC retirement.';
  END IF;

  SELECT p.prosecdef, p.proconfig
    INTO v_is_definer, v_config
    FROM pg_catalog.pg_proc AS p
   WHERE p.oid = v_canonical;

  IF NOT v_is_definer
     OR v_config IS NULL
     OR NOT (v_config @> ARRAY['search_path=""']::text[])
     OR NOT pg_catalog.has_function_privilege('service_role', v_canonical, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_canonical, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_canonical, 'EXECUTE') THEN
    RAISE EXCEPTION 'Canonical release_trade_escrow must remain SECURITY DEFINER, empty-search-path, service-role-only.';
  END IF;
END;
$preflight$;

REVOKE ALL ON FUNCTION public.admin_refund_escrow(character varying,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_release_escrow(character varying,uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_resolve_dispute(uuid,uuid,text,text)
  FROM PUBLIC, anon, authenticated, service_role;

DO $verify$
DECLARE
  v_signature text;
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.admin_refund_escrow(character varying,uuid,text)',
    'public.admin_release_escrow(character varying,uuid,text)',
    'public.admin_resolve_dispute(uuid,uuid,text,text)'
  ]
  LOOP
    IF pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE') THEN
      RAISE EXCEPTION 'Legacy administrator escrow RPC remains executable by an application role: %', v_signature;
    END IF;
  END LOOP;

  IF NOT pg_catalog.has_function_privilege('service_role', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.release_trade_escrow(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Canonical escrow settlement RPC privileges changed unexpectedly.';
  END IF;
END;
$verify$;

COMMIT;
