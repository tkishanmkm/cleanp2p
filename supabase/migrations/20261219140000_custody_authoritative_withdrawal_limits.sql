-- Authoritative withdrawal policy snapshot for independent custody-attestor enforcement.
-- Reads singleton governance, both independent pause controls, and rolling 24-hour history.

CREATE OR REPLACE FUNCTION public.load_authoritative_custody_withdrawal_limits(
  p_user_id uuid,
  p_exclude_withdrawal_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_settings record;
  v_control jsonb;
  v_prevent_withdrawals boolean;
  v_emergency_mode boolean;
  v_rolling_total numeric(24,2) := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_SERVICE_ROLE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_exclude_withdrawal_id IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_OPERATION_IDENTITY_REQUIRED' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.withdrawals w
    WHERE w.id = p_exclude_withdrawal_id AND w.user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_OPERATION_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  SELECT ps.max_single_withdrawal_usd, ps.daily_withdrawal_limit_usd,
         ps.withdrawal_approval_threshold_usd, ps.withdrawals_enabled,
         ps.global_kill_switch_active
    INTO v_settings
  FROM public.platform_settings ps
  WHERE ps.id = 1
  FOR SHARE;
  IF NOT FOUND
     OR v_settings.max_single_withdrawal_usd IS NULL OR v_settings.max_single_withdrawal_usd <= 0
     OR v_settings.daily_withdrawal_limit_usd IS NULL OR v_settings.daily_withdrawal_limit_usd <= 0
     OR v_settings.withdrawal_approval_threshold_usd IS NULL OR v_settings.withdrawal_approval_threshold_usd <= 0
     OR v_settings.withdrawals_enabled IS NULL
     OR v_settings.global_kill_switch_active IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_GOVERNANCE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  SELECT ss.value INTO v_control FROM public.system_settings ss WHERE ss.key = 'prevent_withdrawals';
  IF NOT FOUND OR v_control IS NULL OR pg_catalog.jsonb_typeof(v_control) NOT IN ('boolean', 'string')
     OR pg_catalog.lower(v_control #>> '{}') NOT IN ('true', 'false') THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PAUSE_CONTROL_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  v_prevent_withdrawals := pg_catalog.lower(v_control #>> '{}') = 'true';

  SELECT ss.value INTO v_control FROM public.system_settings ss WHERE ss.key = 'emergency_mode';
  IF NOT FOUND OR v_control IS NULL OR pg_catalog.jsonb_typeof(v_control) NOT IN ('boolean', 'string')
     OR pg_catalog.lower(v_control #>> '{}') NOT IN ('true', 'false') THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_EMERGENCY_CONTROL_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  v_emergency_mode := pg_catalog.lower(v_control #>> '{}') = 'true';

  IF EXISTS (
    SELECT 1
    FROM public.withdrawals w
    WHERE w.user_id = p_user_id
      AND w.id <> p_exclude_withdrawal_id
      AND w.created_at >= pg_catalog.clock_timestamp() - interval '24 hours'
      AND pg_catalog.lower(coalesce(w.status, '')) IN (
        'pending', 'pending_approval', 'needs_approval', 'queued', 'approved',
        'processing', 'broadcasting', 'broadcasted', 'ambiguous_broadcast',
        'confirmed', 'completed'
      )
      AND (w.usd_equivalent IS NULL OR w.usd_equivalent <= 0)
  ) THEN
    RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_DAILY_HISTORY_UNVERIFIABLE' USING ERRCODE = 'P0001';
  END IF;

  SELECT coalesce(pg_catalog.sum(w.usd_equivalent), 0)
    INTO v_rolling_total
  FROM public.withdrawals w
  WHERE w.user_id = p_user_id
    AND w.id <> p_exclude_withdrawal_id
    AND w.created_at >= pg_catalog.clock_timestamp() - interval '24 hours'
    AND pg_catalog.lower(coalesce(w.status, '')) IN (
      'pending', 'pending_approval', 'needs_approval', 'queued', 'approved',
      'processing', 'broadcasting', 'broadcasted', 'ambiguous_broadcast',
      'confirmed', 'completed'
    );

  RETURN pg_catalog.jsonb_build_object(
    'maxSingleWithdrawalUsd', v_settings.max_single_withdrawal_usd,
    'dailyWithdrawalLimitUsd', v_settings.daily_withdrawal_limit_usd,
    'approvalThresholdUsd', v_settings.withdrawal_approval_threshold_usd,
    'withdrawalsEnabled', v_settings.withdrawals_enabled,
    'globalKillSwitchActive', v_settings.global_kill_switch_active,
    'preventWithdrawals', v_prevent_withdrawals,
    'emergencyMode', v_emergency_mode,
    'rolling24hUsd', v_rolling_total,
    'evaluatedAtIso', pg_catalog.to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  );
END
$$;

REVOKE ALL ON FUNCTION public.load_authoritative_custody_withdrawal_limits(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.load_authoritative_custody_withdrawal_limits(uuid, uuid)
  TO service_role;

COMMENT ON FUNCTION public.load_authoritative_custody_withdrawal_limits(uuid, uuid)
  IS 'Attestor-only authoritative withdrawal governance and rolling 24-hour spend snapshot; excludes the current reserved withdrawal and fails closed on incomplete history.';
