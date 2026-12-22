-- Use the canonical active-admin identity helper and block held/inactive trade participants.
-- This is a narrowly scoped SECURITY DEFINER body patch; grants and all other source stay unchanged.
BEGIN;

DO $preflight$
DECLARE
  v_oid oid := to_regprocedure('public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)');
  v_helper_oid oid := to_regprocedure('public.is_active_admin_identity(uuid)');
  v_definition text;
  v_patched text;
  v_security_definer boolean;
  v_config text[];
  v_admin_anchor text := $admin_anchor$
    IF v_maintenance_mode THEN
        SELECT EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = v_effective_caller
              AND (role = 'admin' OR is_admin = TRUE OR is_admin_account = TRUE)
        ) INTO v_is_caller_admin;
$admin_anchor$;
  v_admin_replacement text := $admin_replacement$
    IF v_maintenance_mode THEN
        -- WAYONES_ACTIVE_ADMIN_MAINTENANCE_BYPASS_V1
        v_is_caller_admin := public.is_active_admin_identity(v_effective_caller);
$admin_replacement$;
  v_caller_anchor text := $caller_anchor$
    IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_effective_caller
          AND (COALESCE(p.is_banned, FALSE)
            OR COALESCE(p.is_restricted, FALSE)
            OR COALESCE(p.is_suspended, FALSE)
            OR COALESCE(p.is_minor_restricted, FALSE)
            OR p.account_status IS NULL
            OR LOWER(BTRIM(p.account_status)) <> 'active')
    ) THEN
$caller_anchor$;
  v_caller_replacement text := $caller_replacement$
    -- WAYONES_TRADE_ACCOUNT_HOLD_GUARD_CALLER_V1
    IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_effective_caller
          AND (COALESCE(p.is_banned, FALSE)
            OR COALESCE(p.is_restricted, FALSE)
            OR COALESCE(p.is_suspended, FALSE)
            OR COALESCE(p.is_minor_restricted, FALSE)
            OR COALESCE(p.is_on_hold, FALSE)
            OR LOWER(COALESCE(p.status::text, '')) <> 'active'
            OR p.account_status IS NULL
            OR LOWER(BTRIM(p.account_status)) <> 'active')
    ) THEN
$caller_replacement$;
  v_counterparty_anchor text := $counterparty_anchor$
    IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_ad_user_id
          AND (COALESCE(p.is_banned, FALSE)
            OR COALESCE(p.is_restricted, FALSE)
            OR COALESCE(p.is_suspended, FALSE)
            OR COALESCE(p.is_minor_restricted, FALSE)
            OR p.account_status IS NULL
            OR LOWER(BTRIM(p.account_status)) <> 'active')
    ) THEN
$counterparty_anchor$;
  v_counterparty_replacement text := $counterparty_replacement$
    -- WAYONES_TRADE_ACCOUNT_HOLD_GUARD_COUNTERPARTY_V1
    IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = v_ad_user_id
          AND (COALESCE(p.is_banned, FALSE)
            OR COALESCE(p.is_restricted, FALSE)
            OR COALESCE(p.is_suspended, FALSE)
            OR COALESCE(p.is_minor_restricted, FALSE)
            OR COALESCE(p.is_on_hold, FALSE)
            OR LOWER(COALESCE(p.status::text, '')) <> 'active'
            OR p.account_status IS NULL
            OR LOWER(BTRIM(p.account_status)) <> 'active')
    ) THEN
$counterparty_replacement$;
  v_helper_hash text;
  v_definition_hash text;
  v_acl text;
  v_owner name;
BEGIN
  v_admin_anchor := replace(v_admin_anchor, E'\r\n', E'\n');
  v_caller_anchor := replace(v_caller_anchor, E'\r\n', E'\n');
  v_counterparty_anchor := replace(v_counterparty_anchor, E'\r\n', E'\n');
  v_admin_replacement := replace(v_admin_replacement, E'\r\n', E'\n');
  v_caller_replacement := replace(v_caller_replacement, E'\r\n', E'\n');
  v_counterparty_replacement := replace(v_counterparty_replacement, E'\r\n', E'\n');
  IF v_oid IS NULL OR v_helper_oid IS NULL THEN
    RAISE EXCEPTION 'Required trade RPC or active-admin helper is missing.';
  END IF;

  SELECT pg_get_userbyid(p.proowner),p.prosecdef,p.proconfig,p.proacl::text,
         md5(p.prosrc),pg_get_functiondef(p.oid)
    INTO v_owner,v_security_definer,v_config,v_acl,v_definition_hash,v_definition
  FROM pg_proc p
  WHERE p.oid=v_oid;
  v_definition := replace(v_definition, E'\r\n', E'\n');

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_security_definer IS DISTINCT FROM true
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
     OR v_definition_hash IS DISTINCT FROM '4932a86e9dc0c93d82c379f5a908ea60'
     OR NOT has_function_privilege('authenticated',v_oid,'EXECUTE')
     OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
     OR has_function_privilege('anon',v_oid,'EXECUTE')
     OR EXISTS (
       SELECT 1 FROM aclexplode(coalesce((SELECT p.proacl FROM pg_proc p WHERE p.oid=v_oid),
                                         acldefault('f',(SELECT p.proowner FROM pg_proc p WHERE p.oid=v_oid)))) a
       WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Trade RPC owner/security/search_path/source/ACL drifted from audited production state.';
  END IF;

  SELECT md5(p.prosrc)
    INTO v_helper_hash
  FROM pg_proc p
  WHERE p.oid=v_helper_oid;

  IF pg_get_userbyid((SELECT p.proowner FROM pg_proc p WHERE p.oid=v_helper_oid)) IS DISTINCT FROM 'postgres'
     OR (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_helper_oid) IS DISTINCT FROM true
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid=v_helper_oid) IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR v_helper_hash IS DISTINCT FROM '40dab5cb3fd4dc34a42cafee593580b5'
     OR (SELECT p.proacl::text FROM pg_proc p WHERE p.oid=v_helper_oid) IS DISTINCT FROM '{postgres=X/postgres}'
     OR has_function_privilege('anon',v_helper_oid,'EXECUTE')
     OR has_function_privilege('authenticated',v_helper_oid,'EXECUTE')
     OR has_function_privilege('service_role',v_helper_oid,'EXECUTE')
     OR EXISTS (
       SELECT 1 FROM aclexplode(coalesce((SELECT p.proacl FROM pg_proc p WHERE p.oid=v_helper_oid),
                                         acldefault('f',(SELECT p.proowner FROM pg_proc p WHERE p.oid=v_helper_oid)))) a
       WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Canonical active-admin helper source/security/ACL differs from reviewed production state.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='profiles'
      AND column_name='is_on_hold' AND udt_name='bool'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='profiles'
      AND column_name='status'
  ) THEN
    RAISE EXCEPTION 'Required profile hold/status columns are missing or incompatible.';
  END IF;

  IF length(v_definition)-length(replace(v_definition,v_admin_anchor,'')) <> length(v_admin_anchor)
     OR length(v_definition)-length(replace(v_definition,v_caller_anchor,'')) <> length(v_caller_anchor)
     OR length(v_definition)-length(replace(v_definition,v_counterparty_anchor,'')) <> length(v_counterparty_anchor)
     OR strpos(v_definition,'WAYONES_ACTIVE_ADMIN_MAINTENANCE_BYPASS_V1') > 0
     OR strpos(v_definition,'WAYONES_TRADE_ACCOUNT_HOLD_GUARD_CALLER_V1') > 0
     OR strpos(v_definition,'WAYONES_TRADE_ACCOUNT_HOLD_GUARD_COUNTERPARTY_V1') > 0 THEN
    RAISE EXCEPTION 'Trade authorization source anchors differ or hardening markers already exist.';
  END IF;

  v_patched := replace(v_definition,v_admin_anchor,v_admin_replacement);
  v_patched := replace(v_patched,v_caller_anchor,v_caller_replacement);
  v_patched := replace(v_patched,v_counterparty_anchor,v_counterparty_replacement);

  IF strpos(v_patched,'v_is_caller_admin := public.is_active_admin_identity(v_effective_caller);') = 0
     OR strpos(v_patched,'OR COALESCE(p.is_on_hold, FALSE)') = 0
     OR strpos(v_patched,'p.status::text') = 0 THEN
    RAISE EXCEPTION 'Trade authorization patch did not produce all expected guards.';
  END IF;

  EXECUTE v_patched;
END
$preflight$;

DO $postflight$
DECLARE
  v_oid oid := to_regprocedure('public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)');
  v_definition text;
  v_source text;
BEGIN
  SELECT pg_get_functiondef(p.oid),p.prosrc
    INTO v_definition,v_source
  FROM pg_proc p
  WHERE p.oid=v_oid;

  IF v_oid IS NULL
     OR pg_get_userbyid((SELECT p.proowner FROM pg_proc p WHERE p.oid=v_oid)) IS DISTINCT FROM 'postgres'
     OR (SELECT p.prosecdef FROM pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM true
     OR (SELECT p.proconfig FROM pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM ARRAY['search_path=""']::text[]
     OR (SELECT p.proacl::text FROM pg_proc p WHERE p.oid=v_oid) IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
     OR strpos(v_source,'WAYONES_ACTIVE_ADMIN_MAINTENANCE_BYPASS_V1') = 0
     OR strpos(v_source,'WAYONES_TRADE_ACCOUNT_HOLD_GUARD_CALLER_V1') = 0
     OR strpos(v_source,'WAYONES_TRADE_ACCOUNT_HOLD_GUARD_COUNTERPARTY_V1') = 0
     OR strpos(v_source,'v_is_caller_admin := public.is_active_admin_identity(v_effective_caller);') = 0
     OR strpos(v_source,'OR COALESCE(p.is_on_hold, FALSE)') = 0
     OR strpos(v_source,'p.status::text') = 0
     OR strpos(v_source,'role = ''admin'' OR is_admin = TRUE OR is_admin_account = TRUE') > 0
     OR has_function_privilege('anon',v_oid,'EXECUTE')
     OR NOT has_function_privilege('authenticated',v_oid,'EXECUTE')
     OR NOT has_function_privilege('service_role',v_oid,'EXECUTE')
     OR EXISTS (
       SELECT 1 FROM aclexplode(coalesce((SELECT p.proacl FROM pg_proc p WHERE p.oid=v_oid),
                                         acldefault('f',(SELECT p.proowner FROM pg_proc p WHERE p.oid=v_oid)))) a
       WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
     ) THEN
    RAISE EXCEPTION 'Trade authorization hardening postflight failed.';
  END IF;
END
$postflight$;

COMMIT;
