CREATE OR REPLACE FUNCTION public.support_admin_set_global_withdrawals(p_support_admin_id uuid, p_emergency_session_id uuid, p_enabled boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_previous_prevent boolean;
  v_previous_enabled boolean;
  v_emergency_mode boolean;
  v_kill_switch boolean;
  v_auth_email text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  IF p_support_admin_id IS NULL OR p_emergency_session_id IS NULL
     OR p_enabled IS NULL OR pg_catalog.length(v_reason) < 10
     OR pg_catalog.length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'Valid actor, emergency session, enabled state and 10-2000 character reason are required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.support_admin_grants g
   WHERE g.user_id = p_support_admin_id
     AND g.is_enabled IS TRUE
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active Support Admin grant required' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
    FROM public.profiles p
   WHERE p.id = p_support_admin_id
     AND pg_catalog.lower(COALESCE(p.status::text, '')) = 'active'
     AND (
       NULLIF(pg_catalog.btrim(COALESCE(p.account_status::text, '')), '') IS NULL
       OR pg_catalog.lower(p.account_status::text) = 'active'
     )
     AND NOT COALESCE(p.is_admin, false)
     AND NOT COALESCE(p.is_admin_account, false)
     AND pg_catalog.lower(COALESCE(p.role::text, '')) NOT IN ('admin', 'superadmin')
     AND NOT COALESCE(p.is_banned, false)
     AND NOT COALESCE(p.is_suspended, false)
     AND NOT COALESCE(p.is_restricted, false)
     AND NOT COALESCE(p.is_on_hold, false)
     AND NOT COALESCE(p.is_emergency_frozen, false)
     AND NOT COALESCE(p.is_minor_restricted, false)
     AND (COALESCE(p.admin_2fa_enabled, false) OR COALESCE(p.is_2fa_enabled, false))
   FOR UPDATE;
  IF NOT FOUND THEN
    -- The 2FA enrollment flag is checked by the signed server session as well;
    -- do not let a missing/blocked profile authorize a control change.
    RAISE EXCEPTION 'Active Support Admin profile required' USING ERRCODE = '42501';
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
    RAISE EXCEPTION 'Verified active emergency session required' USING ERRCODE = '42501';
  END IF;

  SELECT u.email INTO v_auth_email
    FROM auth.users u
   WHERE u.id = p_support_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support Admin Auth identity not found' USING ERRCODE = '42501';
  END IF;

  -- Match the Superadmin platform-control RPC's deterministic key order
  -- (emergency_mode before prevent_withdrawals) to avoid cross-control deadlocks.
  SELECT (s.value #>> '{}')::boolean INTO v_emergency_mode
    FROM public.system_settings s WHERE s.key = 'emergency_mode' FOR SHARE;
  IF NOT FOUND OR v_emergency_mode IS NULL THEN
    RAISE EXCEPTION 'Global emergency control is unavailable' USING ERRCODE = '55000';
  END IF;

  SELECT (s.value #>> '{}')::boolean
    INTO v_previous_prevent
    FROM public.system_settings s
   WHERE s.key = 'prevent_withdrawals'
   FOR UPDATE;
  IF NOT FOUND OR v_previous_prevent IS NULL THEN
    RAISE EXCEPTION 'Global withdrawal system control is unavailable' USING ERRCODE = '55000';
  END IF;

  SELECT ps.withdrawals_enabled, ps.global_kill_switch_active
    INTO v_previous_enabled, v_kill_switch
    FROM public.platform_settings ps
   WHERE ps.id = 1
   FOR UPDATE;
  IF NOT FOUND OR v_previous_enabled IS NULL OR v_kill_switch IS NULL THEN
    RAISE EXCEPTION 'Global withdrawal governance row is unavailable' USING ERRCODE = '55000';
  END IF;

  IF p_enabled AND (v_kill_switch OR v_emergency_mode) THEN
    RAISE EXCEPTION 'Withdrawals cannot be enabled while the global kill switch or emergency mode is active'
      USING ERRCODE = '55000';
  END IF;

  UPDATE public.system_settings
     SET value = pg_catalog.to_jsonb(NOT p_enabled), updated_at = v_now
   WHERE key = 'prevent_withdrawals';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not update the global withdrawal system control' USING ERRCODE = '55000';
  END IF;

  UPDATE public.platform_settings
     SET withdrawals_enabled = p_enabled, updated_at = v_now
   WHERE id = 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not update the global withdrawal governance control' USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.support_admin_activity (
    support_admin_id, emergency_session_id, action, target_type, target_id, outcome, details, created_at
  ) VALUES (
    p_support_admin_id, p_emergency_session_id,
    CASE WHEN p_enabled THEN 'ENABLE_GLOBAL_WITHDRAWALS' ELSE 'DISABLE_GLOBAL_WITHDRAWALS' END,
    'platform_control', 'global_withdrawals', 'success',
    pg_catalog.jsonb_build_object(
      'previous_prevent_withdrawals', v_previous_prevent,
      'new_prevent_withdrawals', NOT p_enabled,
      'previous_withdrawals_enabled', v_previous_enabled,
      'new_withdrawals_enabled', p_enabled,
      'global_kill_switch_active', v_kill_switch,
      'emergency_mode_active', v_emergency_mode,
      'reason', v_reason,
      'actor_email', v_auth_email,
      'updated_at', v_now
    ),
    v_now
  );

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, details, created_at
  ) VALUES (
    p_support_admin_id, v_auth_email,
    CASE WHEN p_enabled THEN 'SUPPORT_ADMIN_GLOBAL_WITHDRAWALS_ENABLED' ELSE 'SUPPORT_ADMIN_GLOBAL_WITHDRAWALS_DISABLED' END,
    'global_withdrawals',
    pg_catalog.jsonb_build_object(
      'previous_prevent_withdrawals', v_previous_prevent,
      'new_prevent_withdrawals', NOT p_enabled,
      'previous_withdrawals_enabled', v_previous_enabled,
      'new_withdrawals_enabled', p_enabled,
      'global_kill_switch_active', v_kill_switch,
      'emergency_mode_active', v_emergency_mode,
      'reason', v_reason,
      'emergency_session_id', p_emergency_session_id,
      'updated_at', v_now
    ),
    v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'withdrawals_enabled', p_enabled,
    'prevent_withdrawals', NOT p_enabled,
    'global_kill_switch_active', v_kill_switch,
    'emergency_mode_active', v_emergency_mode,
    'updated_at', v_now
  );
END;
$function$
;
REVOKE ALL ON FUNCTION public.support_admin_set_global_withdrawals(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_admin_set_global_withdrawals(uuid, uuid, boolean, text) TO service_role;
ALTER FUNCTION public.support_admin_set_global_withdrawals(uuid, uuid, boolean, text) OWNER TO postgres;
