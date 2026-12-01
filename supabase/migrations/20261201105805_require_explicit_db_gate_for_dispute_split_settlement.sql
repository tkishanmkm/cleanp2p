BEGIN;
INSERT INTO public.system_settings (key, value, updated_at)
VALUES ('admin_dispute_split_settlement_enabled', 'false'::jsonb, pg_catalog.clock_timestamp())
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.admin_settle_support_dispute_split_atomic(p_superadmin_id uuid, p_recommendation_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_reason text := pg_catalog.btrim(coalesce(p_reason,''));
  v_recommendation public.support_admin_dispute_recommendations%ROWTYPE;
  v_dispute public.disputes%ROWTYPE;
  v_trade public.trades%ROWTYPE;
  v_admin_email text;
  v_buyer_percent numeric(5,2);
  v_seller_percent numeric(5,2);
  v_principal numeric(28,8);
  v_fee numeric(28,8);
  v_total_escrow numeric(28,8);
  v_buyer_credit numeric(28,8);
  v_seller_credit numeric(28,8);
  v_platform_fee numeric(28,8);
  v_seller_balance numeric(28,8);
  v_seller_escrow numeric(28,8);
  v_buyer_balance numeric(28,8);
  v_seller_balance_after numeric(28,8);
  v_seller_escrow_after numeric(28,8);
  v_buyer_balance_after numeric(28,8);
  v_existing_amount numeric(36,18);
  v_existing_platform_amount numeric(36,18);
  v_seller_key text;
  v_buyer_key text;
  v_platform_key text;
  v_is_paid boolean := false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend execution required.' USING ERRCODE = '42501';
  END IF;
  IF p_superadmin_id IS NULL OR p_recommendation_id IS NULL
     OR pg_catalog.length(v_reason) < 10 OR pg_catalog.length(v_reason) > 2000 THEN
    RAISE EXCEPTION 'A Superadmin, approved recommendation, and 10-2000 character settlement reason are required.'
      USING ERRCODE = '22023';
  END IF;
  IF NOT public.is_active_superadmin_identity(p_superadmin_id) THEN
    RAISE EXCEPTION 'An active Superadmin identity is required.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.system_settings ss
     WHERE ss.key = 'admin_dispute_split_settlement_enabled'
       AND ss.value = 'true'::jsonb
  ) THEN
    RAISE EXCEPTION 'Atomic dispute split settlement is disabled pending verified accounting tests.'
      USING ERRCODE = '55000', DETAIL = 'DISPUTE_SPLIT_SETTLEMENT_NOT_VERIFIED';
  END IF;

  SELECT r.* INTO v_recommendation
    FROM public.support_admin_dispute_recommendations r
   WHERE r.id = p_recommendation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approved Support Admin recommendation not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_recommendation.status NOT IN ('approved_pending_settlement','settled') THEN
    RAISE EXCEPTION 'Only an approved final split can be settled.' USING ERRCODE = '55000';
  END IF;

  v_buyer_percent := v_recommendation.buyer_percent;
  v_seller_percent := v_recommendation.seller_percent;
  v_seller_key := 'trade_dispute_split_seller:' || v_recommendation.trade_id::text;
  v_buyer_key := 'trade_dispute_split_buyer:' || v_recommendation.trade_id::text;
  v_platform_key := 'pf_p2pfee_split_' || v_recommendation.trade_id::text;

  SELECT d.* INTO v_dispute
    FROM public.disputes d
   WHERE d.id = v_recommendation.dispute_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dispute not found.' USING ERRCODE = 'P0002';
  END IF;

  SELECT t.* INTO v_trade
    FROM public.trades t
   WHERE t.id = v_recommendation.trade_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_trade.id IS DISTINCT FROM v_dispute.trade_id
     OR v_trade.id IS DISTINCT FROM v_recommendation.trade_id THEN
    RAISE EXCEPTION 'Recommendation, dispute and trade identities do not match.'
      USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_IDENTITY_MISMATCH';
  END IF;

  IF v_trade.seller_id::text = v_trade.buyer_id::text
     OR v_trade.crypto IS NULL
     OR v_trade.crypto <> pg_catalog.upper(pg_catalog.btrim(v_trade.crypto))
     OR v_trade.crypto NOT IN ('USDT','BTC','ETH','LTC')
     OR v_trade.asset IS DISTINCT FROM v_trade.crypto
     OR v_trade.asset_code IS DISTINCT FROM v_trade.crypto
     OR v_trade.crypto_currency IS DISTINCT FROM v_trade.crypto
     OR v_trade.crypto_amount IS NULL OR v_trade.crypto_amount <= 0
     OR v_trade.crypto_amount::text IN ('NaN','Infinity','-Infinity')
     OR coalesce(v_trade.escrow_fee,0) < 0
     OR coalesce(v_trade.escrow_fee,0)::text IN ('NaN','Infinity','-Infinity') THEN
    RAISE EXCEPTION 'Trade asset or escrow identity is inconsistent; manual reconciliation required.'
      USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_TRADE_IDENTITY_MISMATCH';
  END IF;

  v_principal := v_trade.crypto_amount::numeric(28,8);
  v_fee := coalesce(v_trade.escrow_fee,0)::numeric(28,8);
  v_total_escrow := (v_principal + v_fee)::numeric(28,8);
  v_buyer_credit := pg_catalog.round(v_principal * v_buyer_percent / 100, 8)::numeric(28,8);
  v_seller_credit := (v_principal - v_buyer_credit
    + v_fee - pg_catalog.round(v_fee * v_buyer_percent / 100, 8))::numeric(28,8);
  v_platform_fee := pg_catalog.round(v_fee * v_buyer_percent / 100, 8)::numeric(28,8);

  IF v_total_escrow <= 0 OR v_total_escrow::text IN ('NaN','Infinity','-Infinity')
     OR v_buyer_credit < 0 OR v_seller_credit < 0 OR v_platform_fee < 0
     OR (v_buyer_credit + v_seller_credit + v_platform_fee) <> v_total_escrow THEN
    RAISE EXCEPTION 'Split amounts do not exactly reconcile to escrow; manual reconciliation required.'
      USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_AMOUNT_RECONCILIATION_FAILED';
  END IF;

  -- Verified replay: both participant ledgers and any platform fee receipt must
  -- exactly match the approved split before an idempotent success is returned.
  IF v_recommendation.status = 'settled' THEN
    IF pg_catalog.lower(coalesce(v_trade.status::text,'')) <> 'cancelled'
       OR pg_catalog.upper(coalesce(v_trade.escrow_status,'')) <> 'CANCELLED'
       OR pg_catalog.lower(coalesce(v_dispute.status::text,'')) <> 'resolved' THEN
      RAISE EXCEPTION 'Settled recommendation has inconsistent trade/dispute terminal state.'
        USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_TERMINAL_STATE_MISMATCH';
    END IF;
    SELECT le.amount INTO v_existing_amount FROM public.ledger_entries le
     WHERE le.idempotency_key = v_seller_key AND le.user_id::text = v_trade.seller_id::text
       AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto;
    IF NOT FOUND OR v_existing_amount IS DISTINCT FROM v_seller_credit THEN
      RAISE EXCEPTION 'Seller split ledger entry is missing or inconsistent.' USING ERRCODE = 'P0001';
    END IF;
    SELECT le.amount INTO v_existing_amount FROM public.ledger_entries le
     WHERE le.idempotency_key = v_buyer_key AND le.user_id::text = v_trade.buyer_id::text
       AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto;
    IF NOT FOUND OR v_existing_amount IS DISTINCT FROM v_buyer_credit THEN
      RAISE EXCEPTION 'Buyer split ledger entry is missing or inconsistent.' USING ERRCODE = 'P0001';
    END IF;
    IF v_platform_fee > 0 THEN
      SELECT pe.amount INTO v_existing_platform_amount FROM public.platform_ledger_entries pe
       WHERE pe.idempotency_key = v_platform_key
         AND pe.entry_type = 'trade_fee_collected'
         AND pe.asset_code = v_trade.crypto
         AND pe.direction = 'CREDIT';
      IF NOT FOUND OR v_existing_platform_amount IS DISTINCT FROM v_platform_fee THEN
        RAISE EXCEPTION 'Platform split-fee receipt is missing or inconsistent.' USING ERRCODE = 'P0001';
      END IF;
    ELSIF EXISTS (SELECT 1 FROM public.platform_ledger_entries pe WHERE pe.idempotency_key = v_platform_key) THEN
      RAISE EXCEPTION 'Unexpected platform fee receipt exists for a zero-fee split.' USING ERRCODE = 'P0001';
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'success', true, 'idempotent', true, 'status', 'settled',
      'trade_id', v_trade.id, 'dispute_id', v_dispute.id,
      'buyer_percent', v_buyer_percent, 'seller_percent', v_seller_percent,
      'buyer_amount', v_buyer_credit, 'seller_amount', v_seller_credit,
      'platform_fee', v_platform_fee, 'audit_logged', true
    );
  END IF;

  IF pg_catalog.lower(coalesce(v_dispute.status::text,'')) <> 'open'
     OR NOT (
       pg_catalog.lower(coalesce(v_trade.status::text,'')) IN ('disputed','dispute')
       OR pg_catalog.lower(coalesce(v_trade.escrow_status,'')) = 'disputed'
       OR coalesce(v_trade.is_disputed,false)
     ) THEN
    RAISE EXCEPTION 'Only an active disputed trade can be settled.' USING ERRCODE = '55000';
  END IF;

  v_is_paid := (v_trade.paid_at IS NOT NULL)
    OR (v_trade.marked_paid_at IS NOT NULL)
    OR pg_catalog.lower(coalesce(v_trade.escrow_status,'')) = 'paid'
    OR pg_catalog.lower(coalesce(v_trade.status::text,'')) IN ('paid','buyer_marked_paid','payment_sent','disputed','dispute');
  IF NOT v_is_paid THEN
    RAISE EXCEPTION 'A disputed trade must have a verified paid state before settlement.' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ledger_entries le
     WHERE le.idempotency_key IN (
       'trade_release_seller:' || v_trade.id::text,
       'trade_release_buyer:' || v_trade.id::text,
       'trade_cancel_refund:' || v_trade.id::text,
       'trade_exp:' || v_trade.id::text
     )
  ) OR EXISTS (
    SELECT 1 FROM public.platform_ledger_entries pe
     WHERE pe.idempotency_key IN ('pf_p2pfee_' || v_trade.id::text)
  ) THEN
    RAISE EXCEPTION 'A legacy release/refund receipt exists; manual reconciliation required.'
      USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_LEGACY_SETTLEMENT_EXISTS';
  END IF;

  -- The approved percentages apply to principal. The platform fee follows the
  -- buyer award percentage; the seller receives the remaining principal and fee.
  INSERT INTO public.wallet_assets (user_id, asset_symbol, balance, in_escrow, created_at, updated_at)
  VALUES (v_trade.buyer_id::uuid, v_trade.crypto, 0, 0, v_now, v_now)
  ON CONFLICT (user_id, asset_symbol) DO NOTHING;

  -- Lock both participant wallets in stable UUID order to avoid cross-trade deadlocks.
  PERFORM 1 FROM public.wallet_assets wa
   WHERE wa.user_id IN (v_trade.seller_id::uuid, v_trade.buyer_id::uuid)
     AND wa.asset_symbol = v_trade.crypto
   ORDER BY wa.user_id
   FOR UPDATE;

  SELECT wa.balance, wa.in_escrow INTO v_seller_balance, v_seller_escrow
    FROM public.wallet_assets wa
   WHERE wa.user_id = v_trade.seller_id::uuid AND wa.asset_symbol = v_trade.crypto;
  IF NOT FOUND OR v_seller_balance IS NULL OR v_seller_escrow IS NULL
     OR v_seller_balance < 0 OR v_seller_escrow < v_total_escrow THEN
    RAISE EXCEPTION 'Seller escrow wallet is missing, corrupt, or insufficient for the approved split.'
      USING ERRCODE = 'P0001', DETAIL = 'DISPUTE_SPLIT_SELLER_ESCROW_INSUFFICIENT';
  END IF;

  SELECT wa.balance INTO v_buyer_balance
    FROM public.wallet_assets wa
   WHERE wa.user_id = v_trade.buyer_id::uuid AND wa.asset_symbol = v_trade.crypto;
  IF NOT FOUND OR v_buyer_balance IS NULL OR v_buyer_balance < 0 THEN
    RAISE EXCEPTION 'Buyer wallet is missing or corrupt.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.wallet_assets
     SET balance = balance + v_seller_credit,
         in_escrow = in_escrow - v_total_escrow,
         updated_at = v_now
   WHERE user_id = v_trade.seller_id::uuid
     AND asset_symbol = v_trade.crypto
     AND in_escrow >= v_total_escrow
   RETURNING balance, in_escrow INTO v_seller_balance_after, v_seller_escrow_after;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seller escrow liability could not be released atomically.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.wallet_assets
     SET balance = balance + v_buyer_credit,
         updated_at = v_now
   WHERE user_id = v_trade.buyer_id::uuid
     AND asset_symbol = v_trade.crypto
   RETURNING balance INTO v_buyer_balance_after;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Buyer wallet balance could not be credited atomically.' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.ledger_entries (
    user_id, crypto, asset, amount, type, reference_id, balance_after,
    metadata, status, idempotency_key
  ) VALUES (
    v_trade.seller_id::uuid, v_trade.crypto, v_trade.crypto, v_seller_credit,
    'transfer', v_seller_key, v_seller_balance_after,
    public.attach_ledger_audit_context(
      pg_catalog.jsonb_build_object(
        'action','p2p_dispute_split_seller_credit','trade_id',v_trade.id,
        'buyer_percent',v_buyer_percent,'seller_percent',v_seller_percent,
        'principal_credit',v_principal-v_buyer_credit,
        'fee_returned',v_fee-v_platform_fee
      ),
      'admin',p_superadmin_id::text,'p2p_dispute_split',
      v_reason,'trades',v_trade.id::text,v_seller_key
    ),
    'completed',v_seller_key
  );

  INSERT INTO public.ledger_entries (
    user_id, crypto, asset, amount, type, reference_id, balance_after,
    metadata, status, idempotency_key
  ) VALUES (
    v_trade.buyer_id::uuid, v_trade.crypto, v_trade.crypto, v_buyer_credit,
    'transfer', v_buyer_key, v_buyer_balance_after,
    public.attach_ledger_audit_context(
      pg_catalog.jsonb_build_object(
        'action','p2p_dispute_split_buyer_credit','trade_id',v_trade.id,
        'buyer_percent',v_buyer_percent,'seller_percent',v_seller_percent,
        'principal_credit',v_buyer_credit
      ),
      'admin',p_superadmin_id::text,'p2p_dispute_split',
      v_reason,'trades',v_trade.id::text,v_buyer_key
    ),
    'completed',v_buyer_key
  );

  IF v_platform_fee > 0 THEN
    PERFORM public.record_platform_ledger_entry(
      p_entry_type := 'trade_fee_collected',
      p_asset_code := v_trade.crypto,
      p_amount := v_platform_fee,
      p_direction := 'CREDIT',
      p_related_user_id := v_trade.seller_id::uuid,
      p_ref_table := 'trades',
      p_ref_id := v_trade.id::text,
      p_network_code := NULL,
      p_tx_hash := NULL,
      p_idempotency_key := v_platform_key,
      p_metadata := pg_catalog.jsonb_build_object(
        'settlement','dispute_split',
        'trade_id',v_trade.id,
        'dispute_id',v_dispute.id,
        'recommendation_id',v_recommendation.id,
        'buyer_percent',v_buyer_percent,
        'seller_percent',v_seller_percent,
        'fee_total',v_fee,
        'platform_fee_collected',v_platform_fee,
        'fee_returned_to_seller',v_fee-v_platform_fee
      )
    );
  END IF;

  UPDATE public.trades
     SET status = 'cancelled',
         escrow_status = 'CANCELLED',
         is_disputed = false,
         cancelled_at = v_now,
         resolved_at = v_now,
         resolved_by = p_superadmin_id,
         cancellation_reason = 'Superadmin dispute split: ' || v_reason,
         updated_at = v_now
   WHERE id = v_trade.id;

  UPDATE public.disputes
     SET status = 'resolved',
         resolution = 'Superadmin split settlement',
         resolution_reason = v_reason,
         resolution_note = pg_catalog.format(
           'Buyer %s%%; Seller %s%%. Buyer credited %s %s; Seller credited %s %s.',
           v_buyer_percent, v_seller_percent, v_buyer_credit, v_trade.crypto,
           v_seller_credit, v_trade.crypto
         ),
         winner_id = NULL,
         resolved_by = p_superadmin_id,
         resolved_by_admin_id = p_superadmin_id,
         resolved_at = v_now,
         updated_at = v_now
   WHERE id = v_dispute.id;

  UPDATE public.support_admin_dispute_recommendations
     SET status = 'settled', updated_at = v_now
   WHERE id = v_recommendation.id AND status = 'approved_pending_settlement';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approved recommendation could not be finalized.' USING ERRCODE = 'P0001';
  END IF;

  SELECT nullif(pg_catalog.btrim(u.email),'') INTO v_admin_email
    FROM auth.users u WHERE u.id = p_superadmin_id;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, target_user_id, details, created_at
  ) VALUES (
    p_superadmin_id, v_admin_email, 'SUPERADMIN_SETTLE_DISPUTE_SPLIT',
    v_trade.id::text, NULL,
    pg_catalog.jsonb_build_object(
      'dispute_id',v_dispute.id,
      'recommendation_id',v_recommendation.id,
      'support_admin_id',v_recommendation.support_admin_id,
      'buyer_percent',v_buyer_percent,
      'seller_percent',v_seller_percent,
      'buyer_amount',v_buyer_credit,
      'seller_amount',v_seller_credit,
      'platform_fee',v_platform_fee,
      'fee_returned_to_seller',v_fee-v_platform_fee,
      'asset',v_trade.crypto,
      'reason',v_reason,
      'trade_status','cancelled',
      'settled_at',v_now
    ), v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'success',true,'idempotent',false,'status','settled',
    'trade_id',v_trade.id,'dispute_id',v_dispute.id,
    'buyer_percent',v_buyer_percent,'seller_percent',v_seller_percent,
    'buyer_amount',v_buyer_credit,'seller_amount',v_seller_credit,
    'platform_fee',v_platform_fee,'fee_returned_to_seller',v_fee-v_platform_fee,
    'audit_logged',true
  );
END;
$function$
;

REVOKE ALL ON FUNCTION public.admin_settle_support_dispute_split_atomic(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_settle_support_dispute_split_atomic(uuid,uuid,text) TO service_role;
ALTER FUNCTION public.admin_settle_support_dispute_split_atomic(uuid,uuid,text) OWNER TO postgres;
COMMIT;
