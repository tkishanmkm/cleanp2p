-- Require a currently active, unrestricted administrator identity at the database boundary.
-- Preserve the existing SECURITY DEFINER ownership and postgres-only helper ACL.
CREATE OR REPLACE FUNCTION public.is_active_admin_identity(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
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
          OR lower(coalesce(u.raw_app_meta_data->>'role', '')) = 'admin'
          OR lower(coalesce(u.raw_app_meta_data->>'is_admin', 'false')) IN ('true', '1')
          OR EXISTS (
            SELECT 1
            FROM public.app_admins a
            WHERE a.user_id = p_user_id
          )
        )
    )
  END;
$function$;

REVOKE ALL ON FUNCTION public.is_active_admin_identity(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_admin_identity(uuid) TO postgres;

-- Keep withdrawal approval available only to the trusted server role, but independently
-- reject stale, suspended, restricted, frozen, or otherwise inactive admin identities.
CREATE OR REPLACE FUNCTION public.approve_withdrawal(
  p_withdrawal_id uuid,
  p_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_legacy public.withdrawals%ROWTYPE;
  v_onchain public.onchain_withdrawals%ROWTYPE;
  v_admin_email text;
  v_rows integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to approve withdrawals'
      USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Withdrawal and administrator identifiers are required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A full active administrator is required to approve withdrawals'
      USING ERRCODE = '42501';
  END IF;

  SELECT nullif(pg_catalog.btrim(u.email), '')
    INTO v_admin_email
    FROM auth.users u
   WHERE u.id = p_admin_id;

  SELECT * INTO v_legacy
    FROM public.withdrawals
   WHERE id = p_withdrawal_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal mirror not found';
  END IF;

  SELECT * INTO v_onchain
    FROM public.onchain_withdrawals
   WHERE id = p_withdrawal_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal not found';
  END IF;

  IF lower(v_legacy.status) = 'queued' AND v_onchain.status = 'PENDING' THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', true, 'idempotent', true,
      'withdrawal_id', p_withdrawal_id, 'status', 'QUEUED'
    );
  END IF;

  IF lower(v_legacy.status) NOT IN ('pending_approval', 'pending')
     OR v_onchain.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'Withdrawal is not awaiting approval';
  END IF;

  UPDATE public.onchain_withdrawals
     SET status = 'PENDING', approved_by = p_admin_id,
         approved_at = pg_catalog.clock_timestamp(),
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = p_withdrawal_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Canonical withdrawal approval update failed'; END IF;

  UPDATE public.withdrawals
     SET status = 'QUEUED', updated_at = pg_catalog.clock_timestamp()
   WHERE id = p_withdrawal_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Withdrawal mirror approval update failed'; END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, details, created_at
  ) VALUES (
    p_admin_id, v_admin_email, 'ADMIN_APPROVED_WITHDRAWAL',
    pg_catalog.jsonb_build_object(
      'withdrawal_id', p_withdrawal_id,
      'amount', v_legacy.amount,
      'asset', v_legacy.asset_symbol,
      'network', v_legacy.network
    ),
    pg_catalog.now()
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true, 'withdrawal_id', p_withdrawal_id,
    'status', 'QUEUED', 'message', 'Withdrawal approved and queued for broadcast'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_withdrawal(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_withdrawal(uuid, uuid) TO service_role, postgres;

-- Apply the identical active-admin check to the atomic rejection/refund procedure.
CREATE OR REPLACE FUNCTION public.reject_withdrawal_pending_approval(
  p_withdrawal_id uuid,
  p_admin_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_legacy public.withdrawals%ROWTYPE;
  v_onchain public.onchain_withdrawals%ROWTYPE;
  v_admin_email text;
  v_fee numeric(36,18);
  v_total numeric(36,18);
  v_balance numeric(36,18);
  v_locked numeric(36,18);
  v_reason text := pg_catalog.left(
    coalesce(nullif(pg_catalog.btrim(p_reason), ''), 'Rejected by administrator'),
    1000
  );
  v_rows integer;
  v_refund_recorded boolean := false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to reject withdrawals'
      USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Withdrawal and administrator identifiers are required'
      USING ERRCODE = '22023';
  END IF;

  IF NOT public.is_active_admin_identity(p_admin_id) THEN
    RAISE EXCEPTION 'A full active administrator is required to reject withdrawals'
      USING ERRCODE = '42501';
  END IF;

  SELECT nullif(pg_catalog.btrim(u.email), '')
    INTO v_admin_email
    FROM auth.users u
   WHERE u.id = p_admin_id;

  SELECT * INTO v_legacy
    FROM public.withdrawals
   WHERE id = p_withdrawal_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Withdrawal mirror not found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_onchain
    FROM public.onchain_withdrawals
   WHERE id = p_withdrawal_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Canonical on-chain withdrawal not found'
      USING ERRCODE = 'P0002';
  END IF;

  IF lower(coalesce(v_legacy.status, '')) = 'rejected'
     AND v_onchain.status = 'FAILED'
     AND nullif(pg_catalog.btrim(coalesce(v_onchain.tx_hash, '')), '') IS NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ledger_entries le
       WHERE le.reference_id = p_withdrawal_id::text
         AND le.type = 'withdrawal'
         AND (
           le.idempotency_key = 'wreject_' || p_withdrawal_id::text
           OR le.metadata->>'event' = 'withdrawal_admin_rejected'
         )
    ) INTO v_refund_recorded;

    IF NOT v_refund_recorded THEN
      RAISE EXCEPTION 'Rejected withdrawal is missing its refund ledger entry; reconciliation is required';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'success', true, 'idempotent', true,
      'withdrawal_id', p_withdrawal_id, 'status', 'REJECTED'
    );
  END IF;

  IF lower(coalesce(v_legacy.status, '')) NOT IN ('pending_approval', 'queued', 'pending')
     OR v_onchain.status NOT IN ('PENDING_APPROVAL', 'PENDING')
     OR nullif(pg_catalog.btrim(coalesce(v_onchain.tx_hash, '')), '') IS NOT NULL THEN
    RAISE EXCEPTION 'Only a not-yet-broadcast pending withdrawal can be rejected; current states are % / %',
      v_legacy.status, v_onchain.status
      USING ERRCODE = '55000';
  END IF;

  v_fee := coalesce((v_onchain.metadata->>'fee')::numeric, v_onchain.fee, 0);
  v_total := v_onchain.amount + v_fee;
  IF v_onchain.amount IS NULL OR v_onchain.amount <= 0 OR v_fee < 0 OR v_total <= 0 THEN
    RAISE EXCEPTION 'Withdrawal principal or fee is invalid';
  END IF;

  IF v_onchain.metadata ? 'total_deducted'
     AND (v_onchain.metadata->>'total_deducted')::numeric IS DISTINCT FROM v_total THEN
    RAISE EXCEPTION 'Withdrawal total_deducted metadata mismatch';
  END IF;

  SELECT coalesce(a.balance, 0), coalesce(a.in_withdrawal, 0)
    INTO v_balance, v_locked
    FROM public.wallet_assets a
   WHERE a.user_id = v_onchain.user_id
     AND a.asset_symbol = v_onchain.asset_symbol
   FOR UPDATE;

  IF NOT FOUND OR v_locked < v_total THEN
    RAISE EXCEPTION 'Reserved withdrawal liability is missing or insufficient for administrative rejection';
  END IF;

  UPDATE public.wallet_assets
     SET balance = coalesce(balance, 0) + v_total,
         in_withdrawal = coalesce(in_withdrawal, 0) - v_total,
         updated_at = pg_catalog.clock_timestamp()
   WHERE user_id = v_onchain.user_id
     AND asset_symbol = v_onchain.asset_symbol
     AND coalesce(in_withdrawal, 0) >= v_total
  RETURNING balance, in_withdrawal INTO v_balance, v_locked;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'Could not atomically return the pending withdrawal reservation';
  END IF;

  UPDATE public.onchain_withdrawals
     SET status = 'FAILED',
         rejection_reason = v_reason,
         error_message = v_reason,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = p_withdrawal_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Canonical withdrawal rejection update failed'; END IF;

  UPDATE public.withdrawals
     SET status = 'rejected',
         rejected_reason = v_reason,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = p_withdrawal_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN RAISE EXCEPTION 'Withdrawal mirror rejection update failed'; END IF;

  INSERT INTO public.ledger_entries (
    user_id, crypto, amount, type, reference_id, balance_after,
    metadata, created_at, asset, chain, status, idempotency_key
  )
  VALUES (
    v_onchain.user_id, v_onchain.asset_symbol, v_total, 'withdrawal',
    p_withdrawal_id::text, v_balance,
    pg_catalog.jsonb_build_object(
      'event', 'withdrawal_admin_rejected',
      'withdrawal_id', p_withdrawal_id,
      'principal_refunded', v_onchain.amount,
      'fee_refunded', v_fee,
      'total_refunded', v_total,
      'reason', v_reason,
      'admin_id', p_admin_id,
      'actor_type', 'admin',
      'actor_id', p_admin_id::text,
      'reason_code', 'admin_withdrawal_rejected',
      'reference_type', 'onchain_withdrawals',
      'reference_id', p_withdrawal_id::text,
      'idempotency_key', 'wreject_' || p_withdrawal_id::text
    ),
    pg_catalog.now(), v_onchain.asset_symbol, v_onchain.network, 'rejected',
    'wreject_' || p_withdrawal_id::text
  )
  ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, details, created_at
  )
  VALUES (
    p_admin_id,
    v_admin_email,
    'ADMIN_REJECTED_WITHDRAWAL',
    pg_catalog.jsonb_build_object(
      'withdrawal_id', p_withdrawal_id,
      'user_id', v_onchain.user_id,
      'asset', v_onchain.asset_symbol,
      'network', v_onchain.network,
      'refunded_amount', v_total,
      'reason', v_reason
    ),
    pg_catalog.now()
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'withdrawal_id', p_withdrawal_id,
    'status', 'REJECTED',
    'refunded_amount', v_total
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_withdrawal_pending_approval(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_withdrawal_pending_approval(uuid, uuid, text) TO service_role, postgres;
