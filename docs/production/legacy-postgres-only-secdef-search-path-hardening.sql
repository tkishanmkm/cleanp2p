-- Narrow legacy postgres-only SECURITY DEFINER routines to pg_catalog.
-- Every application role is already denied EXECUTE; this changes no body or ACL.
BEGIN;

DO $preflight$
DECLARE
  v_item text[];
  v_signature text;
  v_expected_path text;
  v_expected_hash text;
  v_oid oid;
  v_owner name;
  v_security_definer boolean;
  v_config text[];
  v_acl text;
  v_hash text;
  v_items text[][] := ARRAY[
    ARRAY['public.acquire_withdrawal_worker_lock()','search_path=public, pg_temp','c30d018116d7a1ac94710a4b390ac50d'],
    ARRAY['public.credit_confirmed_deposit(character varying,integer,character varying,uuid,character varying,numeric)','search_path=public, pg_temp','d402106e02247a7866a1493393b28dc5'],
    ARRAY['public.execute_wallet_transfer(uuid,uuid,text,numeric,numeric,text)','search_path=pg_catalog, public, pg_temp','f77063bc097836f1a1d3005ae0036c77'],
    ARRAY['public.ingest_and_credit_deposit(text,integer,text,text,numeric,text,integer)','search_path=public, pg_temp','d78edda50092ffa300e7c74fedfce866'],
    ARRAY['public.process_user_deposit(uuid,text,numeric,text,text,text,text)','search_path=public, pg_temp','d16eaf130bdbf8036035d63a30e7333e'],
    ARRAY['public.process_user_deposit(uuid,text,text,text,numeric,text)','search_path=public, pg_temp','95e91a826d3472c35f180fd5c96659ba'],
    ARRAY['public.release_withdrawal_worker_lock()','search_path=public, pg_temp','22f77fb434699da9acc52a0387baf2d5'],
    ARRAY['public.reserve_utxos_for_sweep(uuid,text,jsonb,integer)','search_path=public, pg_temp','f1fbe3cefacb68736ddfea257b556e39']
  ];
BEGIN
  FOREACH v_item SLICE 1 IN ARRAY v_items LOOP
    v_signature := v_item[1];
    v_expected_path := v_item[2];
    v_expected_hash := v_item[3];
    v_oid := to_regprocedure(v_signature);

    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Required legacy function is missing: %.',v_signature;
    END IF;

    SELECT pg_get_userbyid(p.proowner),p.prosecdef,p.proconfig,p.proacl::text,md5(p.prosrc)
      INTO v_owner,v_security_definer,v_config,v_acl,v_hash
    FROM pg_proc p
    WHERE p.oid=v_oid;

    IF v_owner IS DISTINCT FROM 'postgres'
       OR v_security_definer IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Unexpected owner or SECURITY DEFINER state for %.',v_signature;
    END IF;

    IF v_config IS DISTINCT FROM ARRAY[v_expected_path]::text[] THEN
      RAISE EXCEPTION 'Search path changed from audited value for %.',v_signature;
    END IF;

    IF v_hash IS DISTINCT FROM v_expected_hash THEN
      RAISE EXCEPTION 'Function source fingerprint differs from reviewed production source for %.',v_signature;
    END IF;

    IF v_acl IS DISTINCT FROM '{postgres=X/postgres}'
       OR has_function_privilege('anon',v_oid,'EXECUTE')
       OR has_function_privilege('authenticated',v_oid,'EXECUTE')
       OR has_function_privilege('service_role',v_oid,'EXECUTE')
       OR EXISTS (
         SELECT 1
         FROM aclexplode(coalesce((SELECT p.proacl FROM pg_proc p WHERE p.oid=v_oid),
                                  acldefault('f',(SELECT p.proowner FROM pg_proc p WHERE p.oid=v_oid)))) a
         WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Legacy function % must remain postgres-only EXECUTE with its exact reviewed ACL.',v_signature;
    END IF;
  END LOOP;
END
$preflight$;

ALTER FUNCTION public.acquire_withdrawal_worker_lock() SET search_path = pg_catalog;
ALTER FUNCTION public.credit_confirmed_deposit(character varying,integer,character varying,uuid,character varying,numeric) SET search_path = pg_catalog;
ALTER FUNCTION public.execute_wallet_transfer(uuid,uuid,text,numeric,numeric,text) SET search_path = pg_catalog;
ALTER FUNCTION public.ingest_and_credit_deposit(text,integer,text,text,numeric,text,integer) SET search_path = pg_catalog;
ALTER FUNCTION public.process_user_deposit(uuid,text,numeric,text,text,text,text) SET search_path = pg_catalog;
ALTER FUNCTION public.process_user_deposit(uuid,text,text,text,numeric,text) SET search_path = pg_catalog;
ALTER FUNCTION public.release_withdrawal_worker_lock() SET search_path = pg_catalog;
ALTER FUNCTION public.reserve_utxos_for_sweep(uuid,text,jsonb,integer) SET search_path = pg_catalog;

DO $postflight$
DECLARE
  v_signature text;
  v_expected_hash text;
  v_oid oid;
  v_owner name;
  v_security_definer boolean;
  v_config text[];
  v_acl text;
  v_hash text;
  v_signatures text[] := ARRAY[
    'public.acquire_withdrawal_worker_lock()',
    'public.credit_confirmed_deposit(character varying,integer,character varying,uuid,character varying,numeric)',
    'public.execute_wallet_transfer(uuid,uuid,text,numeric,numeric,text)',
    'public.ingest_and_credit_deposit(text,integer,text,text,numeric,text,integer)',
    'public.process_user_deposit(uuid,text,numeric,text,text,text,text)',
    'public.process_user_deposit(uuid,text,text,text,numeric,text)',
    'public.release_withdrawal_worker_lock()',
    'public.reserve_utxos_for_sweep(uuid,text,jsonb,integer)'
  ];
  v_hashes text[] := ARRAY[
    'c30d018116d7a1ac94710a4b390ac50d',
    'd402106e02247a7866a1493393b28dc5',
    'f77063bc097836f1a1d3005ae0036c77',
    'd78edda50092ffa300e7c74fedfce866',
    'd16eaf130bdbf8036035d63a30e7333e',
    '95e91a826d3472c35f180fd5c96659ba',
    '22f77fb434699da9acc52a0387baf2d5',
    'f1fbe3cefacb68736ddfea257b556e39'
  ];
  v_index integer := 0;
BEGIN
  FOREACH v_signature IN ARRAY v_signatures LOOP
    v_index := v_index+1;
    v_expected_hash := v_hashes[v_index];
    v_oid := to_regprocedure(v_signature);

    SELECT pg_get_userbyid(p.proowner),p.prosecdef,p.proconfig,p.proacl::text,md5(p.prosrc)
      INTO v_owner,v_security_definer,v_config,v_acl,v_hash
    FROM pg_proc p
    WHERE p.oid=v_oid;

    IF v_owner IS DISTINCT FROM 'postgres'
       OR v_security_definer IS DISTINCT FROM true
       OR v_config IS DISTINCT FROM ARRAY['search_path=pg_catalog']::text[]
       OR v_hash IS DISTINCT FROM v_expected_hash
       OR v_acl IS DISTINCT FROM '{postgres=X/postgres}'
       OR has_function_privilege('anon',v_oid,'EXECUTE')
       OR has_function_privilege('authenticated',v_oid,'EXECUTE')
       OR has_function_privilege('service_role',v_oid,'EXECUTE')
       OR EXISTS (
         SELECT 1
         FROM aclexplode(coalesce((SELECT p.proacl FROM pg_proc p WHERE p.oid=v_oid),
                                  acldefault('f',(SELECT p.proowner FROM pg_proc p WHERE p.oid=v_oid)))) a
         WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Legacy function search-path/owner/source/ACL postflight failed for %.',v_signature;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
