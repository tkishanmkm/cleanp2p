CREATE OR REPLACE FUNCTION public.configure_support_admin(p_user_id uuid, p_admin_id uuid, p_enable boolean, p_add_emergency_uses integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_admin_email text;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend required.' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_admin_id IS NULL OR p_enable IS NULL
     OR p_add_emergency_uses IS NULL
     OR p_add_emergency_uses < 0 OR p_add_emergency_uses > 1000 THEN
    RAISE EXCEPTION 'Invalid support-admin configuration.' USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_active_superadmin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'An active Superadmin identity is required to configure support access.' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_profile
    FROM public.profiles AS p
   WHERE p.id = p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support-admin profile not found.' USING ERRCODE = 'P0002';
  END IF;
  IF LOWER(COALESCE(v_profile.status::text, '')) <> 'active'
     OR (v_profile.account_status IS NOT NULL AND LOWER(v_profile.account_status) <> 'active')
     OR COALESCE(v_profile.is_banned, false)
     OR COALESCE(v_profile.is_suspended, false)
     OR COALESCE(v_profile.is_restricted, false)
     OR COALESCE(v_profile.is_on_hold, false)
     OR COALESCE(v_profile.is_emergency_frozen, false)
     OR COALESCE(v_profile.is_minor_restricted, false) THEN
    RAISE EXCEPTION 'Only an active, unrestricted account can receive support-admin access.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(v_profile.role::text, '') = 'admin'
     OR COALESCE(v_profile.is_admin, false)
     OR COALESCE(v_profile.is_admin_account, false)
     OR EXISTS (SELECT 1 FROM public.app_admins AS aa WHERE aa.user_id = p_user_id)
     OR EXISTS (
       SELECT 1 FROM public.verify_admin_login(p_user_id, NULL) AS verified
       WHERE verified.is_valid IS TRUE
     ) THEN
    RAISE EXCEPTION 'A full administrator cannot be configured as a support admin.' USING ERRCODE = '22023';
  END IF;

  -- Disabling a grant immediately invalidates every still-unrevoked session.
  -- Re-enabling later therefore cannot resurrect a previously verified session.
  IF NOT p_enable THEN
    UPDATE public.support_admin_emergency_sessions
       SET revoked_at = v_now,
           revoked_by_admin_id = p_admin_id,
           revoke_reason = 'Support-admin access disabled by administrator'
     WHERE support_admin_id = p_user_id
       AND revoked_at IS NULL;
  END IF;

  INSERT INTO public.support_admin_grants AS current_grant (
    user_id, is_enabled, emergency_uses_granted, emergency_uses_consumed,
    emergency_uses_remaining, granted_by_admin_id, created_at, updated_at
  ) VALUES (
    p_user_id, p_enable, p_add_emergency_uses, 0,
    p_add_emergency_uses, p_admin_id, v_now, v_now
  )
  ON CONFLICT (user_id) DO UPDATE SET
    is_enabled = EXCLUDED.is_enabled,
    emergency_uses_granted = current_grant.emergency_uses_granted + EXCLUDED.emergency_uses_granted,
    emergency_uses_remaining = current_grant.emergency_uses_remaining + EXCLUDED.emergency_uses_remaining,
    granted_by_admin_id = EXCLUDED.granted_by_admin_id,
    updated_at = v_now;

  SELECT COALESCE(u.email, 'admin') INTO v_admin_email
    FROM auth.users AS u
   WHERE u.id = p_admin_id;
  v_admin_email := COALESCE(v_admin_email, 'admin');

  -- Persist the authorization change and its human-actor audit in one transaction.
  INSERT INTO public.admin_audit_logs
    (admin_id, admin_email, action, target_id, target_user_id, details, created_at)
  VALUES (
    p_admin_id, v_admin_email, 'CONFIGURE_SUPPORT_ADMIN', p_user_id::text, p_user_id,
    jsonb_build_object(
      'enabled', p_enable,
      'emergency_uses_added', p_add_emergency_uses,
      'active_sessions_revoked', NOT p_enable
    ),
    v_now
  );

  RETURN jsonb_build_object('success', true);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_user_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
      WHERE u.id = p_user_id
        AND coalesce(p.is_banned, false) = false
        AND coalesce(p.is_suspended, false) = false
        AND coalesce(p.is_restricted, false) = false
        AND coalesce(p.is_on_hold, false) = false
        AND coalesce(p.is_emergency_frozen, false) = false
        AND coalesce(p.is_minor_restricted, false) = false
        AND lower(coalesce(p.status::text, '')) = 'active'
        AND lower(coalesce(p.account_status, '')) NOT IN (
          'banned', 'suspended', 'restricted', 'frozen', 'blocked',
          'on_hold', 'hold', 'deleted', 'inactive', 'closed', 'deletion_pending'
        )
        AND (
          lower(coalesce(p.role::text, '')) = 'admin'
          OR coalesce(p.is_admin, false) = true
          OR coalesce(p.is_admin_account, false) = true
          OR lower(coalesce(u.raw_app_meta_data->>'role', '')) IN ('admin', 'superadmin')
          OR lower(coalesce(u.raw_app_meta_data->>'is_admin', 'false')) IN ('true', '1')
          OR lower(coalesce(u.raw_app_meta_data->>'is_superadmin', 'false')) IN ('true', '1')
          OR EXISTS (
            SELECT 1
            FROM public.app_admins a
            WHERE a.user_id = p_user_id
          )
        )
    )
  END;
$function$
;

CREATE OR REPLACE FUNCTION public.is_active_superadmin_identity(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_user_id IS NULL THEN false
    ELSE public.is_active_admin_identity(p_user_id)
      AND EXISTS (
        SELECT 1
          FROM auth.users u
         WHERE u.id = p_user_id
           AND (
             lower(coalesce(u.raw_app_meta_data->>'role', '')) = 'superadmin'
             OR lower(coalesce(u.raw_app_meta_data->>'is_superadmin', 'false')) IN ('true', '1')
           )
      )
  END;
$function$
;
REVOKE ALL ON FUNCTION public.is_active_superadmin_identity(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_superadmin_identity(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.configure_support_admin(uuid, uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.configure_support_admin(uuid, uuid, boolean, integer) TO service_role;
ALTER FUNCTION public.is_active_superadmin_identity(uuid) OWNER TO postgres;
ALTER FUNCTION public.configure_support_admin(uuid, uuid, boolean, integer) OWNER TO postgres;
