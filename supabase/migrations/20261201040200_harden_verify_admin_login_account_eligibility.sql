-- Make the authenticated admin-status RPC use the same canonical active-admin
-- predicate as privileged database operations. Preserve self-identity binding.
CREATE OR REPLACE FUNCTION public.verify_admin_login(
  p_user_uuid uuid DEFAULT NULL::uuid,
  user_uuid uuid DEFAULT NULL::uuid
)
RETURNS TABLE(
  is_valid boolean,
  role_val text,
  suspended_val boolean,
  error_msg text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_uid uuid;
  v_profile_role text;
  v_account_blocked boolean := false;
BEGIN
  IF auth.role() = 'service_role'
     OR current_setting('role', true) = 'service_role' THEN
    v_uid := coalesce(p_user_uuid, user_uuid);
  ELSE
    IF v_auth_uid IS NULL
       OR (p_user_uuid IS NOT NULL AND p_user_uuid <> v_auth_uid)
       OR (user_uuid IS NOT NULL AND user_uuid <> v_auth_uid) THEN
      RETURN QUERY SELECT false, NULL::text, false, 'User identity mismatch'::text;
      RETURN;
    END IF;
    v_uid := v_auth_uid;
  END IF;

  IF v_uid IS NULL THEN
    RETURN QUERY SELECT false, NULL::text, false, 'User ID is required'::text;
    RETURN;
  END IF;

  SELECT
    p.role::text,
    coalesce(p.is_banned, false)
      OR coalesce(p.is_suspended, false)
      OR coalesce(p.is_restricted, false)
      OR coalesce(p.is_on_hold, false)
      OR coalesce(p.is_emergency_frozen, false)
      OR coalesce(p.is_minor_restricted, false)
      OR lower(coalesce(p.status::text, '')) <> 'active'
      OR lower(coalesce(p.account_status, '')) IN (
        'banned', 'suspended', 'restricted', 'frozen', 'blocked',
        'inactive', 'deleted', 'closed', 'on_hold', 'hold', 'deletion_pending'
      )
  INTO v_profile_role, v_account_blocked
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::text, false, 'User profile not found.'::text;
    RETURN;
  END IF;

  IF v_account_blocked THEN
    RETURN QUERY SELECT false, coalesce(v_profile_role, 'user'), true,
      'Administrator account is inactive or restricted.'::text;
    RETURN;
  END IF;

  IF public.is_active_admin_identity(v_uid) THEN
    RETURN QUERY SELECT true, coalesce(v_profile_role, 'admin'), false, NULL::text;
  ELSE
    RETURN QUERY SELECT false, coalesce(v_profile_role, 'user'), false,
      'User does not have active administrator privileges.'::text;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.verify_admin_login(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_admin_login(uuid, uuid) TO authenticated, service_role, postgres;
