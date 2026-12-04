\set ON_ERROR_STOP on
DO $assert$
DECLARE
  v_oid oid;
  v_def text;
  v_owner text;
  v_secdef boolean;
  v_config text[];
BEGIN
  v_oid := 'public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text)'::regprocedure;
  SELECT pg_get_userbyid(proowner),prosecdef,proconfig,pg_get_functiondef(oid)
    INTO v_owner,v_secdef,v_config,v_def FROM pg_proc WHERE oid=v_oid;
  IF v_owner <> 'postgres' OR v_secdef IS DISTINCT FROM true
     OR NOT ('search_path=pg_catalog' = ANY(v_config)) THEN
    RAISE EXCEPTION 'function owner/security/search_path changed';
  END IF;
  IF position('WALLET_ASSET_REQUIRES_RECONCILIATION' IN v_def)=0
     OR position('ON CONFLICT (user_id, asset_symbol) DO NOTHING' IN v_def)=0
     OR position('WALLET_ASSET_BALANCE_INVALID' IN v_def)=0
     OR position('pg_advisory_xact_lock' IN v_def)=0 THEN
    RAISE EXCEPTION 'patched function is missing a required first-deposit or safety guard';
  END IF;
  IF position('WALLET_ASSET_NOT_PROVISIONED' IN v_def)>0 THEN
    RAISE EXCEPTION 'patched function still rejects every missing first-deposit row';
  END IF;
  IF has_function_privilege('anon',v_oid,'EXECUTE')
     OR has_function_privilege('authenticated',v_oid,'EXECUTE')
     OR has_function_privilege('service_role',v_oid,'EXECUTE')
     OR NOT has_function_privilege('postgres',v_oid,'EXECUTE') THEN
    RAISE EXCEPTION 'function grants changed';
  END IF;
  RAISE NOTICE 'PASS: owner, SECURITY DEFINER, search_path, advisory lock, first-deposit creation, ledger-history guard, corrupt-balance guard and execute ACL';
END;
$assert$;
