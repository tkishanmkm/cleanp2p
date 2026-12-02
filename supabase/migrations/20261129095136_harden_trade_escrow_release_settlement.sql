-- Fail closed on mismatched trade asset identity and corrupt balances during atomic escrow release.
BEGIN;

DO $patch_release_trade_escrow$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.release_trade_escrow(uuid,uuid)'::regprocedure
  ) INTO v_definition;

  v_old := '    v_total_escrow := v_trade.crypto_amount + COALESCE(v_trade.escrow_fee, 0.0);';
  v_new := v_old || E'\n\n    IF v_trade.seller_id::TEXT = v_trade.buyer_id::TEXT\n       OR v_trade.crypto IS NULL\n       OR v_trade.crypto <> pg_catalog.upper(pg_catalog.btrim(v_trade.crypto))\n       OR v_trade.crypto NOT IN (''USDT'', ''BTC'', ''ETH'', ''LTC'')\n       OR v_trade.asset IS DISTINCT FROM v_trade.crypto\n       OR v_trade.asset_code IS DISTINCT FROM v_trade.crypto\n       OR v_trade.crypto_currency IS DISTINCT FROM v_trade.crypto THEN\n        RAISE EXCEPTION ''Trade participant or asset identity is inconsistent; escrow release requires manual reconciliation.''\n            USING ERRCODE = ''P0001'', DETAIL = ''TRADE_RELEASE_IDENTITY_MISMATCH'';\n    END IF;\n    IF v_trade.crypto_amount IS NULL OR v_trade.crypto_amount <= 0\n       OR v_trade.crypto_amount::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR COALESCE(v_trade.escrow_fee, 0) < 0\n       OR COALESCE(v_trade.escrow_fee, 0)::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_total_escrow IS NULL OR v_total_escrow <= 0\n       OR v_total_escrow::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'') THEN\n        RAISE EXCEPTION ''Trade escrow amount is invalid; release stopped.''\n            USING ERRCODE = ''P0001'', DETAIL = ''INVALID_TRADE_ESCROW_AMOUNT'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate release escrow total calculation';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    IF NOT FOUND THEN
        RAISE EXCEPTION 'Seller wallet_assets record not found for user % and asset %', v_trade.seller_id, v_trade.crypto;
    END IF;$old$;
  v_new := v_old || E'\n    IF v_seller_bal IS NULL OR v_seller_escrow IS NULL\n       OR v_seller_bal < 0 OR v_seller_escrow < 0\n       OR v_seller_bal::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_seller_escrow::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'') THEN\n        RAISE EXCEPTION ''Seller wallet asset state is null or corrupt; release stopped.''\n            USING ERRCODE = ''P0001'', DETAIL = ''CORRUPT_SELLER_RELEASE_WALLET'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate seller wallet lock preflight';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    SELECT balance, in_escrow INTO v_buyer_bal, v_buyer_escrow
    FROM public.wallet_assets
    WHERE user_id::TEXT = v_trade.buyer_id::TEXT AND asset_symbol = v_trade.crypto
    FOR UPDATE;$old$;
  v_new := v_old || E'\n\n    IF NOT FOUND THEN\n        RAISE EXCEPTION ''Buyer wallet_assets record could not be locked for release.''\n            USING ERRCODE = ''P0001'', DETAIL = ''BUYER_RELEASE_WALLET_MISSING'';\n    END IF;\n    IF v_buyer_bal IS NULL OR v_buyer_escrow IS NULL\n       OR v_buyer_bal < 0 OR v_buyer_escrow < 0\n       OR v_buyer_bal::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_buyer_escrow::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'') THEN\n        RAISE EXCEPTION ''Buyer wallet asset state is null or corrupt; release stopped.''\n            USING ERRCODE = ''P0001'', DETAIL = ''CORRUPT_BUYER_RELEASE_WALLET'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate buyer wallet lock';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    IF NOT v_is_paid THEN
        RAISE EXCEPTION 'Trade % cannot be released before payment is marked.', p_trade_id;
    END IF;$old$;
  v_new := v_old || E'\n    IF LOWER(COALESCE(v_trade.escrow_status::TEXT, '''')) NOT IN (''escrow_locked'', ''paid'', ''disputed'') THEN\n        RAISE EXCEPTION ''Trade escrow is not in a releasable locked/paid/disputed state.''\n            USING ERRCODE = ''P0001'', DETAIL = ''TRADE_ESCROW_NOT_RELEASABLE'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate payment authorization guard';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    IF LOWER(COALESCE(v_trade.status::TEXT, '')) IN ('completed', 'released') OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) IN ('completed', 'released') THEN$old$;
  v_new := $new$    IF LOWER(COALESCE(v_trade.status::TEXT, '')) IN ('completed', 'released') OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) IN ('completed', 'released') THEN
        IF LOWER(COALESCE(v_trade.status::TEXT, '')) NOT IN ('completed', 'released')
           OR LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) <> 'released' THEN
            RAISE EXCEPTION 'Trade release status fields are inconsistent; manual reconciliation required.'
                USING ERRCODE = 'P0001', DETAIL = 'TRADE_RELEASE_STATE_MISMATCH';
        END IF;
        IF NOT EXISTS (
            SELECT 1 FROM public.ledger_entries
            WHERE idempotency_key = 'trade_release_seller:' || p_trade_id::TEXT
              AND user_id::TEXT = v_trade.seller_id::TEXT
              AND crypto = v_trade.crypto AND asset = v_trade.crypto
              AND amount = 0
        ) OR NOT EXISTS (
            SELECT 1 FROM public.ledger_entries
            WHERE idempotency_key = 'trade_release_buyer:' || p_trade_id::TEXT
              AND user_id::TEXT = v_trade.buyer_id::TEXT
              AND crypto = v_trade.crypto AND asset = v_trade.crypto
              AND amount = v_trade.crypto_amount
        ) THEN
            RAISE EXCEPTION 'Released trade is missing its exact seller/buyer settlement ledger entries.'
                USING ERRCODE = 'P0001', DETAIL = 'TRADE_RELEASE_LEDGER_INCONSISTENT';
        END IF;$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate release idempotency branch';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$patch_release_trade_escrow$;

REVOKE ALL ON FUNCTION public.release_trade_escrow(UUID, UUID)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.release_trade_escrow(UUID, UUID)
  TO service_role, postgres;
ALTER FUNCTION public.release_trade_escrow(UUID, UUID)
  SET search_path = '';

COMMIT;
