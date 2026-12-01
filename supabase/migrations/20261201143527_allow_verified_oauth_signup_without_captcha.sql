-- Allow Google/Discord provider-verified first-time OAuth users without hCaptcha.
-- Email/password registration and login retain their existing hCaptcha + proof flow.
-- The canonical Auth trigger still enforces platform-wide signup/emergency/maintenance
-- controls and accepts only provider-confirmed Google/Discord identities.
--
-- Supabase Auth creates the auth.users row before redirecting back to our callback.
-- Therefore provider identity/email verification is the trust boundary available to
-- this trigger; first-login onboarding continues to block all protected activity until
-- legal consent, age/DOB, identity and security setup are completed.

BEGIN;

DO $migration$
DECLARE
  v_definition text;
  v_old_oauth_branch text := $old$
  IF v_provider IN ('google', 'discord') THEN
    IF v_email = '' OR NEW.email_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'OAuth registration requires a provider-verified email address.'
        USING ERRCODE = '42501',
              DETAIL = 'OAUTH_EMAIL_NOT_VERIFIED';
    END IF;

    v_email_hash := pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_email, 'UTF8')),
      'hex'
    );

    DELETE FROM public.oauth_registration_permits
     WHERE email_hash = v_email_hash
       AND expires_at > pg_catalog.clock_timestamp()
     RETURNING id INTO v_consumed_oauth_permit_id;

    IF v_consumed_oauth_permit_id IS NULL THEN
      RAISE EXCEPTION 'Complete the security challenge before creating an OAuth account.'
        USING ERRCODE = '42501',
              DETAIL = 'OAUTH_REGISTRATION_CAPTCHA_REQUIRED';
    END IF;

    NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb)
      - 'registration_proof';
    RETURN NEW;
  END IF;
$old$;
  v_new_oauth_branch text := $new$
  IF v_provider IN ('google', 'discord') THEN
    IF v_email = '' OR NEW.email_confirmed_at IS NULL THEN
      RAISE EXCEPTION 'OAuth registration requires a provider-verified email address.'
        USING ERRCODE = '42501',
              DETAIL = 'OAUTH_EMAIL_NOT_VERIFIED';
    END IF;

    -- Supabase Auth has authenticated the user with the selected provider and
    -- confirmed the email. First-login onboarding remains mandatory before app access.
    NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb)
      - 'registration_proof';
    RETURN NEW;
  END IF;
$new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.enforce_verified_registration_before_auth_user_insert()'::regprocedure
  )
  INTO v_definition;

  IF v_definition IS NULL OR pg_catalog.strpos(v_definition, v_old_oauth_branch) = 0 THEN
    RAISE EXCEPTION
      'OAuth auth-trigger source drifted; refusing to change signup verification policy.'
      USING ERRCODE = '55000', DETAIL = 'OAUTH_AUTH_TRIGGER_SOURCE_DRIFT';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old_oauth_branch, v_new_oauth_branch);

  IF pg_catalog.strpos(v_definition, 'OAUTH_REGISTRATION_CAPTCHA_REQUIRED') > 0
     OR pg_catalog.strpos(v_new_oauth_branch, 'oauth_registration_permits') > 0 THEN
    RAISE EXCEPTION
      'OAuth CAPTCHA permit guard was not fully removed from the provider branch.'
      USING ERRCODE = '55000', DETAIL = 'OAUTH_AUTH_TRIGGER_PATCH_INCOMPLETE';
  END IF;

  EXECUTE v_definition;
END;
$migration$;

ALTER FUNCTION public.enforce_verified_registration_before_auth_user_insert() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_verified_registration_before_auth_user_insert()
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;

COMMIT;
