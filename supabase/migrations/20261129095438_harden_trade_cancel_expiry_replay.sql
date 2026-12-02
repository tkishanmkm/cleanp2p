-- Make cancellation, expiry and dispute replay prove the original refund/release ledger before returning success.
-- Retire the legacy resolver that still writes to the deprecated wallets table.
BEGIN;

DO $harden_cancel_expiry$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.cancel_p2p_trade(uuid,uuid,text)'::regprocedure)
    INTO v_definition;

  v_old := '    v_total_escrow := v_trade.crypto_amount + COALESCE(v_trade.escrow_fee, 0.0);';
  v_new := v_old || E'\n\n    IF v_trade.seller_id = v_trade.buyer_id\n       OR v_trade.crypto IS NULL\n       OR v_trade.crypto <> pg_catalog.upper(pg_catalog.btrim(v_trade.crypto))\n       OR v_trade.crypto NOT IN (''USDT'', ''BTC'', ''ETH'', ''LTC'')\n       OR v_trade.asset IS DISTINCT FROM v_trade.crypto\n       OR v_trade.asset_code IS DISTINCT FROM v_trade.crypto\n       OR v_trade.crypto_currency IS DISTINCT FROM v_trade.crypto\n       OR v_trade.crypto_amount IS NULL OR v_trade.crypto_amount <= 0\n       OR v_trade.crypto_amount::text IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR COALESCE(v_trade.escrow_fee, 0) < 0\n       OR COALESCE(v_trade.escrow_fee, 0)::text IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_total_escrow IS NULL OR v_total_escrow <= 0\n       OR v_total_escrow::text IN (''NaN'', ''Infinity'', ''-Infinity'') THEN\n        RAISE EXCEPTION ''Trade refund identity or amount is inconsistent; manual reconciliation required.''\n          USING ERRCODE = ''P0001'', DETAIL = ''TRADE_REFUND_IDENTITY_MISMATCH'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN RAISE EXCEPTION 'cancel_p2p_trade total escrow anchor missing'; END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    v_is_admin := public.is_active_admin_identity(v_effective_caller);';
  v_new := v_old || E'\n\n    IF v_is_paid AND NOT (v_is_admin AND v_is_disputed) THEN\n        RAISE EXCEPTION ''Paid trades can only be refunded through an active dispute resolution.''\n          USING ERRCODE = ''P0001'', DETAIL = ''PAID_TRADE_REFUND_REQUIRES_DISPUTE'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN RAISE EXCEPTION 'cancel_p2p_trade admin anchor missing'; END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    IF LOWER(COALESCE(v_trade.status::TEXT, '')) IN ('cancelled', 'expired') OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) IN ('cancelled', 'expired') THEN
        RETURN jsonb_build_object(
            'success', true,
            'trade_id', p_trade_id,
            'status', v_trade.status,
            'escrow_status', 'CANCELLED',
            'message', 'Already cancelled (idempotent success)'
        );
    END IF;$old$;
  v_new := $new$    IF LOWER(COALESCE(v_trade.status::TEXT, '')) IN ('cancelled', 'expired')
       OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) IN ('cancelled', 'expired') THEN
        IF LOWER(COALESCE(v_trade.status::TEXT, '')) IN ('completed', 'released')
           OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) IN ('completed', 'released') THEN
            RAISE EXCEPTION 'Trade terminal state is inconsistent; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'TRADE_REFUND_TERMINAL_STATE_MISMATCH';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.ledger_entries le
            WHERE le.user_id = v_trade.seller_id
              AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
              AND le.amount = v_total_escrow
              AND (
                (le.idempotency_key = 'trade_cancel_refund:' || p_trade_id::text
                 AND le.reference_id = 'trade_can:' || p_trade_id::text)
                OR le.reference_id = 'trade_expiry_refund:' || p_trade_id::text
                OR (le.idempotency_key = 'trade_exp:' || p_trade_id::text
                    AND le.reference_id = 'trade_exp:' || p_trade_id::text)
              )
        ) THEN
            RAISE EXCEPTION 'Terminal trade has no exact seller refund ledger; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'TRADE_REFUND_LEDGER_MISSING';
        END IF;
        RETURN jsonb_build_object(
            'success', true,
            'trade_id', p_trade_id,
            'status', v_trade.status,
            'escrow_status', v_trade.escrow_status,
            'message', 'Already refunded (verified idempotent success)'
        );
    END IF;$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN RAISE EXCEPTION 'cancel_p2p_trade terminal replay anchor missing'; END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_functiondef('public.expire_p2p_trade(uuid)'::regprocedure)
    INTO v_definition;

  v_old := $old$    IF LOWER(COALESCE(v_trade.status::TEXT, ''))
           IN ('expired', 'cancelled')
       OR LOWER(COALESCE(v_trade.escrow_status::TEXT, ''))
           IN ('expired', 'cancelled') THEN
        RETURN jsonb_build_object(
            'success', true,
            'trade_id', p_trade_id,
            'status', v_trade.status,
            'escrow_status', 'EXPIRED',
            'message', 'Already expired (idempotent success)'
        );
    END IF;$old$;
  v_new := $new$    IF LOWER(COALESCE(v_trade.status::TEXT, '')) = 'expired'
       OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) = 'expired' THEN
        IF LOWER(COALESCE(v_trade.status::TEXT, '')) NOT IN ('expired', 'cancelled')
           OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) NOT IN ('expired', 'cancelled') THEN
            RAISE EXCEPTION 'Expired trade state fields disagree; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'TRADE_EXPIRY_STATE_MISMATCH';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.ledger_entries le
            WHERE le.user_id = v_trade.seller_id
              AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
              AND le.amount = v_total_escrow
              AND (
                (le.idempotency_key = 'trade_exp:' || p_trade_id::text
                 AND le.reference_id = 'trade_exp:' || p_trade_id::text)
                OR le.reference_id = 'trade_expiry_refund:' || p_trade_id::text
              )
        ) THEN
            RAISE EXCEPTION 'Expired trade has no exact seller refund ledger; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'TRADE_EXPIRY_LEDGER_MISSING';
        END IF;
        RETURN jsonb_build_object(
            'success', true, 'trade_id', p_trade_id,
            'status', v_trade.status, 'escrow_status', v_trade.escrow_status,
            'message', 'Already expired (verified idempotent success)'
        );
    ELSIF LOWER(COALESCE(v_trade.status::TEXT, '')) = 'cancelled'
       OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) = 'cancelled' THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.ledger_entries le
            WHERE le.user_id = v_trade.seller_id
              AND le.crypto = v_trade.crypto AND le.asset = v_trade.crypto
              AND le.amount = v_total_escrow
              AND (
                le.idempotency_key = 'trade_cancel_refund:' || p_trade_id::text
                OR le.reference_id = 'trade_expiry_refund:' || p_trade_id::text
              )
        ) THEN
            RAISE EXCEPTION 'Cancelled trade has no exact refund ledger; manual reconciliation required.'
              USING ERRCODE = 'P0001', DETAIL = 'TRADE_CANCELLATION_LEDGER_MISSING';
        END IF;
        RETURN jsonb_build_object(
            'success', true, 'trade_id', p_trade_id,
            'status', v_trade.status, 'escrow_status', v_trade.escrow_status,
            'message', 'Already cancelled (verified idempotent success)'
        );
    END IF;$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN RAISE EXCEPTION 'expire_p2p_trade terminal replay anchor missing'; END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$harden_cancel_expiry$;

-- Disable the obsolete resolver that mutates the deprecated public.wallets table.
REVOKE ALL ON FUNCTION public.admin_resolve_dispute(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(UUID, UUID, TEXT, TEXT)
  TO postgres;

ALTER FUNCTION public.cancel_p2p_trade(UUID, UUID, TEXT) SET search_path = '';
ALTER FUNCTION public.expire_p2p_trade(UUID) SET search_path = '';

COMMIT;
