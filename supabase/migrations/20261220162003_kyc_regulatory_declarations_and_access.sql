-- Immutable, service-only KYC regulatory declarations.
-- Reconstructed from the already-applied hosted migration version 20261220162003.
CREATE TABLE IF NOT EXISTS public.kyc_regulatory_declarations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    declaration_version text NOT NULL CHECK (btrim(declaration_version) <> ''),
    non_us_resident boolean NOT NULL CHECK (non_us_resident IS TRUE),
    not_politically_exposed_person boolean NOT NULL
        CHECK (not_politically_exposed_person IS TRUE),
    declared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE public.kyc_regulatory_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_regulatory_declarations FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.kyc_regulatory_declarations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.kyc_regulatory_declarations TO service_role;
GRANT ALL ON TABLE public.kyc_regulatory_declarations TO postgres;

CREATE INDEX IF NOT EXISTS kyc_regulatory_declarations_user_declared_idx
  ON public.kyc_regulatory_declarations (user_id, declared_at DESC);

COMMENT ON TABLE public.kyc_regulatory_declarations IS
  'Append-only regulatory declarations. Server-only reads and inserts; no personal document or identity payloads are stored here.';

CREATE POLICY kyc_regulatory_declarations_service_only
  ON public.kyc_regulatory_declarations
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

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

REVOKE ALL ON FUNCTION public.reject_kyc_regulatory_declaration_mutation()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin, postgres;

DROP TRIGGER IF EXISTS kyc_regulatory_declarations_immutable
  ON public.kyc_regulatory_declarations;
CREATE TRIGGER kyc_regulatory_declarations_immutable
  BEFORE DELETE OR UPDATE ON public.kyc_regulatory_declarations
  FOR EACH ROW EXECUTE FUNCTION public.reject_kyc_regulatory_declaration_mutation();

DROP TRIGGER IF EXISTS kyc_regulatory_declarations_no_truncate
  ON public.kyc_regulatory_declarations;
CREATE TRIGGER kyc_regulatory_declarations_no_truncate
  BEFORE TRUNCATE ON public.kyc_regulatory_declarations
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_kyc_regulatory_declaration_mutation();
