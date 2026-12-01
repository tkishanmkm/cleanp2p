-- Permit enabled Support Admins to enroll admin TOTP and write support activity, not full-admin audit identity.
CREATE OR REPLACE FUNCTION public.enable_admin_2fa_atomic(p_admin_id uuid, p_expected_encrypted_secret text, p_admin_email text, p_recovery_hash text, p_now timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_rows INTEGER;
  v_is_support_admin boolean := false;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted administrator 2FA server execution required.' USING ERRCODE = '42501';
  END IF;
  IF p_admin_id IS NULL
     OR p_expected_encrypted_secret IS NULL
     OR p_expected_encrypted_secret NOT LIKE 'v1:enc:%'
     OR p_admin_email IS NULL
     OR length(p_admin_email) > 320
     OR p_recovery_hash IS NULL OR p_recovery_hash !~ '^[0-9a-f]{64}$'
     OR p_now IS NULL THEN
    RAISE EXCEPTION 'Invalid administrator 2FA enable request.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_profile
    FROM public.profiles
   WHERE id = p_admin_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator profile not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT support_grant.is_enabled INTO v_is_support_admin
    FROM public.support_admin_grants AS support_grant
   WHERE support_grant.user_id = p_admin_id
   FOR UPDATE;
  v_is_support_admin := COALESCE(v_is_support_admin, false);

  IF NOT (
    EXISTS (
      SELECT 1
      FROM public.verify_admin_login(p_admin_id, NULL) AS admin_check
      WHERE admin_check.is_valid IS TRUE
        AND COALESCE(admin_check.suspended_val, false) IS FALSE
    )
    OR (v_is_support_admin AND NOT public.is_active_full_admin_actor(p_admin_id))
  ) THEN
    RAISE EXCEPTION 'An active administrator or enabled Support Admin is required.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_profile.is_banned, false)
     OR COALESCE(v_profile.is_suspended, false)
     OR COALESCE(v_profile.is_restricted, false)
     OR COALESCE(v_profile.is_on_hold, false)
     OR COALESCE(v_profile.is_emergency_frozen, false)
     OR COALESCE(v_profile.is_minor_restricted, false)
     OR LOWER(COALESCE(v_profile.status::TEXT, '')) <> 'active'
     OR (v_profile.account_status IS NOT NULL AND LOWER(v_profile.account_status) <> 'active') THEN
    RAISE EXCEPTION 'Disabled administrator cannot change 2FA.' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(v_profile.admin_2fa_enabled, false)
     OR COALESCE(v_profile.is_2fa_enabled, false) THEN
    RAISE EXCEPTION 'Administrator 2FA is already enabled.' USING ERRCODE = '40001';
  END IF;
  IF COALESCE(v_profile.admin_2fa_secret, v_profile.two_factor_secret)
     IS DISTINCT FROM p_expected_encrypted_secret THEN
    RAISE EXCEPTION 'Pending administrator authenticator changed.' USING ERRCODE = '40001';
  END IF;

  UPDATE public.profiles
     SET admin_2fa_enabled = true,
         is_2fa_enabled = true,
         is_mfa_enabled = true,
         admin_2fa_secret = p_expected_encrypted_secret,
         two_factor_secret = p_expected_encrypted_secret,
         admin_2fa_recovery_hash = p_recovery_hash,
         admin_2fa_recovery_updated_at = p_now,
         updated_at = p_now
   WHERE id = p_admin_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Administrator 2FA enable changed an unexpected row count.' USING ERRCODE = '40001';
  END IF;

  IF v_is_support_admin THEN
    INSERT INTO public.support_admin_activity
      (support_admin_id, action, target_type, target_id, outcome, details, created_at)
    VALUES (
      p_admin_id, 'SUPPORT_ADMIN_2FA_ENABLED', 'admin_security', p_admin_id::text, 'succeeded',
      jsonb_build_object('recovery_password_generated', true, 'timestamp', p_now), p_now
    );
  ELSE
    INSERT INTO public.admin_audit_logs
      (admin_id, admin_email, action, target_id, details, created_at)
    VALUES (
      p_admin_id, p_admin_email, 'ADMIN_2FA_ENABLED', p_admin_id::text,
      jsonb_build_object('recovery_password_generated', true, 'timestamp', p_now),
      p_now
    );
  END IF;

  RETURN true;
END;
$function$
;
