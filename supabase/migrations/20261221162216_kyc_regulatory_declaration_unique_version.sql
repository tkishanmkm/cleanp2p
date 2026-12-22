CREATE UNIQUE INDEX IF NOT EXISTS kyc_regulatory_declarations_user_version_uidx
  ON public.kyc_regulatory_declarations (user_id, declaration_version);
