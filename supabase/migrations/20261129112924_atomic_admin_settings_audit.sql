-- Step 85 follow-up: settings mutations and audit rows share one transaction.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.app_settings') IS NULL
     OR to_regclass('public.platform_settings') IS NULL
     OR to_regclass('public.admin_audit_logs') IS NULL
     OR to_regprocedure('public.is_active_admin_identity(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Required settings/audit/admin identity schema is missing.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.platform_settings WHERE id=1) THEN
    RAISE EXCEPTION 'platform_settings.id=1 is missing; refusing to create a new row with defaults that could alter withdrawal controls.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_update_app_settings_atomic(
  p_admin_id uuid,
  p_platform_fee_percent numeric,
  p_escrow_fee_percent numeric,
  p_min_trade_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_rows integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE='42501';
  END IF;
  IF p_admin_id IS NULL OR NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A full active administrator is required.' USING ERRCODE='42501';
  END IF;
  IF p_platform_fee_percent IS NULL OR p_platform_fee_percent < 0 OR p_platform_fee_percent > 10
     OR p_escrow_fee_percent IS NULL OR p_escrow_fee_percent < 0 OR p_escrow_fee_percent > 10
     OR p_min_trade_amount IS NULL OR p_min_trade_amount <= 0 OR p_min_trade_amount > 1000000 THEN
    RAISE EXCEPTION 'Invalid marketplace settings values.' USING ERRCODE='22023';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(email), '') INTO v_email
    FROM auth.users WHERE id=p_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator Auth user not found.' USING ERRCODE='42501';
  END IF;

  INSERT INTO public.app_settings(key,value,updated_at)
  VALUES
    ('platform_fee_percent',p_platform_fee_percent::text,v_now),
    ('escrow_fee_percent',p_escrow_fee_percent::text,v_now),
    ('min_trade_amount',p_min_trade_amount::text,v_now)
  ON CONFLICT (key) DO UPDATE
    SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at;

  INSERT INTO public.admin_audit_logs (
    admin_id,admin_email,action,target_id,details,created_at
  ) VALUES (
    p_admin_id,v_email,'UPDATE_APP_SETTINGS','app_settings',
    pg_catalog.jsonb_build_object(
      'platform_fee_percent',p_platform_fee_percent,
      'escrow_fee_percent',p_escrow_fee_percent,
      'min_trade_amount',p_min_trade_amount
    ),v_now
  );

  RETURN pg_catalog.jsonb_build_object('success',true,'audit_logged',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_withdrawal_governance_atomic(
  p_admin_id uuid,
  p_max_single_withdrawal_usd numeric,
  p_approval_threshold_usd numeric,
  p_daily_withdrawal_limit_usd numeric,
  p_password_change_withdrawal_hold_hours numeric,
  p_withdrawal_fee_multiplier numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_rows integer;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required.' USING ERRCODE='42501';
  END IF;
  IF p_admin_id IS NULL OR NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A full active administrator is required.' USING ERRCODE='42501';
  END IF;
  IF p_max_single_withdrawal_usd IS NULL OR p_max_single_withdrawal_usd <= 0
     OR p_approval_threshold_usd IS NULL OR p_approval_threshold_usd <= 0
     OR p_daily_withdrawal_limit_usd IS NULL OR p_daily_withdrawal_limit_usd <= 0
     OR p_password_change_withdrawal_hold_hours IS NULL
     OR p_password_change_withdrawal_hold_hours < 0
     OR p_password_change_withdrawal_hold_hours > 168
     OR p_withdrawal_fee_multiplier IS NULL
     OR p_withdrawal_fee_multiplier < 1
     OR p_withdrawal_fee_multiplier > 10
     OR p_approval_threshold_usd > p_max_single_withdrawal_usd
     OR p_daily_withdrawal_limit_usd < p_max_single_withdrawal_usd THEN
    RAISE EXCEPTION 'Invalid withdrawal governance settings.' USING ERRCODE='22023';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(email), '') INTO v_email
    FROM auth.users WHERE id=p_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator Auth user not found.' USING ERRCODE='42501';
  END IF;

  UPDATE public.platform_settings
     SET max_single_withdrawal_usd=p_max_single_withdrawal_usd,
         withdrawal_approval_threshold_usd=p_approval_threshold_usd,
         daily_withdrawal_limit_usd=p_daily_withdrawal_limit_usd,
         password_change_withdrawal_hold_hours=p_password_change_withdrawal_hold_hours,
         withdrawal_fee_multiplier=p_withdrawal_fee_multiplier,
         updated_at=v_now
   WHERE id=1;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Withdrawal governance settings row was not updated exactly once.' USING ERRCODE='40001';
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id,admin_email,action,target_id,details,created_at
  ) VALUES (
    p_admin_id,v_email,'UPDATE_WITHDRAWAL_GOVERNANCE','platform_settings_1',
    pg_catalog.jsonb_build_object(
      'max_single_withdrawal_usd',p_max_single_withdrawal_usd,
      'withdrawal_approval_threshold_usd',p_approval_threshold_usd,
      'daily_withdrawal_limit_usd',p_daily_withdrawal_limit_usd,
      'password_change_withdrawal_hold_hours',p_password_change_withdrawal_hold_hours,
      'withdrawal_fee_multiplier',p_withdrawal_fee_multiplier,
      'withdrawals_enabled_preserved',true,
      'global_kill_switch_preserved',true
    ),v_now
  );

  RETURN pg_catalog.jsonb_build_object('success',true,'audit_logged',true);
END;
$function$;

ALTER FUNCTION public.admin_update_app_settings_atomic(uuid,numeric,numeric,numeric) OWNER TO postgres;
ALTER FUNCTION public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.admin_update_app_settings_atomic(uuid,numeric,numeric,numeric)
  FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_app_settings_atomic(uuid,numeric,numeric,numeric) TO service_role,postgres;
GRANT EXECUTE ON FUNCTION public.admin_update_withdrawal_governance_atomic(uuid,numeric,numeric,numeric,numeric,numeric) TO service_role,postgres;

COMMIT;
