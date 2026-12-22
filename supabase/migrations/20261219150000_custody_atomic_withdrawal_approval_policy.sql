-- Atomically recheck live withdrawal governance and rolling spend limits
-- in the same database transaction that consumes administrator approvals.
CREATE OR REPLACE FUNCTION public.consume_authoritative_custody_approvals(
  p_attestation_id text,
  p_operation_id text,
  p_operation_type text,
  p_intent_digest text,
  p_initiator_user_id uuid,
  p_asset_code text,
  p_network_code text,
  p_token_contract text,
  p_source_address text,
  p_destination_address text,
  p_amount_base_units text,
  p_max_fee_base_units text,
  p_usd_amount numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_dual_threshold numeric := 2000.00;
  v_required integer := 1;
  v_claims jsonb := '[]'::jsonb;
  v_matched integer := 0;
  v_rec record;
  v_norm_net text := pg_catalog.upper(pg_catalog.btrim(COALESCE(p_network_code, '')));
  v_is_evm boolean := (pg_catalog.upper(pg_catalog.btrim(COALESCE(p_network_code, ''))) IN ('ERC20', 'BEP20'));
  v_settings record;
  v_control jsonb;
  v_prevent_withdrawals boolean;
  v_emergency_mode boolean;
  v_withdrawal_id uuid;
  v_profile record;
  v_withdrawal record;
  v_hold_hours numeric;
  v_daily_total numeric(24,2) := 0;
  v_policy_snapshot jsonb := NULL;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_SERVICE_ROLE_REQUIRED' USING ERRCODE = '42501';
  END IF;
  IF NULLIF(pg_catalog.btrim(COALESCE(p_attestation_id, '')), '') IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_ATTESTATION_ID_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  IF p_operation_type = 'WITHDRAWAL' THEN
    IF p_initiator_user_id IS NULL
       OR p_operation_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR p_usd_amount IS NULL OR p_usd_amount <= 0 THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_OPERATION_IDENTITY_INVALID' USING ERRCODE = '22023';
    END IF;
    v_withdrawal_id := p_operation_id::uuid;

    -- Same lock ordering as request_withdrawal: governance first, then the user
    -- profile and current withdrawal. This serializes competing reservations.
    SELECT ps.max_single_withdrawal_usd, ps.daily_withdrawal_limit_usd,
           ps.withdrawal_approval_threshold_usd, ps.withdrawals_enabled,
           ps.global_kill_switch_active, ps.password_change_withdrawal_hold_hours
      INTO v_settings
    FROM public.platform_settings ps
    WHERE ps.id = 1
    FOR SHARE;
    IF NOT FOUND
       OR v_settings.max_single_withdrawal_usd IS NULL OR v_settings.max_single_withdrawal_usd <= 0
       OR v_settings.daily_withdrawal_limit_usd IS NULL OR v_settings.daily_withdrawal_limit_usd <= 0
       OR v_settings.withdrawal_approval_threshold_usd IS NULL OR v_settings.withdrawal_approval_threshold_usd <= 0
       OR v_settings.daily_withdrawal_limit_usd < v_settings.max_single_withdrawal_usd
       OR v_settings.password_change_withdrawal_hold_hours IS NULL
       OR v_settings.password_change_withdrawal_hold_hours < 1
       OR v_settings.password_change_withdrawal_hold_hours > 168
       OR v_settings.withdrawals_enabled IS DISTINCT FROM TRUE
       OR v_settings.global_kill_switch_active IS DISTINCT FROM FALSE THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_GOVERNANCE_DISABLED_OR_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    SELECT ss.value INTO v_control
    FROM public.system_settings ss
    WHERE ss.key = 'prevent_withdrawals'
    FOR SHARE;
    IF NOT FOUND OR v_control IS NULL OR pg_catalog.jsonb_typeof(v_control) NOT IN ('boolean', 'string')
       OR pg_catalog.lower(v_control #>> '{}') NOT IN ('true', 'false') THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PAUSE_CONTROL_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    v_prevent_withdrawals := pg_catalog.lower(v_control #>> '{}') = 'true';

    SELECT ss.value INTO v_control
    FROM public.system_settings ss
    WHERE ss.key = 'emergency_mode'
    FOR SHARE;
    IF NOT FOUND OR v_control IS NULL OR pg_catalog.jsonb_typeof(v_control) NOT IN ('boolean', 'string')
       OR pg_catalog.lower(v_control #>> '{}') NOT IN ('true', 'false') THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_EMERGENCY_CONTROL_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    v_emergency_mode := pg_catalog.lower(v_control #>> '{}') = 'true';
    IF v_prevent_withdrawals OR v_emergency_mode THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PAUSED' USING ERRCODE = 'P0001';
    END IF;

    SELECT p.id, p.kyc_status, p.is_banned, p.is_on_hold, p.is_withdrawal_locked,
           p.is_emergency_frozen, p.is_suspended, p.is_restricted, p.withdrawals_disabled,
           p.is_kyc_locked, p.is_minor_restricted, p.status, p.account_status, p.password_changed_at
      INTO v_profile
    FROM public.profiles p
    WHERE p.id = p_initiator_user_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PROFILE_NOT_FOUND' USING ERRCODE = 'P0002';
    END IF;

    IF COALESCE(v_profile.is_banned, false)
       OR COALESCE(v_profile.is_on_hold, false)
       OR COALESCE(v_profile.is_withdrawal_locked, false)
       OR COALESCE(v_profile.is_emergency_frozen, false)
       OR COALESCE(v_profile.is_suspended, false)
       OR COALESCE(v_profile.is_restricted, false)
       OR COALESCE(v_profile.withdrawals_disabled, false)
       OR COALESCE(v_profile.is_kyc_locked, false)
       OR COALESCE(v_profile.is_minor_restricted, false)
       OR pg_catalog.lower(COALESCE(v_profile.status::text, '')) IN ('restricted', 'frozen', 'banned', 'suspended', 'closed')
       OR pg_catalog.lower(COALESCE(v_profile.account_status, '')) IN ('restricted', 'frozen', 'banned', 'suspended', 'closed') THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PROFILE_RESTRICTED' USING ERRCODE = '42501';
    END IF;

    IF pg_catalog.lower(COALESCE(v_profile.kyc_status, '')) NOT IN ('approved', 'verified') THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_KYC_REQUIRED' USING ERRCODE = '42501';
    END IF;

    v_hold_hours := v_settings.password_change_withdrawal_hold_hours;
    IF v_profile.password_changed_at IS NOT NULL
       AND v_profile.password_changed_at > pg_catalog.clock_timestamp() - (v_hold_hours * interval '1 hour') THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_PASSWORD_CHANGE_HOLD' USING ERRCODE = '42501';
    END IF;

    SELECT w.id, w.user_id, w.status, w.usd_equivalent
      INTO v_withdrawal
    FROM public.withdrawals w
    WHERE w.id = v_withdrawal_id
      AND w.user_id = p_initiator_user_id
    FOR UPDATE;
    IF NOT FOUND
       OR pg_catalog.lower(COALESCE(v_withdrawal.status, '')) NOT IN (
         'pending', 'pending_approval', 'needs_approval', 'queued', 'approved',
         'processing', 'broadcasting', 'broadcasted', 'ambiguous_broadcast',
         'confirmed', 'completed'
       )
       OR v_withdrawal.usd_equivalent IS NULL
       OR v_withdrawal.usd_equivalent <= 0
       OR pg_catalog.round(v_withdrawal.usd_equivalent, 2) IS DISTINCT FROM pg_catalog.round(p_usd_amount, 2) THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_OPERATION_VALUE_MISMATCH' USING ERRCODE = 'P0001';
    END IF;

    IF p_usd_amount > v_settings.max_single_withdrawal_usd THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_MAX_SINGLE_LIMIT_EXCEEDED' USING ERRCODE = '22023';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.withdrawals w
      WHERE w.user_id = p_initiator_user_id
        AND w.id <> v_withdrawal_id
        AND w.created_at >= pg_catalog.clock_timestamp() - interval '24 hours'
        AND pg_catalog.lower(COALESCE(w.status, '')) IN (
          'pending', 'pending_approval', 'needs_approval', 'queued', 'approved',
          'processing', 'broadcasting', 'broadcasted', 'ambiguous_broadcast',
          'confirmed', 'completed'
        )
        AND (w.usd_equivalent IS NULL OR w.usd_equivalent <= 0)
    ) THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_DAILY_HISTORY_UNVERIFIABLE' USING ERRCODE = 'P0001';
    END IF;

    SELECT COALESCE(pg_catalog.sum(w.usd_equivalent), 0)
      INTO v_daily_total
    FROM public.withdrawals w
    WHERE w.user_id = p_initiator_user_id
      AND w.id <> v_withdrawal_id
      AND w.created_at >= pg_catalog.clock_timestamp() - interval '24 hours'
      AND pg_catalog.lower(COALESCE(w.status, '')) IN (
        'pending', 'pending_approval', 'needs_approval', 'queued', 'approved',
        'processing', 'broadcasting', 'broadcasted', 'ambiguous_broadcast',
        'confirmed', 'completed'
      );
    IF v_daily_total + p_usd_amount > v_settings.daily_withdrawal_limit_usd THEN
      RAISE EXCEPTION 'CUSTODY_WITHDRAWAL_POLICY_DAILY_LIMIT_EXCEEDED' USING ERRCODE = '22023';
    END IF;

    v_dual_threshold := v_settings.withdrawal_approval_threshold_usd;
    v_policy_snapshot := pg_catalog.jsonb_build_object(
      'maxSingleWithdrawalUsd', v_settings.max_single_withdrawal_usd,
      'dailyWithdrawalLimitUsd', v_settings.daily_withdrawal_limit_usd,
      'rolling24hBeforeUsd', v_daily_total,
      'withdrawalUsd', p_usd_amount,
      'withdrawalsEnabled', v_settings.withdrawals_enabled,
      'globalKillSwitchActive', v_settings.global_kill_switch_active,
      'preventWithdrawals', v_prevent_withdrawals,
      'emergencyMode', v_emergency_mode,
      'verifiedAt', pg_catalog.to_char(pg_catalog.clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    );
  ELSE
    SELECT COALESCE(ps.withdrawal_approval_threshold_usd, 2000.00)
      INTO v_dual_threshold
    FROM public.platform_settings ps
    WHERE ps.id = 1
    FOR SHARE;
    IF NOT FOUND OR v_dual_threshold IS NULL OR v_dual_threshold <= 0 THEN
      RAISE EXCEPTION 'CUSTODY_APPROVAL_THRESHOLD_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_usd_amount IS NULL OR p_usd_amount <= 0 OR p_usd_amount >= v_dual_threshold THEN
    v_required := 2;
  ELSE
    v_required := 1;
  END IF;

  FOR v_rec IN
    SELECT a.*
    FROM public.custody_operation_approvals a
    WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
      AND a.operation_type = p_operation_type
      AND pg_catalog.lower(a.intent_digest) = pg_catalog.lower(pg_catalog.btrim(p_intent_digest))
      AND pg_catalog.upper(a.asset_code) = pg_catalog.upper(pg_catalog.btrim(p_asset_code))
      AND pg_catalog.upper(a.network_code) = v_norm_net
      AND COALESCE(pg_catalog.lower(pg_catalog.btrim(a.token_contract)), '') = COALESCE(pg_catalog.lower(pg_catalog.btrim(p_token_contract)), '')
      AND (
        (v_is_evm AND pg_catalog.lower(a.source_address) = pg_catalog.lower(pg_catalog.btrim(p_source_address)))
        OR (NOT v_is_evm AND a.source_address = pg_catalog.btrim(p_source_address))
      )
      AND (
        (v_is_evm AND pg_catalog.lower(a.destination_address) = pg_catalog.lower(pg_catalog.btrim(p_destination_address)))
        OR (NOT v_is_evm AND a.destination_address = pg_catalog.btrim(p_destination_address))
      )
      AND a.amount_base_units = pg_catalog.btrim(p_amount_base_units)
      AND a.max_fee_base_units = pg_catalog.btrim(p_max_fee_base_units)
      AND (p_initiator_user_id IS NULL OR a.approver_user_id <> p_initiator_user_id)
      AND (a.initiator_user_id IS NULL OR a.approver_user_id <> a.initiator_user_id)
      AND a.revoked_at IS NULL
      AND a.consumed_at IS NULL
      AND a.expires_at > pg_catalog.clock_timestamp()
      AND a.aal2_verified_at >= pg_catalog.clock_timestamp() - interval '12 hours'
      AND a.aal2_verified_at <= pg_catalog.clock_timestamp() + interval '5 seconds'
      AND NOT EXISTS (
        SELECT 1
        FROM public.support_admin_grants AS support_grant
        WHERE support_grant.user_id = a.approver_user_id
          AND support_grant.is_enabled IS TRUE
      )
      AND public.is_active_full_admin_actor(a.approver_user_id)
    ORDER BY a.approved_at ASC
    FOR UPDATE OF a
  LOOP
    EXIT WHEN v_matched >= v_required;

    UPDATE public.custody_operation_approvals
    SET consumed_at = pg_catalog.clock_timestamp(),
        consumed_by_attestation_id = pg_catalog.btrim(p_attestation_id)
    WHERE id = v_rec.id;

    v_claims := v_claims || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'approverId', v_rec.approver_user_id::text,
        'role', v_rec.approver_role,
        'approvalRecordId', v_rec.id::text,
        'aal2SessionVerifiedAtIso', pg_catalog.to_char(v_rec.aal2_verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'approvalDigest', v_rec.approval_digest
      )
    );
    v_matched := v_matched + 1;
  END LOOP;

  IF v_matched < v_required THEN
    RAISE EXCEPTION 'POLICY_ATTESTOR_AUTHORITATIVE_APPROVALS_INSUFFICIENT:required_%_matched_%', v_required, v_matched
      USING ERRCODE = 'P0001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'approvalsRequired', v_required,
    'approvedBy', v_claims,
    'withdrawalPolicySnapshot', v_policy_snapshot
  );
END
$$;

REVOKE ALL ON FUNCTION public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_authoritative_custody_approvals(
  text, text, text, text, uuid, text, text, text, text, text, text, text, numeric
) TO service_role;
