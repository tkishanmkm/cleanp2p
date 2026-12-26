-- Keep KYC service-only policies while evaluating auth.role() once per statement.
-- This removes the Supabase auth_rls_initplan warnings without widening access.

BEGIN;

DO $guard$
DECLARE
  v_declarations_count integer;
  v_verifications_count integer;
BEGIN
  IF to_regclass('public.kyc_regulatory_declarations') IS NULL
     OR to_regclass('public.kyc_verifications') IS NULL THEN
    RAISE EXCEPTION 'Required KYC tables are missing; refusing policy rewrite.';
  END IF;

  SELECT count(*) INTO v_declarations_count
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename = 'kyc_regulatory_declarations'
     AND policyname = 'kyc_regulatory_declarations_service_only'
     AND permissive = 'PERMISSIVE'
     AND roles = ARRAY['service_role']::name[]
     AND cmd = 'ALL'
     AND qual ILIKE '%auth.role()%'
     AND with_check ILIKE '%auth.role()%';

  SELECT count(*) INTO v_verifications_count
    FROM pg_policies
   WHERE schemaname = 'public'
     AND tablename = 'kyc_verifications'
     AND policyname = 'kyc_verifications_service_read_only'
     AND permissive = 'PERMISSIVE'
     AND roles = ARRAY['service_role']::name[]
     AND cmd = 'SELECT'
     AND qual ILIKE '%auth.role()%';

  IF v_declarations_count <> 1 OR v_verifications_count <> 1 THEN
    RAISE EXCEPTION 'KYC service-only policy shape changed; refusing automatic policy rewrite.';
  END IF;

  IF has_table_privilege('anon', 'public.kyc_regulatory_declarations', 'SELECT')
     OR has_table_privilege('authenticated', 'public.kyc_regulatory_declarations', 'SELECT')
     OR has_table_privilege('anon', 'public.kyc_verifications', 'SELECT')
     OR has_table_privilege('authenticated', 'public.kyc_verifications', 'SELECT') THEN
    RAISE EXCEPTION 'Browser KYC table grants are present; refusing a service-only policy rewrite.';
  END IF;
END;
$guard$;

ALTER POLICY kyc_regulatory_declarations_service_only
  ON public.kyc_regulatory_declarations
  USING ((SELECT auth.role()) = 'service_role')
  WITH CHECK ((SELECT auth.role()) = 'service_role');

ALTER POLICY kyc_verifications_service_read_only
  ON public.kyc_verifications
  USING ((SELECT auth.role()) = 'service_role');

DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'kyc_regulatory_declarations'
       AND policyname = 'kyc_regulatory_declarations_service_only'
       AND roles = ARRAY['service_role']::name[]
       AND cmd = 'ALL'
       AND qual ILIKE '%SELECT auth.role()%'
       AND with_check ILIKE '%SELECT auth.role()%'
  ) THEN
    RAISE EXCEPTION 'KYC regulatory declarations initplan rewrite verification failed.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename = 'kyc_verifications'
       AND policyname = 'kyc_verifications_service_read_only'
       AND roles = ARRAY['service_role']::name[]
       AND cmd = 'SELECT'
       AND qual ILIKE '%SELECT auth.role()%'
  ) THEN
    RAISE EXCEPTION 'KYC verifications initplan rewrite verification failed.';
  END IF;

  IF has_table_privilege('anon', 'public.kyc_regulatory_declarations', 'SELECT')
     OR has_table_privilege('authenticated', 'public.kyc_regulatory_declarations', 'SELECT')
     OR has_table_privilege('anon', 'public.kyc_verifications', 'SELECT')
     OR has_table_privilege('authenticated', 'public.kyc_verifications', 'SELECT') THEN
    RAISE EXCEPTION 'KYC browser read privileges were unexpectedly changed.';
  END IF;
END;
$verify$;

COMMIT;
