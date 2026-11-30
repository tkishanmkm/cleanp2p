-- Verified adult registration is enforced at the Auth transaction boundary.
-- This is deliberately independent from public.handle_new_user(), which remains
-- responsible for the canonical profile and wallet-index allocator.
BEGIN;

CREATE TABLE IF NOT EXISTS public.registration_proofs (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  proof_hash text NOT NULL UNIQUE
    CHECK (proof_hash ~ '^[0-9a-f]{64}$'),
  email_normalized text NOT NULL
    CHECK (email_normalized = pg_catalog.lower(pg_catalog.btrim(email_normalized))),
  full_name_normalized text NOT NULL
    CHECK (full_name_normalized = pg_catalog.lower(pg_catalog.btrim(full_name_normalized))),
  date_of_birth date NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_registration_proofs_expiry
  ON public.registration_proofs (expires_at);

CREATE TABLE IF NOT EXISTS public.registration_proof_attempts (
  id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  email_hash text NOT NULL CHECK (email_hash ~ '^[0-9a-f]{64}$'),
  attempted_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_registration_proof_attempts_email_time
  ON public.registration_proof_attempts (email_hash, attempted_at DESC);

ALTER TABLE public.registration_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.registration_proof_attempts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS deny_registration_proof_direct_access
  ON public.registration_proofs;
CREATE POLICY deny_registration_proof_direct_access
  ON public.registration_proofs
  FOR ALL TO anon, authenticated, service_role, supabase_auth_admin
  USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS deny_registration_attempt_direct_access
  ON public.registration_proof_attempts;
CREATE POLICY deny_registration_attempt_direct_access
  ON public.registration_proof_attempts
  FOR ALL TO anon, authenticated, service_role, supabase_auth_admin
  USING (false) WITH CHECK (false);

REVOKE ALL PRIVILEGES ON TABLE public.registration_proofs
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
REVOKE ALL PRIVILEGES ON TABLE public.registration_proof_attempts
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

CREATE OR REPLACE FUNCTION public.issue_registration_proof(
  p_proof_hash text,
  p_email text,
  p_full_name text,
  p_date_of_birth date
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, '')));
  v_name text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_full_name, '')));
  v_email_hash text;
  v_recent_attempts integer;
BEGIN
  IF (auth.jwt() ->> 'role') IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted registration validation is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_proof_hash IS NULL
     OR p_proof_hash !~ '^[0-9a-f]{64}$'
     OR v_email = ''
     OR pg_catalog.length(v_email) > 254
     OR v_name = ''
     OR pg_catalog.length(v_name) > 100
     OR p_date_of_birth IS NULL
     OR p_date_of_birth > (CURRENT_DATE - INTERVAL '18 years')::date THEN
    RAISE EXCEPTION 'Invalid registration proof issuance request.'
      USING ERRCODE = '22023';
  END IF;

  v_email_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8')),
    'hex'
  );

  -- Serialize issuance per normalized email and limit proof churn even when
  -- clients repeatedly call the public validation endpoint.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('wayones-registration-proof:' || v_email_hash, 0)
  );

  DELETE FROM public.registration_proof_attempts
   WHERE attempted_at < pg_catalog.clock_timestamp() - INTERVAL '24 hours';

  SELECT pg_catalog.count(*)::integer
    INTO v_recent_attempts
    FROM public.registration_proof_attempts
   WHERE email_hash = v_email_hash
     AND attempted_at > pg_catalog.clock_timestamp() - INTERVAL '10 minutes';

  IF v_recent_attempts >= 3 THEN
    RAISE EXCEPTION 'Registration verification rate limit exceeded.'
      USING ERRCODE = 'P0001',
            DETAIL = 'REGISTRATION_PROOF_RATE_LIMITED';
  END IF;

  INSERT INTO public.registration_proof_attempts (email_hash)
  VALUES (v_email_hash);

  DELETE FROM public.registration_proofs
   WHERE expires_at <= pg_catalog.clock_timestamp();

  INSERT INTO public.registration_proofs (
    proof_hash, email_normalized, full_name_normalized, date_of_birth, expires_at
  )
  VALUES (
    p_proof_hash, v_email, v_name, p_date_of_birth,
    pg_catalog.clock_timestamp() + INTERVAL '5 minutes'
  );

  RETURN true;
END;
$function$;

ALTER FUNCTION public.issue_registration_proof(text, text, text, date)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.issue_registration_proof(text, text, text, date)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.issue_registration_proof(text, text, text, date)
  TO service_role, postgres;

CREATE OR REPLACE FUNCTION public.enforce_verified_registration_before_auth_user_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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
  v_consumed_proof_id uuid;
BEGIN
  SELECT value INTO v_signup_control
    FROM public.system_settings
   WHERE key = 'prevent_new_signups'
   FOR SHARE;
  SELECT value INTO v_emergency_control
    FROM public.system_settings
   WHERE key = 'emergency_mode'
   FOR SHARE;
  SELECT value INTO v_maintenance_control
    FROM public.system_settings
   WHERE key = 'maintenance_mode'
   FOR SHARE;

  IF v_signup_control IS NULL
     OR pg_catalog.jsonb_typeof(v_signup_control) IS DISTINCT FROM 'boolean'
     OR v_emergency_control IS NULL
     OR pg_catalog.jsonb_typeof(v_emergency_control) IS DISTINCT FROM 'boolean'
     OR v_maintenance_control IS NULL
     OR pg_catalog.jsonb_typeof(v_maintenance_control) IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'Registration is unavailable because platform controls cannot be verified.'
      USING ERRCODE = '55000',
            DETAIL = 'PLATFORM_CONTROL_STATE_UNAVAILABLE';
  END IF;

  IF v_signup_control = 'true'::jsonb
     OR v_emergency_control = 'true'::jsonb
     OR v_maintenance_control = 'true'::jsonb THEN
    RAISE EXCEPTION 'New user registration is currently disabled by platform controls.'
      USING ERRCODE = '42501',
            DETAIL = 'PLATFORM_SIGNUP_DISABLED';
  END IF;

  v_full_name := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'name'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'displayName'), ''),
    ''
  );
  v_raw_dob := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'dob'), ''),
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'date_of_birth'), '')
  );

  IF v_full_name = ''
     OR pg_catalog.length(v_full_name) > 100
     OR v_raw_dob IS NULL
     OR v_raw_dob !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION 'A validated legal name and date of birth are required to register.'
      USING ERRCODE = '22023',
            DETAIL = 'REGISTRATION_VALIDATION_REQUIRED';
  END IF;

  BEGIN
    v_dob := v_raw_dob::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'A valid date of birth is required to register.'
      USING ERRCODE = '22023',
            DETAIL = 'INVALID_DATE_OF_BIRTH';
  END;

  IF v_dob > (CURRENT_DATE - INTERVAL '18 years')::date THEN
    RAISE EXCEPTION 'Users must be at least 18 years old to register.'
      USING ERRCODE = '42501',
            DETAIL = 'UNDER_18_PROHIBITED';
  END IF;

  v_proof := NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'registration_proof'), '');
  v_email := pg_catalog.lower(pg_catalog.btrim(COALESCE(NEW.email, '')));
  v_name := pg_catalog.lower(pg_catalog.btrim(v_full_name));

  IF v_proof IS NULL OR v_proof !~ '^[0-9a-f]{64}$' OR v_email = '' THEN
    RAISE EXCEPTION 'A valid one-time registration proof is required.'
      USING ERRCODE = '42501',
            DETAIL = 'REGISTRATION_PROOF_REQUIRED';
  END IF;

  v_proof_hash := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_proof, 'UTF8')),
    'hex'
  );

  DELETE FROM public.registration_proofs
   WHERE proof_hash = v_proof_hash
     AND email_normalized = v_email
     AND full_name_normalized = v_name
     AND date_of_birth = v_dob
     AND expires_at > pg_catalog.clock_timestamp()
   RETURNING id INTO v_consumed_proof_id;

  IF v_consumed_proof_id IS NULL THEN
    RAISE EXCEPTION 'Registration proof is invalid, expired, mismatched, or already consumed.'
      USING ERRCODE = '42501',
            DETAIL = 'REGISTRATION_PROOF_INVALID';
  END IF;

  -- The Auth metadata must not retain a short-lived registration credential.
  NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb)
    - 'registration_proof';

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.enforce_verified_registration_before_auth_user_insert()
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_verified_registration_before_auth_user_insert()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

DROP TRIGGER IF EXISTS a_enforce_verified_registration_before_auth_user_insert
  ON auth.users;
CREATE TRIGGER a_enforce_verified_registration_before_auth_user_insert
  BEFORE INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_verified_registration_before_auth_user_insert();

COMMENT ON TABLE public.registration_proofs IS
  'Private five-minute, single-use records for server-validated adult registrations; consumed atomically by the auth.users BEFORE INSERT trigger.';
COMMENT ON TABLE public.registration_proof_attempts IS
  'Private short-window issuance rate-limit records keyed by a one-way normalized email hash.';
COMMENT ON FUNCTION public.enforce_verified_registration_before_auth_user_insert() IS
  'Fails closed on platform controls, missing adult identity data, and absent/mismatched/expired/replayed registration proofs. Does not replace the canonical profile or wallet-index trigger.';

COMMIT;
