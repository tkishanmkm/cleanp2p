-- Support Admins may restrict ordinary accounts only during a verified emergency session.
-- Superadmin status transitions remain the only way to lift a restriction.
CREATE OR REPLACE FUNCTION public.admin_update_user_status_secure(p_admin_id uuid, p_target_user_id uuid, p_status user_status_enum, p_ban_reason text DEFAULT NULL::text, p_ban_policy ban_withdrawal_policy_enum DEFAULT NULL::ban_withdrawal_policy_enum)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_admin_email text;
  v_reason text := pg_catalog.btrim(coalesce(p_ban_reason, ''));
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required'
      USING ERRCODE = '42501';
  END IF;

  IF p_admin_id IS NULL
     OR p_target_user_id IS NULL
     OR p_status IS NULL THEN
    RAISE EXCEPTION 'Administrator, target user and status are required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A provisioned active administrator is required'
      USING ERRCODE = '42501';
  END IF;

  IF p_admin_id = p_target_user_id THEN
    RAISE EXCEPTION 'Administrators cannot change their own account status'
      USING ERRCODE = '42501';
  END IF;

  IF p_status = 'banned'::public.user_status_enum THEN
    IF pg_catalog.length(v_reason) < 3 OR pg_catalog.length(v_reason) > 500 THEN
      RAISE EXCEPTION 'A ban reason between 3 and 500 characters is required'
        USING ERRCODE = '22023';
    END IF;
    IF p_ban_policy IS NULL THEN
      RAISE EXCEPTION 'A withdrawal policy is required for a ban'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1
  FROM public.profiles p
  WHERE p.id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(u.email), '')
    INTO v_admin_email
  FROM auth.users u
  WHERE u.id = p_admin_id;

  UPDATE public.profiles
  SET status = p_status,
      account_status = pg_catalog.upper(p_status::text),
      is_restricted = (p_status = 'restricted'::public.user_status_enum),
      is_banned = (p_status = 'banned'::public.user_status_enum),
      is_suspended = (p_status = 'suspended'::public.user_status_enum),
      ban_reason = CASE WHEN p_status = 'banned'::public.user_status_enum THEN v_reason ELSE NULL END,
      ban_policy = CASE WHEN p_status = 'banned'::public.user_status_enum THEN p_ban_policy ELSE NULL END,
      banned_at = CASE
        WHEN p_status = 'banned'::public.user_status_enum
          THEN coalesce(banned_at, pg_catalog.clock_timestamp())
        ELSE NULL
      END,
      status_operation_id = NULL,
      updated_at = pg_catalog.clock_timestamp()
  WHERE id = p_target_user_id;

  IF p_status IN (
    'suspended'::public.user_status_enum,
    'banned'::public.user_status_enum,
    'deleted'::public.user_status_enum
  ) THEN
    UPDATE public.advertisements
    SET is_active = false
    WHERE user_id = p_target_user_id;
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_user_id, details, created_at
  )
  VALUES (
    p_admin_id,
    v_admin_email,
    'UPDATE_USER_STATUS',
    p_target_user_id,
    pg_catalog.jsonb_build_object(
      'new_status', p_status,
      'ban_reason', CASE WHEN p_status = 'banned'::public.user_status_enum THEN v_reason ELSE NULL END,
      'ban_policy', CASE WHEN p_status = 'banned'::public.user_status_enum THEN p_ban_policy ELSE NULL END
    ),
    pg_catalog.clock_timestamp()
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'target_user_id', p_target_user_id,
    'status', p_status
  );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.support_admin_restrict_user(p_support_admin_id uuid, p_target_user_id uuid, p_emergency_session_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := pg_catalog.btrim(coalesce(p_reason, ''));
  v_actor public.profiles%ROWTYPE;
  v_target public.profiles%ROWTYPE;
  v_email text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend required.' USING ERRCODE = '42501';
  END IF;
  IF p_support_admin_id IS NULL OR p_target_user_id IS NULL
     OR p_emergency_session_id IS NULL
     OR pg_catalog.length(v_reason) < 10 OR pg_catalog.length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'Support actor, target, emergency session and valid reason are required.' USING ERRCODE = '22023';
  END IF;
  IF p_support_admin_id = p_target_user_id THEN
    RAISE EXCEPTION 'Support Admins cannot restrict their own account.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.support_admin_grants g
   WHERE g.user_id = p_support_admin_id
     AND g.is_enabled IS TRUE
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An enabled Support Admin grant is required.' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.support_admin_emergency_sessions s
   WHERE s.id = p_emergency_session_id
     AND s.support_admin_id = p_support_admin_id
     AND s.revoked_at IS NULL
     AND s.expires_at > v_now
     AND s.two_factor_verified_at IS NOT NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'An active emergency session with verified 2FA is required.' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_actor
    FROM public.profiles p
   WHERE p.id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND
     OR lower(coalesce(v_actor.status::text, '')) <> 'active'
     OR lower(coalesce(v_actor.account_status, 'active')) NOT IN ('active', 'verified')
     OR coalesce(v_actor.is_banned, false)
     OR coalesce(v_actor.is_suspended, false)
     OR coalesce(v_actor.is_restricted, false)
     OR coalesce(v_actor.is_on_hold, false)
     OR coalesce(v_actor.is_emergency_frozen, false)
     OR coalesce(v_actor.is_minor_restricted, false)
     OR coalesce(v_actor.role::text, '') = 'admin'
     OR coalesce(v_actor.is_admin, false)
     OR coalesce(v_actor.is_admin_account, false)
     OR EXISTS (SELECT 1 FROM public.app_admins aa WHERE aa.user_id = p_support_admin_id) THEN
    RAISE EXCEPTION 'Support Admin account is not eligible for this action.' USING ERRCODE = '42501';
  END IF;

  SELECT p.* INTO v_target
    FROM public.profiles p
   WHERE p.id = p_target_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found.' USING ERRCODE = 'P0002';
  END IF;
  IF lower(coalesce(v_target.role::text, '')) = 'admin'
     OR coalesce(v_target.is_admin, false)
     OR coalesce(v_target.is_admin_account, false)
     OR EXISTS (SELECT 1 FROM public.app_admins aa WHERE aa.user_id = p_target_user_id)
     OR EXISTS (SELECT 1 FROM public.support_admin_grants sg WHERE sg.user_id = p_target_user_id) THEN
    RAISE EXCEPTION 'Support Admins cannot restrict administrator or Support Admin accounts.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(v_target.is_banned, false)
     OR coalesce(v_target.is_suspended, false)
     OR coalesce(v_target.is_on_hold, false)
     OR coalesce(v_target.is_emergency_frozen, false)
     OR coalesce(v_target.is_minor_restricted, false)
     OR lower(coalesce(v_target.status::text, '')) IN ('banned', 'suspended', 'deleted', 'inactive')
     OR lower(coalesce(v_target.account_status, 'active')) IN ('banned', 'suspended', 'frozen', 'blocked', 'deleted', 'inactive', 'closed', 'on_hold', 'hold') THEN
    RAISE EXCEPTION 'Target account already has a stronger restriction.' USING ERRCODE = '22023';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(u.email), '') INTO v_email
    FROM auth.users u WHERE u.id = p_support_admin_id;

  IF coalesce(v_target.is_restricted, false)
     OR lower(coalesce(v_target.status::text, '')) = 'restricted'
     OR lower(coalesce(v_target.account_status, '')) = 'restricted' THEN
    INSERT INTO public.support_admin_activity
      (support_admin_id, emergency_session_id, action, target_type, target_id, outcome, details, created_at)
    VALUES (
      p_support_admin_id, p_emergency_session_id, 'RESTRICT_USER', 'user', p_target_user_id::text,
      'succeeded', jsonb_build_object('reason', v_reason, 'idempotent', true, 'account_changed', false), v_now
    );
    RETURN jsonb_build_object('success', true, 'restricted', true, 'idempotent', true);
  END IF;

  UPDATE public.profiles
     SET is_restricted = true,
         status = 'restricted'::public.user_status_enum,
         account_status = 'RESTRICTED',
         updated_at = v_now
   WHERE id = p_target_user_id;

  INSERT INTO public.support_admin_activity
    (support_admin_id, emergency_session_id, action, target_type, target_id, outcome, details, created_at)
  VALUES (
    p_support_admin_id, p_emergency_session_id, 'RESTRICT_USER', 'user', p_target_user_id::text,
    'succeeded',
    jsonb_build_object(
      'reason', v_reason,
      'previous_status', v_target.status::text,
      'previous_account_status', v_target.account_status,
      'previous_is_restricted', coalesce(v_target.is_restricted, false),
      'new_status', 'restricted',
      'new_account_status', 'RESTRICTED',
      'new_is_restricted', true
    ),
    v_now
  );

  INSERT INTO public.admin_audit_logs
    (admin_id, admin_email, action, target_id, target_user_id, details, created_at)
  VALUES (
    p_support_admin_id, coalesce(v_email, 'support-admin'), 'SUPPORT_ADMIN_RESTRICT_USER',
    p_target_user_id::text, p_target_user_id,
    jsonb_build_object('reason', v_reason, 'previous_status', v_target.status::text, 'new_status', 'restricted', 'emergency_session_id', p_emergency_session_id),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'restricted', true, 'idempotent', false);
END;
$function$
;
ALTER FUNCTION public.support_admin_restrict_user(uuid,uuid,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.support_admin_restrict_user(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_admin_restrict_user(uuid,uuid,uuid,text) TO service_role;
