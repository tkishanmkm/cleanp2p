-- Restrict arbitrary-target admin-login inspection to the verified service-role JWT.
-- Preserve the existing self-identity checks for authenticated users and remove
-- current_setting('role') as an alternate service-role authentication signal.
BEGIN;

DO $migration$
DECLARE
  v_signature regprocedure := pg_catalog.to_regprocedure('public.verify_admin_login(uuid,uuid)');
  v_definition text;
  v_legacy_pattern text := $pattern$IF[[:space:]]+auth[.]role[(][)] = 'service_role'[[:space:]]+OR[[:space:]]+current_setting[(]'role',[[:space:]]*true[)] = 'service_role'[[:space:]]+THEN$pattern$;
  v_hardened_guard text := $hardened$IF auth.role() = 'service_role' THEN$hardened$;
  v_legacy_count integer;
  v_hardened_count integer;
BEGIN
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'Required admin-login RPC public.verify_admin_login(uuid,uuid) is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_signature
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Admin-login RPC owner, SECURITY DEFINER, empty search_path or ACL preflight failed.';
  END IF;

  v_definition := pg_catalog.pg_get_functiondef(v_signature);
  v_legacy_count := pg_catalog.regexp_count(v_definition, v_legacy_pattern);
  v_hardened_count :=
    (pg_catalog.length(v_definition)
     - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
    / pg_catalog.length(v_hardened_guard);

  IF v_legacy_count = 1 AND v_hardened_count = 0 THEN
    v_definition := pg_catalog.regexp_replace(
      v_definition,
      v_legacy_pattern,
      v_hardened_guard,
      'g'
    );
    EXECUTE v_definition;
  ELSIF v_legacy_count = 0 AND v_hardened_count = 1 THEN
    -- Already hardened; keep this migration safely repeatable.
    NULL;
  ELSE
    RAISE EXCEPTION
      'Unexpected admin-login service-role guard (legacy %, hardened %); refusing rewrite.',
      v_legacy_count, v_hardened_count;
  END IF;

  v_definition := pg_catalog.pg_get_functiondef(v_signature);
  v_hardened_count :=
    (pg_catalog.length(v_definition)
     - pg_catalog.length(pg_catalog.replace(v_definition, v_hardened_guard, '')))
    / pg_catalog.length(v_hardened_guard);

  IF v_hardened_count <> 1
     OR pg_catalog.strpos(v_definition, 'current_setting(''role'', true)') > 0
     OR pg_catalog.regexp_count(v_definition, 'p_user_uuid[[:space:]]+<>[[:space:]]+v_auth_uid') <> 1
     OR pg_catalog.regexp_count(v_definition, '(^|[^[:alnum:]_])user_uuid[[:space:]]+<>[[:space:]]+v_auth_uid') <> 1
     OR pg_catalog.strpos(v_definition, 'public.is_active_admin_identity(v_uid)') = 0 THEN
    RAISE EXCEPTION
      'Admin-login service-role guard or self-scope verification failed after patch.';
  END IF;
END;
$migration$;

COMMIT;
