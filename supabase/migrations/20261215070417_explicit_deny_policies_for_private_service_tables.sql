-- Explicitly document the fail-closed RLS boundary for service-only tables.
-- These tables are already inaccessible to anon/authenticated and PUBLIC.
-- service_role and postgres bypass RLS; service-role grants remain unchanged.
BEGIN;

DO $preflight$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'ad_inventory_allocations',
    'ad_inventory_events',
    'ad_inventory_reservations',
    'ad_offline_open_attempts',
    'admin_audit_logs',
    'confirmed_sweep_finality_incidents',
    'confirmed_sweep_finality_monitor',
    'deposit_chain_integrity_events',
    'financial_idempotency_keys',
    'gas_funding_operations',
    'hot_wallet_nonces',
    'kyc_webhook_events',
    'p2p_orders',
    'support_admin_activity',
    'support_admin_dispute_recommendations',
    'support_admin_emergency_sessions',
    'support_admin_grants',
    'support_admin_kyc_retry_grants',
    'sweep_operation_audit_events',
    'sweep_operations',
    'trade_system_events',
    'user_feedbacks',
    'utxo_sweep_conflict_proofs',
    'utxo_sweep_finality_proofs'
  ];
  v_oid oid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname='service_role' AND rolbypassrls AND NOT rolsuper
  ) THEN
    RAISE EXCEPTION 'service_role must remain a non-superuser BYPASSRLS role.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname='postgres' AND rolbypassrls
  ) THEN
    RAISE EXCEPTION 'postgres must retain BYPASSRLS for trusted SECURITY DEFINER routines.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname IN ('anon','authenticated') AND (rolbypassrls OR rolsuper)
  ) THEN
    RAISE EXCEPTION 'Public API roles must not bypass row level security.';
  END IF;

  FOREACH v_table IN ARRAY v_tables LOOP
    v_oid := pg_catalog.to_regclass(pg_catalog.format('public.%I',v_table));
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Required private service table public.% does not exist.',v_table;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      WHERE c.oid=v_oid
        AND c.relkind='r'
        AND c.relrowsecurity
        AND NOT c.relforcerowsecurity
        AND pg_catalog.pg_get_userbyid(c.relowner)='postgres'
    ) THEN
      RAISE EXCEPTION 'Private table public.% must be postgres-owned with RLS enabled and FORCE RLS disabled.',v_table;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid=v_oid
    ) THEN
      RAISE EXCEPTION 'Table public.% already has a policy; manual policy reconciliation is required.',v_table;
    END IF;

    IF pg_catalog.has_table_privilege('anon',v_oid,'SELECT')
       OR pg_catalog.has_table_privilege('anon',v_oid,'INSERT')
       OR pg_catalog.has_table_privilege('anon',v_oid,'UPDATE')
       OR pg_catalog.has_table_privilege('anon',v_oid,'DELETE')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'SELECT')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'INSERT')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'UPDATE')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'DELETE')
       OR EXISTS (
         SELECT 1
         FROM pg_catalog.aclexplode(coalesce(
           (SELECT c.relacl FROM pg_catalog.pg_class c WHERE c.oid=v_oid),
           pg_catalog.acldefault('r',(SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid=v_oid))
         )) a
         WHERE a.grantee=0
           AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
       ) THEN
      RAISE EXCEPTION 'Public API/PUBLIC privileges exist on private table public.%; refusing to mask them with RLS.',v_table;
    END IF;
  END LOOP;
END
$preflight$;

DO $policies$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'ad_inventory_allocations',
    'ad_inventory_events',
    'ad_inventory_reservations',
    'ad_offline_open_attempts',
    'admin_audit_logs',
    'confirmed_sweep_finality_incidents',
    'confirmed_sweep_finality_monitor',
    'deposit_chain_integrity_events',
    'financial_idempotency_keys',
    'gas_funding_operations',
    'hot_wallet_nonces',
    'kyc_webhook_events',
    'p2p_orders',
    'support_admin_activity',
    'support_admin_dispute_recommendations',
    'support_admin_emergency_sessions',
    'support_admin_grants',
    'support_admin_kyc_retry_grants',
    'sweep_operation_audit_events',
    'sweep_operations',
    'trade_system_events',
    'user_feedbacks',
    'utxo_sweep_conflict_proofs',
    'utxo_sweep_finality_proofs'
  ];
  v_policy text;
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    v_policy := 'deny_all_' || v_table;
    EXECUTE pg_catalog.format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL TO PUBLIC USING (false) WITH CHECK (false)',
      v_policy,
      v_table
    );
  END LOOP;
END
$policies$;

DO $postflight$
DECLARE
  v_table text;
  v_tables text[] := ARRAY[
    'ad_inventory_allocations',
    'ad_inventory_events',
    'ad_inventory_reservations',
    'ad_offline_open_attempts',
    'admin_audit_logs',
    'confirmed_sweep_finality_incidents',
    'confirmed_sweep_finality_monitor',
    'deposit_chain_integrity_events',
    'financial_idempotency_keys',
    'gas_funding_operations',
    'hot_wallet_nonces',
    'kyc_webhook_events',
    'p2p_orders',
    'support_admin_activity',
    'support_admin_dispute_recommendations',
    'support_admin_emergency_sessions',
    'support_admin_grants',
    'support_admin_kyc_retry_grants',
    'sweep_operation_audit_events',
    'sweep_operations',
    'trade_system_events',
    'user_feedbacks',
    'utxo_sweep_conflict_proofs',
    'utxo_sweep_finality_proofs'
  ];
  v_oid oid;
  v_policy text;
  v_count integer;
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    v_oid := pg_catalog.to_regclass(pg_catalog.format('public.%I',v_table));
    v_policy := 'deny_all_' || v_table;

    SELECT count(*) INTO v_count
    FROM pg_catalog.pg_policies p
    WHERE p.schemaname='public'
      AND p.tablename=v_table
      AND p.policyname=v_policy
      AND p.permissive='RESTRICTIVE'
      AND p.cmd='ALL'
      AND p.roles @> ARRAY['public']::name[]
      AND p.qual='false'
      AND p.with_check='false';

    IF v_count <> 1 THEN
      RAISE EXCEPTION 'Restrictive deny-all policy postflight failed for public.%.',v_table;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c
      WHERE c.oid=v_oid AND c.relrowsecurity
        AND pg_catalog.pg_get_userbyid(c.relowner)='postgres'
    ) THEN
      RAISE EXCEPTION 'RLS/owner postflight failed for public.%.',v_table;
    END IF;

    IF pg_catalog.has_table_privilege('anon',v_oid,'SELECT')
       OR pg_catalog.has_table_privilege('anon',v_oid,'INSERT')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'SELECT')
       OR pg_catalog.has_table_privilege('authenticated',v_oid,'INSERT')
       OR EXISTS (
         SELECT 1 FROM pg_catalog.aclexplode(coalesce(
           (SELECT c.relacl FROM pg_catalog.pg_class c WHERE c.oid=v_oid),
           pg_catalog.acldefault('r',(SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid=v_oid))
         )) a
         WHERE a.grantee=0
           AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE')
       ) THEN
      RAISE EXCEPTION 'Application/PUBLIC table access appeared during policy installation on public.%.',v_table;
    END IF;
  END LOOP;
END
$postflight$;

COMMIT;
