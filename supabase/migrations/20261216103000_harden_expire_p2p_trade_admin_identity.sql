-- Bind expire_p2p_trade administrator checks to the canonical active-admin
-- identity helper (removing stale raw_app_meta_data role checks) and pin
-- empty search_path + service_role-only ACL.
BEGIN;

DO $migration$
DECLARE
    v_oid oid := to_regprocedure('public.expire_p2p_trade(uuid)');
    v_definition text;
    v_updated text;
    v_pattern constant text := 'v_is_admin\s*:=\s*public\.is_admin\(\)\s*OR\s*EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+auth\.users\s+WHERE\s+id\s*=\s*v_auth_uid\s+AND\s*\(\s*raw_app_meta_data->>''role''\s*=\s*''admin''\s*\)\s*\);';
BEGIN
    IF v_oid IS NULL THEN
        RAISE EXCEPTION 'Required public.expire_p2p_trade(uuid) function is missing.';
    END IF;
    IF to_regprocedure('public.is_active_admin_identity(uuid)') IS NULL THEN
        RAISE EXCEPTION 'Required public.is_active_admin_identity(uuid) helper is missing.';
    END IF;

    v_definition := pg_catalog.pg_get_functiondef(v_oid);
    v_updated := pg_catalog.regexp_replace(
        v_definition,
        v_pattern,
        'v_is_admin := public.is_active_admin_identity(v_auth_uid);',
        'n'
    );

    IF v_updated = v_definition
       OR pg_catalog.strpos(v_updated, 'raw_app_meta_data') > 0
       OR pg_catalog.strpos(v_updated, 'public.is_active_admin_identity(v_auth_uid)') = 0 THEN
        RAISE EXCEPTION 'expire_p2p_trade admin check pattern did not match cleanly; aborting.';
    END IF;

    EXECUTE v_updated;
END;
$migration$;

ALTER FUNCTION public.expire_p2p_trade(uuid) SET search_path = '';
REVOKE ALL ON FUNCTION public.expire_p2p_trade(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_p2p_trade(uuid) TO service_role;

COMMIT;
