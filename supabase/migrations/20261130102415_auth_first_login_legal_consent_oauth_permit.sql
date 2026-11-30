-- First-login legal acceptance and safe first-time OAuth registration.
-- Email registration continues to require the existing one-time adult identity proof.
-- OAuth registration requires a provider-verified email and a short-lived hCaptcha permit.
BEGIN;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS privacy_policy_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS terms_accepted_version text,
  ADD COLUMN IF NOT EXISTS privacy_policy_accepted_version text;

CREATE TABLE IF NOT EXISTS public.user_legal_acceptances (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  terms_version text NOT NULL,
  privacy_policy_version text NOT NULL,
  auth_provider text NOT NULL CHECK (auth_provider IN ('email', 'google', 'discord', 'other')),
  accepted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT user_legal_acceptances_versions_check CHECK (terms_version <> '' AND privacy_policy_version <> ''),
  CONSTRAINT user_legal_acceptances_user_versions_key UNIQUE (user_id, terms_version, privacy_policy_version)
);
CREATE INDEX IF NOT EXISTS idx_user_legal_acceptances_user_accepted_at
  ON public.user_legal_acceptances (user_id, accepted_at DESC);
ALTER TABLE public.user_legal_acceptances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_legal_acceptances_select_own ON public.user_legal_acceptances;
CREATE POLICY user_legal_acceptances_select_own
  ON public.user_legal_acceptances FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);
REVOKE ALL PRIVILEGES ON TABLE public.user_legal_acceptances FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.user_legal_acceptances TO authenticated;
GRANT INSERT ON TABLE public.user_legal_acceptances TO service_role;

CREATE TABLE IF NOT EXISTS public.oauth_registration_permits (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  email_hash text NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_oauth_registration_permits_email_expiry
  ON public.oauth_registration_permits (email_hash, expires_at);
ALTER TABLE public.oauth_registration_permits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS deny_oauth_registration_permit_direct_access ON public.oauth_registration_permits;
CREATE POLICY deny_oauth_registration_permit_direct_access
  ON public.oauth_registration_permits FOR ALL TO PUBLIC, anon, authenticated, service_role, supabase_auth_admin
  USING (false) WITH CHECK (false);
REVOKE ALL PRIVILEGES ON TABLE public.oauth_registration_permits
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE OR REPLACE FUNCTION public.issue_oauth_registration_permit(p_email_hash text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_recent_attempts integer;
BEGIN
  IF (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted OAuth registration authorization is required.' USING ERRCODE = '42501';
  END IF;
  IF p_email_hash IS NULL OR p_email_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'A normalized OAuth email hash is required.' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('wayones-oauth-registration:' || p_email_hash, 0)
  );
  DELETE FROM public.registration_proof_attempts
   WHERE attempted_at < pg_catalog.clock_timestamp() - INTERVAL '24 hours';
  SELECT pg_catalog.count(*)::integer INTO v_recent_attempts
    FROM public.registration_proof_attempts
   WHERE email_hash = p_email_hash
     AND attempted_at > pg_catalog.clock_timestamp() - INTERVAL '10 minutes';
  IF v_recent_attempts >= 3 THEN
    RAISE EXCEPTION 'OAuth registration verification rate limit exceeded.'
      USING ERRCODE = 'P0001', DETAIL = 'OAUTH_REGISTRATION_RATE_LIMITED';
  END IF;
  INSERT INTO public.registration_proof_attempts (email_hash) VALUES (p_email_hash);
  DELETE FROM public.oauth_registration_permits
   WHERE expires_at <= pg_catalog.clock_timestamp();
  INSERT INTO public.oauth_registration_permits (email_hash, expires_at)
  VALUES (p_email_hash, pg_catalog.clock_timestamp() + INTERVAL '5 minutes');
  RETURN true;
END;
$function$;
ALTER FUNCTION public.issue_oauth_registration_permit(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_oauth_registration_permit(text)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.issue_oauth_registration_permit(text) TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.complete_first_login_profile(
  p_user_id uuid,
  p_full_name text,
  p_date_of_birth date,
  p_security_question text,
  p_security_answer_hash text,
  p_country text,
  p_terms_version text,
  p_privacy_policy_version text,
  p_auth_provider text
)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_accepted_at timestamptz := pg_catalog.clock_timestamp();
  v_provider text := CASE
    WHEN p_auth_provider IN ('email', 'google', 'discord') THEN p_auth_provider
    ELSE 'other'
  END;
BEGIN
  IF (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted first-login profile completion is required.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL
     OR p_full_name IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_full_name)) < 2
     OR pg_catalog.length(pg_catalog.btrim(p_full_name)) > 120
     OR p_date_of_birth IS NULL
     OR p_date_of_birth > (CURRENT_DATE - INTERVAL '18 years')::date
     OR p_security_question IS NULL
     OR pg_catalog.length(pg_catalog.btrim(p_security_question)) < 5
     OR pg_catalog.length(pg_catalog.btrim(p_security_question)) > 200
     OR p_security_answer_hash IS NULL
     OR pg_catalog.length(p_security_answer_hash) < 20
     OR pg_catalog.length(p_security_answer_hash) > 2048
     OR p_terms_version IS DISTINCT FROM '2026-09-09'
     OR p_privacy_policy_version IS DISTINCT FROM '2026-09-09'
     OR (p_country IS NOT NULL AND p_country !~ '^[A-Z]{2}$') THEN
    RAISE EXCEPTION 'First-login profile or legal acceptance data is invalid.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The authenticated user profile is unavailable.' USING ERRCODE = 'P0002';
  END IF;
  IF (
    COALESCE(v_profile.kyc_status::text, '') IN ('approved', 'verified', 'APPROVED', 'VERIFIED')
    OR COALESCE(v_profile.is_verified, false)
    OR COALESCE(v_profile.id_verified, false)
  ) AND (
    v_profile.full_name IS DISTINCT FROM pg_catalog.btrim(p_full_name)
    OR v_profile.dob IS DISTINCT FROM p_date_of_birth
    OR v_profile.date_of_birth IS DISTINCT FROM p_date_of_birth
  ) THEN
    RAISE EXCEPTION 'Verified legal identity details cannot be changed during onboarding.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.profiles
     SET full_name = pg_catalog.btrim(p_full_name),
         name = pg_catalog.btrim(p_full_name),
         dob = p_date_of_birth,
         date_of_birth = p_date_of_birth,
         security_question = pg_catalog.btrim(p_security_question),
         security_answer = NULL,
         security_answer_hash = p_security_answer_hash,
         country = COALESCE(p_country, country),
         terms_accepted_at = v_accepted_at,
         terms_accepted_version = p_terms_version,
         privacy_policy_accepted_at = v_accepted_at,
         privacy_policy_accepted_version = p_privacy_policy_version,
         onboarding_completed = true,
         updated_at = v_accepted_at
   WHERE id = p_user_id;
  INSERT INTO public.user_legal_acceptances (
    user_id, terms_version, privacy_policy_version, auth_provider, accepted_at
  ) VALUES (
    p_user_id, p_terms_version, p_privacy_policy_version, v_provider, v_accepted_at
  )
  ON CONFLICT (user_id, terms_version, privacy_policy_version)
  DO UPDATE SET auth_provider = EXCLUDED.auth_provider, accepted_at = EXCLUDED.accepted_at;
  RETURN true;
END;
$function$;
ALTER FUNCTION public.complete_first_login_profile(uuid, text, date, text, text, text, text, text, text)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.complete_first_login_profile(uuid, text, date, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.complete_first_login_profile(uuid, text, date, text, text, text, text, text, text)
  TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.protect_profile_legal_acceptance_fields()
RETURNS trigger LANGUAGE plpgsql SET search_path = ''
AS $function$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role', 'supabase_admin')
     AND (
       OLD.terms_accepted_at IS DISTINCT FROM NEW.terms_accepted_at
       OR OLD.terms_accepted_version IS DISTINCT FROM NEW.terms_accepted_version
       OR OLD.privacy_policy_accepted_at IS DISTINCT FROM NEW.privacy_policy_accepted_at
       OR OLD.privacy_policy_accepted_version IS DISTINCT FROM NEW.privacy_policy_accepted_version
       OR OLD.onboarding_completed IS DISTINCT FROM NEW.onboarding_completed
     ) THEN
    RAISE EXCEPTION 'Legal acceptance and first-login completion can only be updated by trusted server-side operations.'
      USING ERRCODE = '42501', DETAIL = 'LEGAL_ACCEPTANCE_SERVER_MANAGED';
  END IF;
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.protect_profile_legal_acceptance_fields() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.protect_profile_legal_acceptance_fields()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
DROP TRIGGER IF EXISTS aa_protect_profile_legal_acceptance_fields ON public.profiles;
CREATE TRIGGER aa_protect_profile_legal_acceptance_fields
  BEFORE UPDATE ON public.profiles FOR EACH ROW
  EXECUTE FUNCTION public.protect_profile_legal_acceptance_fields();

CREATE OR REPLACE FUNCTION public.enforce_verified_registration_before_auth_user_insert()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_signup_control jsonb;
  v_emergency_control jsonb;
  v_maintenance_control jsonb;
  v_full_name text;
  v_raw_dob text;
  v_dob date;
  v_proof text;
  v_proof_hash text;
  v_email text;
  v_name text;
  v_provider text;
  v_email_hash text;
  v_consumed_proof_id uuid;
  v_consumed_oauth_permit_id uuid;
BEGIN
  SELECT value INTO v_signup_control FROM public.system_settings WHERE key = 'prevent_new_signups' FOR SHARE;
  SELECT value INTO v_emergency_control FROM public.system_settings WHERE key = 'emergency_mode' FOR SHARE;
  SELECT value INTO v_maintenance_control FROM public.system_settings WHERE key = 'maintenance_mode' FOR SHARE;
  IF v_signup_control IS NULL
     OR pg_catalog.jsonb_typeof(v_signup_control) IS DISTINCT FROM 'boolean'
     OR v_emergency_control IS NULL
     OR pg_catalog.jsonb_typeof(v_emergency_control) IS DISTINCT FROM 'boolean'
     OR v_maintenance_control IS NULL
     OR pg_catalog.jsonb_typeof(v_maintenance_control) IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Registration is unavailable because platform controls cannot be verified.'
      USING ERRCODE = '55000', DETAIL = 'PLATFORM_CONTROL_STATE_UNAVAILABLE';
  END IF;
  IF v_signup_control = 'true'::jsonb OR v_emergency_control = 'true'::jsonb OR v_maintenance_control = 'true'::jsonb THEN
    RAISE EXCEPTION 'New user registration is currently disabled by platform controls.'
      USING ERRCODE = '42501', DETAIL = 'PLATFORM_SIGNUP_DISABLED';
  END IF;
  v_provider := COALESCE(NEW.raw_app_meta_data ->> 'provider', 'email');
  v_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.email, '')));
  IF v_provider IN ('google', 'discord') THEN
    IF v_email = '' OR NEW.email_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'OAuth registration requires a provider-verified email address.'
        USING ERRCODE = '42501', DETAIL = 'OAUTH_EMAIL_NOT_VERIFIED';
    END IF;
    v_email_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8')), 'hex');
    DELETE FROM public.oauth_registration_permits
     WHERE email_hash = v_email_hash AND expires_at > pg_catalog.clock_timestamp()
     RETURNING id INTO v_consumed_oauth_permit_id;
    IF v_consumed_oauth_permit_id IS NULL THEN
      RAISE EXCEPTION 'Complete the security challenge before creating an OAuth account.'
        USING ERRCODE = '42501', DETAIL = 'OAUTH_REGISTRATION_CAPTCHA_REQUIRED';
    END IF;
    NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb) - 'registration_proof';
    RETURN NEW;
  END IF;
  IF v_provider <> 'email' THEN
    RAISE EXCEPTION 'This authentication provider is not enabled for new account registration.'
      USING ERRCODE = '42501', DETAIL = 'AUTH_PROVIDER_NOT_ALLOWED';
  END IF;
  v_full_name := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'name'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'displayName'), ''), ''
  );
  v_raw_dob := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'dob'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'date_of_birth'), '')
  );
  IF v_full_name = '' OR pg_catalog.length(v_full_name) > 100 OR v_raw_dob IS NULL
     OR v_raw_dob !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'A validated legal name and date of birth are required to register.'
      USING ERRCODE = '22023', DETAIL = 'REGISTRATION_VALIDATION_REQUIRED';
  END IF;
  BEGIN
    v_dob := v_raw_dob::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'A valid date of birth is required to register.'
      USING ERRCODE = '22023', DETAIL = 'INVALID_DATE_OF_BIRTH';
  END;
  IF v_dob > (CURRENT_DATE - INTERVAL '18 years')::date THEN
    RAISE EXCEPTION 'Users must be at least 18 years old to register.'
      USING ERRCODE = '42501', DETAIL = 'UNDER_18_PROHIBITED';
  END IF;
  v_proof := NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'registration_proof'), '');
  v_name := pg_catalog.lower(pg_catalog.btrim(v_full_name));
  IF v_proof IS NULL OR v_proof !~ '^[0-9a-f]{64}$' OR v_email = '' THEN
    RAISE EXCEPTION 'A valid one-time registration proof is required.'
      USING ERRCODE = '42501', DETAIL = 'REGISTRATION_PROOF_REQUIRED';
  END IF;
  v_proof_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_proof, 'UTF8')), 'hex');
  DELETE FROM public.registration_proofs
   WHERE proof_hash = v_proof_hash AND email_normalized = v_email
     AND full_name_normalized = v_name AND date_of_birth = v_dob
     AND expires_at > pg_catalog.clock_timestamp()
   RETURNING id INTO v_consumed_proof_id;
  IF v_consumed_proof_id IS NULL THEN
    RAISE EXCEPTION 'Registration proof is invalid, expired, mismatched, or already consumed.'
      USING ERRCODE = '42501', DETAIL = 'REGISTRATION_PROOF_INVALID';
  END IF;
  NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb) - 'registration_proof';
  RETURN NEW;
END;
$function$;
ALTER FUNCTION public.enforce_verified_registration_before_auth_user_insert() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_verified_registration_before_auth_user_insert()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

COMMIT;
