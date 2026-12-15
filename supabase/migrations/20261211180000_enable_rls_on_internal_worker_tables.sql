-- Defense-in-depth: enable RLS and explicit deny-all policies on internal
-- worker and cron state tables while preserving postgres-owned SECURITY DEFINER
-- access for scheduled cron and confirmation-worker routines.
BEGIN;

-- Fail before changing anything if this is not the schema/privilege layout
-- validated for WAYONES production. The functions below are the only expected
-- service-role entry points to the protected internal state.
DO $preflight$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'wallet_cron_auth',
    'wallet_cron_state',
    'wallet_cron_runs',
    'deposit_confirmation_worker_auth',
    'deposit_confirmation_worker_requests'
  ];
  v_signature text;
  v_signatures text[] := ARRAY[
    'public.claim_wallet_cron_lease(text,integer)',
    'public.record_wallet_cron_run(text,text,jsonb,timestamp with time zone,text)',
    'public.release_wallet_cron_lease(text)',
    'public.validate_wallet_cron_token(text)',
    'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)'
  ];
  v_proc_oid oid;
  v_owner name;
  v_force_rls boolean;
  v_security_definer boolean;
  v_config text[];
BEGIN
  IF to_regnamespace('internal') IS NULL THEN
    RAISE EXCEPTION 'Required schema internal does not exist.';
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    IF to_regclass(format('internal.%I', v_table)) IS NULL THEN
      RAISE EXCEPTION 'Required internal table internal.% does not exist.', v_table;
    END IF;

    SELECT pg_get_userbyid(c.relowner), c.relforcerowsecurity
      INTO v_owner, v_force_rls
    FROM pg_class c
    WHERE c.oid = to_regclass(format('internal.%I', v_table));

    IF v_owner IS DISTINCT FROM 'postgres' THEN
      RAISE EXCEPTION 'Unexpected owner for internal.%: %.', v_table, v_owner;
    END IF;

    IF v_force_rls IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Unexpected FORCE ROW LEVEL SECURITY on internal.%.', v_table;
    END IF;
  END LOOP;

  FOREACH v_signature IN ARRAY v_signatures LOOP
    v_proc_oid := to_regprocedure(v_signature);
    IF v_proc_oid IS NULL THEN
      RAISE EXCEPTION 'Required worker SECURITY DEFINER routine is missing: %.', v_signature;
    END IF;

    SELECT pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
      INTO v_owner, v_security_definer, v_config
    FROM pg_proc p
    WHERE p.oid = v_proc_oid;

    IF v_owner IS DISTINCT FROM 'postgres'
       OR v_security_definer IS DISTINCT FROM true
       OR NOT coalesce(v_config @> ARRAY['search_path=""'], false) THEN
      RAISE EXCEPTION 'Worker routine % must remain postgres-owned SECURITY DEFINER with an empty search_path.', v_signature;
    END IF;

    IF NOT has_function_privilege('service_role', v_proc_oid, 'EXECUTE')
       OR has_function_privilege('anon', v_proc_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
       OR EXISTS (
         SELECT 1
         FROM pg_proc p
         CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         WHERE p.oid = v_proc_oid
           AND a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Unexpected EXECUTE ACL on worker routine %.', v_signature;
    END IF;
  END LOOP;
END
$preflight$;

REVOKE ALL ON SCHEMA internal FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE internal.wallet_cron_auth ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.wallet_cron_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.wallet_cron_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.deposit_confirmation_worker_auth ENABLE ROW LEVEL SECURITY;
ALTER TABLE internal.deposit_confirmation_worker_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  internal.wallet_cron_auth,
  internal.wallet_cron_state,
  internal.wallet_cron_runs,
  internal.deposit_confirmation_worker_auth,
  internal.deposit_confirmation_worker_requests
FROM PUBLIC, anon, authenticated, service_role;

DROP POLICY IF EXISTS internal_wallet_cron_auth_deny_all ON internal.wallet_cron_auth;
CREATE POLICY internal_wallet_cron_auth_deny_all
  ON internal.wallet_cron_auth
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_wallet_cron_state_deny_all ON internal.wallet_cron_state;
CREATE POLICY internal_wallet_cron_state_deny_all
  ON internal.wallet_cron_state
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_wallet_cron_runs_deny_all ON internal.wallet_cron_runs;
CREATE POLICY internal_wallet_cron_runs_deny_all
  ON internal.wallet_cron_runs
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_deposit_confirmation_worker_auth_deny_all ON internal.deposit_confirmation_worker_auth;
CREATE POLICY internal_deposit_confirmation_worker_auth_deny_all
  ON internal.deposit_confirmation_worker_auth
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS internal_deposit_confirmation_worker_requests_deny_all ON internal.deposit_confirmation_worker_requests;
CREATE POLICY internal_deposit_confirmation_worker_requests_deny_all
  ON internal.deposit_confirmation_worker_requests
  AS RESTRICTIVE
  FOR ALL
  TO PUBLIC
  USING (false)
  WITH CHECK (false);

-- Verify that all five tables are protected and the SECURITY DEFINER service
-- entry points remain callable after the schema/table privileges are revoked.
DO $postflight$
DECLARE
  v_table text;
  v_policy text;
  v_tables text[] := ARRAY[
    'wallet_cron_auth',
    'wallet_cron_state',
    'wallet_cron_runs',
    'deposit_confirmation_worker_auth',
    'deposit_confirmation_worker_requests'
  ];
  v_policies text[] := ARRAY[
    'internal_wallet_cron_auth_deny_all',
    'internal_wallet_cron_state_deny_all',
    'internal_wallet_cron_runs_deny_all',
    'internal_deposit_confirmation_worker_auth_deny_all',
    'internal_deposit_confirmation_worker_requests_deny_all'
  ];
  v_signatures text[] := ARRAY[
    'public.claim_wallet_cron_lease(text,integer)',
    'public.record_wallet_cron_run(text,text,jsonb,timestamp with time zone,text)',
    'public.release_wallet_cron_lease(text)',
    'public.validate_wallet_cron_token(text)',
    'public.verify_deposit_confirmation_worker_signature(text,uuid,text,text)'
  ];
  v_signature text;
  v_proc_oid oid;
  v_index integer := 0;
  v_policy_count integer;
  v_relation text;
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    v_index := v_index + 1;
    v_policy := v_policies[v_index];
    v_relation := format('internal.%I', v_table);

    IF NOT EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE c.oid = to_regclass(v_relation)
        AND c.relrowsecurity
        AND NOT c.relforcerowsecurity
        AND pg_get_userbyid(c.relowner) = 'postgres'
    ) THEN
      RAISE EXCEPTION 'RLS postflight failed for %.', v_relation;
    END IF;

    SELECT count(*) INTO v_policy_count
    FROM pg_policies p
    WHERE p.schemaname = 'internal'
      AND p.tablename = v_table
      AND p.policyname = v_policy
      AND p.permissive = 'RESTRICTIVE'
      AND p.cmd = 'ALL'
      AND p.roles @> ARRAY['public']::name[]
      AND p.qual = 'false'
      AND p.with_check = 'false';

    IF v_policy_count <> 1 THEN
      RAISE EXCEPTION 'Deny-all policy postflight failed for %.', v_relation;
    END IF;

    IF has_table_privilege('service_role', v_relation, 'SELECT')
       OR has_table_privilege('service_role', v_relation, 'INSERT')
       OR has_table_privilege('service_role', v_relation, 'UPDATE')
       OR has_table_privilege('service_role', v_relation, 'DELETE')
       OR has_table_privilege('anon', v_relation, 'SELECT')
       OR has_table_privilege('anon', v_relation, 'INSERT')
       OR has_table_privilege('anon', v_relation, 'UPDATE')
       OR has_table_privilege('anon', v_relation, 'DELETE')
       OR has_table_privilege('authenticated', v_relation, 'SELECT')
       OR has_table_privilege('authenticated', v_relation, 'INSERT')
       OR has_table_privilege('authenticated', v_relation, 'UPDATE')
       OR has_table_privilege('authenticated', v_relation, 'DELETE')
       OR EXISTS (
         SELECT 1
         FROM pg_class c
         CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         WHERE c.oid = to_regclass(v_relation)
           AND a.grantee = 0
           AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
       ) THEN
      RAISE EXCEPTION 'Direct table privileges remain on %.', v_relation;
    END IF;
  END LOOP;

  IF has_schema_privilege('service_role', 'internal', 'USAGE')
     OR has_schema_privilege('anon', 'internal', 'USAGE')
     OR has_schema_privilege('authenticated', 'internal', 'USAGE')
     OR EXISTS (
       SELECT 1
       FROM pg_namespace n
       CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
       WHERE n.nspname = 'internal'
         AND a.grantee = 0
         AND a.privilege_type = 'USAGE'
     ) THEN
    RAISE EXCEPTION 'Unexpected USAGE privilege remains on schema internal.';
  END IF;

  FOREACH v_signature IN ARRAY v_signatures LOOP
    v_proc_oid := to_regprocedure(v_signature);
    IF v_proc_oid IS NULL
       OR NOT has_function_privilege('service_role', v_proc_oid, 'EXECUTE')
       OR has_function_privilege('anon', v_proc_oid, 'EXECUTE')
       OR has_function_privilege('authenticated', v_proc_oid, 'EXECUTE')
       OR EXISTS (
         SELECT 1
         FROM pg_proc p
         CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
         WHERE p.oid = v_proc_oid
           AND a.grantee = 0
           AND a.privilege_type = 'EXECUTE'
       ) THEN
      RAISE EXCEPTION 'Worker routine ACL postflight failed for %.', v_signature;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
