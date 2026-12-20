-- Remove unintended PostgreSQL 17 MAINTAIN rights from browser roles.
-- Preserve public active-ad reads, authenticated participant transfer reads,
-- service-role transfer operations, and every existing RLS policy.
BEGIN;

DO $preflight$
DECLARE
  v_ads oid := pg_catalog.to_regclass('public.ads');
  v_p2p_ads oid := pg_catalog.to_regclass('public.p2p_ads');
  v_transfers oid := pg_catalog.to_regclass('public.transfers');
BEGIN
  IF v_ads IS NULL OR v_p2p_ads IS NULL OR v_transfers IS NULL THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_PREFLIGHT_TABLE_MISSING';
  END IF;

  IF NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
        WHERE c.oid = v_ads
          AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
          AND c.relrowsecurity
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
        WHERE c.oid = v_p2p_ads
          AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
          AND c.relrowsecurity
     )
     OR NOT EXISTS (
       SELECT 1 FROM pg_catalog.pg_class c
        WHERE c.oid = v_transfers
          AND pg_catalog.pg_get_userbyid(c.relowner) = 'postgres'
          AND c.relrowsecurity
     ) THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_PREFLIGHT_OWNER_OR_RLS_MISMATCH';
  END IF;

  -- Public ad discovery must remain available through the existing RLS contract.
  IF NOT pg_catalog.has_table_privilege('anon', v_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', v_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('anon', v_p2p_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', v_p2p_ads, 'SELECT') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_PREFLIGHT_PUBLIC_AD_READ_GRANT_MISSING';
  END IF;

  -- Authenticated participant reads and service-role financial writes are preserved.
  IF NOT pg_catalog.has_table_privilege('authenticated', v_transfers, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'UPDATE') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_PREFLIGHT_TRANSFER_GRANTS_MISMATCH';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'ads'
       AND policyname = 'ads_public_active_read'
       AND cmd = 'SELECT'
  )
     OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'p2p_ads'
       AND policyname = 'p2p_ads_public_active_read'
       AND cmd = 'SELECT'
  )
     OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'transfers'
       AND policyname = 'Users can view their sent and received transfers'
       AND cmd = 'SELECT'
  ) THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_PREFLIGHT_RLS_POLICY_MISSING';
  END IF;
END;
$preflight$;

-- MAINTAIN is not needed by anon/authenticated and can permit expensive
-- maintenance operations against exposed application tables. Revoke both
-- direct and inherited PUBLIC grants, but leave service_role's direct grant.
REVOKE MAINTAIN
  ON TABLE public.ads, public.p2p_ads, public.transfers
  FROM PUBLIC, anon, authenticated;

-- Anonymous transfer reads are not part of the application contract.
-- Authenticated participant reads and service_role access remain untouched.
REVOKE SELECT
  ON TABLE public.transfers
  FROM PUBLIC, anon;

DO $postflight$
DECLARE
  v_ads oid := pg_catalog.to_regclass('public.ads');
  v_p2p_ads oid := pg_catalog.to_regclass('public.p2p_ads');
  v_transfers oid := pg_catalog.to_regclass('public.transfers');
BEGIN
  IF pg_catalog.has_table_privilege('anon', v_ads, 'MAINTAIN')
     OR pg_catalog.has_table_privilege('authenticated', v_ads, 'MAINTAIN')
     OR pg_catalog.has_table_privilege('anon', v_p2p_ads, 'MAINTAIN')
     OR pg_catalog.has_table_privilege('authenticated', v_p2p_ads, 'MAINTAIN')
     OR pg_catalog.has_table_privilege('anon', v_transfers, 'MAINTAIN')
     OR pg_catalog.has_table_privilege('authenticated', v_transfers, 'MAINTAIN') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_BROWSER_MAINTAIN_REMAINS';
  END IF;

  IF pg_catalog.has_table_privilege('anon', v_transfers, 'SELECT') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_ANON_TRANSFER_READ_REMAINS';
  END IF;

  IF NOT pg_catalog.has_table_privilege('anon', v_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', v_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('anon', v_p2p_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', v_p2p_ads, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('authenticated', v_transfers, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'INSERT')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'UPDATE') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_REQUIRED_READ_WRITE_GRANT_MISSING';
  END IF;

  IF NOT pg_catalog.has_table_privilege('service_role', v_ads, 'MAINTAIN')
     OR NOT pg_catalog.has_table_privilege('service_role', v_p2p_ads, 'MAINTAIN')
     OR NOT pg_catalog.has_table_privilege('service_role', v_transfers, 'MAINTAIN') THEN
    RAISE EXCEPTION 'FINANCIAL_MAINTAIN_REVOKE_POSTFLIGHT_SERVICE_MAINTAIN_CHANGED';
  END IF;
END;
$postflight$;

COMMIT;
