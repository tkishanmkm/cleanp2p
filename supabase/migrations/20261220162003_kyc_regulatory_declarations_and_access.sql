-- Durable, minimal KYC regulatory self-attestations and least-privilege KYC reads.
BEGIN;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('public.kyc_verifications') IS NULL
     OR pg_catalog.to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION 'KYC_DECLARATION_PREFLIGHT_FAILED: required KYC/Auth tables are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.oid='public.kyc_verifications'::regclass
      AND pg_catalog.pg_get_userbyid(c.relowner)='postgres'
      AND c.relrowsecurity IS TRUE
  ) THEN
    RAISE EXCEPTION 'KYC_DECLARATION_PREFLIGHT_FAILED: kyc_verifications ownership/RLS state drifted';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policy p
    WHERE p.polrelid='public.kyc_verifications'::regclass
      AND p.polname='Service role full access to kyc_verifications'
      AND p.polcmd='*'
      AND p.polroles @> ARRAY[(SELECT oid FROM pg_catalog.pg_roles WHERE rolname='service_role')]::oid[]
  ) THEN
    RAISE EXCEPTION 'KYC_DECLARATION_PREFLIGHT_FAILED: expected service-role KYC policy missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='auth' AND table_name='users'
      AND column_name='id' AND data_type='uuid'
  ) THEN
    RAISE EXCEPTION 'KYC_DECLARATION_PREFLIGHT_FAILED: Auth UUID identity column missing';
  END IF;
END;
$preflight$;

CREATE TABLE public.kyc_regulatory_declarations (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  declaration_version text NOT NULL,
  non_us_resident boolean NOT NULL CHECK (non_us_resident IS TRUE),
  not_politically_exposed_person boolean NOT NULL CHECK (not_politically_exposed_person IS TRUE),
  declared_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT kyc_regulatory_declaration_version_nonempty
    CHECK (pg_catalog.btrim(declaration_version) <> '')
);

CREATE INDEX kyc_regulatory_declarations_user_declared_idx
  ON public.kyc_regulatory_declarations (user_id, declared_at DESC);

ALTER TABLE public.kyc_regulatory_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_regulatory_declarations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kyc_regulatory_declarations
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.kyc_regulatory_declarations TO service_role;

CREATE POLICY kyc_regulatory_declarations_service_only
  ON public.kyc_regulatory_declarations
  FOR ALL TO service_role
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

CREATE OR REPLACE FUNCTION public.reject_kyc_regulatory_declaration_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'KYC regulatory declarations are immutable.'
    USING ERRCODE = '42501';
END;
$function$;
ALTER FUNCTION public.reject_kyc_regulatory_declaration_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reject_kyc_regulatory_declaration_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER kyc_regulatory_declarations_immutable
  BEFORE UPDATE OR DELETE ON public.kyc_regulatory_declarations
  FOR EACH ROW EXECUTE FUNCTION public.reject_kyc_regulatory_declaration_mutation();

CREATE TRIGGER kyc_regulatory_declarations_no_truncate
  BEFORE TRUNCATE ON public.kyc_regulatory_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_kyc_regulatory_declaration_mutation();

-- KYC audit/vendor payloads are not exposed to browser clients. The app reads
-- verification status from the user profile and the webhook uses service_role.
DROP POLICY IF EXISTS "Users can view own kyc verifications"
  ON public.kyc_verifications;
REVOKE ALL ON TABLE public.kyc_verifications
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.kyc_verifications TO service_role;

DROP POLICY IF EXISTS "Service role full access to kyc_verifications"
  ON public.kyc_verifications;
CREATE POLICY kyc_verifications_service_read_only
  ON public.kyc_verifications
  FOR SELECT TO service_role
  USING (auth.role() = 'service_role');

DO $postflight$
DECLARE
  v_table oid := 'public.kyc_regulatory_declarations'::regclass;
  v_immutable_trigger_count integer;
BEGIN
  IF NOT (SELECT relrowsecurity AND relforcerowsecurity
          FROM pg_catalog.pg_class WHERE oid=v_table)
     OR pg_catalog.has_table_privilege('anon',v_table,'SELECT')
     OR pg_catalog.has_table_privilege('authenticated',v_table,'SELECT')
     OR pg_catalog.has_table_privilege('service_role',v_table,'UPDATE')
     OR pg_catalog.has_table_privilege('service_role',v_table,'DELETE')
     OR NOT pg_catalog.has_table_privilege('service_role',v_table,'SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role',v_table,'INSERT') THEN
    RAISE EXCEPTION 'KYC_DECLARATION_POSTFLIGHT_FAILED: declaration table ACL/RLS is not least privilege';
  END IF;

  IF pg_catalog.has_table_privilege('anon','public.kyc_verifications','SELECT')
     OR pg_catalog.has_table_privilege('authenticated','public.kyc_verifications','SELECT')
     OR NOT pg_catalog.has_table_privilege('service_role','public.kyc_verifications','SELECT')
     OR pg_catalog.has_table_privilege('service_role','public.kyc_verifications','INSERT')
     OR pg_catalog.has_table_privilege('service_role','public.kyc_verifications','UPDATE')
     OR pg_catalog.has_table_privilege('service_role','public.kyc_verifications','DELETE') THEN
    RAISE EXCEPTION 'KYC_DECLARATION_POSTFLIGHT_FAILED: KYC audit table browser/service grants are not least privilege';
  END IF;

  SELECT count(*)::integer INTO v_immutable_trigger_count
  FROM pg_catalog.pg_trigger
  WHERE tgrelid=v_table AND NOT tgisinternal
    AND tgname IN ('kyc_regulatory_declarations_immutable','kyc_regulatory_declarations_no_truncate');
  IF v_immutable_trigger_count <> 2 THEN
    RAISE EXCEPTION 'KYC_DECLARATION_POSTFLIGHT_FAILED: immutable declaration triggers are missing';
  END IF;
END;
$postflight$;

COMMIT;
