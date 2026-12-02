-- Harden P2P escrow creation against null/corrupt wallet state and ad/participant mismatches.
BEGIN;

DO $patch_trade_creation_trigger$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.enforce_trade_creation_invariants()'::regprocedure
  ) INTO v_definition;

  v_old := '    v_account_status TEXT;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade profile account status declaration';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_old || E'\n    v_profile_status TEXT;');

  v_old := '    v_is_suspended BOOLEAN;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade suspension declaration';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_old || E'\n    v_is_minor_restricted BOOLEAN;');

  v_old := $old$v_account_status := pg_catalog.lower(COALESCE(
            NULLIF(v_profile ->> 'account_status', ''),
            NULLIF(v_profile ->> 'status', ''),
            'active'
        ));$old$;
  v_new := $new$v_account_status := pg_catalog.lower(COALESCE(
            NULLIF(v_profile ->> 'account_status', ''),
            'active'
        ));
        v_profile_status := pg_catalog.lower(COALESCE(NULLIF(v_profile ->> 'status', ''), 'active'));$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade account status snapshot';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '        v_is_suspended := COALESCE((v_profile ->> ''is_suspended'')::BOOLEAN, FALSE);';
  v_new := v_old || E'\n        v_is_minor_restricted := COALESCE((v_profile ->> ''is_minor_restricted'')::BOOLEAN, FALSE);';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade suspension snapshot';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '        IF v_is_banned OR v_is_restricted OR v_is_suspended OR v_is_on_hold OR v_is_frozen';
  v_new := '        IF v_is_banned OR v_is_restricted OR v_is_suspended OR v_is_minor_restricted OR v_is_on_hold OR v_is_frozen' ||
           E'\n           OR v_profile_status IN (''banned'', ''restricted'', ''suspended'', ''on_hold'', ''hold'', ''frozen'', ''disabled'', ''closed'', ''deleted'', ''deletion_pending'', ''inactive'')';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade participant restriction condition';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    -- Resolve the exact advertisement used by the canonical trade row.
    SELECT pg_catalog.to_jsonb(a)
    INTO v_ad
    FROM public.p2p_ads AS a
    WHERE a.id::TEXT = NEW.ad_id::TEXT
    LIMIT 1;
    IF v_ad IS NOT NULL THEN v_ad_source := 'p2p_ads'; END IF;

    IF v_ad IS NULL AND NEW.public_ad_id IS NOT NULL THEN
        SELECT pg_catalog.to_jsonb(a)
        INTO v_ad
        FROM public.p2p_ads AS a
        WHERE a.public_ad_id::TEXT = NEW.public_ad_id::TEXT
        LIMIT 1;
        IF v_ad IS NOT NULL THEN v_ad_source := 'p2p_ads'; END IF;
    END IF;

    IF v_ad IS NULL AND NEW.ad_id IS NOT NULL THEN
        SELECT pg_catalog.to_jsonb(a)
        INTO v_ad
        FROM public.ads AS a
        WHERE a.id::TEXT = NEW.ad_id::TEXT
        LIMIT 1;
        IF v_ad IS NOT NULL THEN v_ad_source := 'ads'; END IF;
    END IF;$old$;
  v_new := $new$    -- The canonical escrow RPC resolves advertisements only from public.ads.
    -- Validate that exact same source here; do not allow a same-ID p2p_ads row
    -- to shadow or alter the asset/owner/price snapshot used by the RPC.
    IF NEW.ad_id IS NOT NULL THEN
        SELECT pg_catalog.to_jsonb(a)
        INTO v_ad
        FROM public.ads AS a
        WHERE a.id::TEXT = NEW.ad_id::TEXT
        LIMIT 1;
        IF v_ad IS NOT NULL THEN v_ad_source := 'ads'; END IF;
    END IF;$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger advertisement source resolution';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    v_ad_fiat_currency := pg_catalog.upper(COALESCE(v_ad ->> 'fiat_currency', 'USD'));
    v_ad_price := COALESCE(NULLIF(v_ad ->> 'price', '')::NUMERIC, 1);$old$;
  v_new := v_old || E'\n\n    IF v_ad_asset NOT IN (''USDT'', ''BTC'', ''ETH'', ''LTC'')\n       OR NOT EXISTS (SELECT 1 FROM public.assets a WHERE a.code = v_ad_asset AND a.is_enabled IS TRUE) THEN\n        RAISE EXCEPTION ''Trade advertisement asset is unsupported or disabled.''\n            USING ERRCODE = ''P0001'', DETAIL = ''TRADE_ASSET_UNAVAILABLE'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger asset snapshot';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    -- The canonical escrow RPC resolves advertisements only from public.ads.';
  v_new := $block$    -- Block relationships are mutual for escrow creation: either participant
    -- blocking the other makes a new trade ineligible.
    IF EXISTS (
        SELECT 1
        FROM public.profiles AS buyer
        JOIN public.profiles AS seller ON seller.id = v_seller_id
        WHERE buyer.id = v_buyer_id
          AND (
            EXISTS (
              SELECT 1 FROM pg_catalog.unnest(coalesce(buyer.blocked_users, ARRAY[]::TEXT[])) AS blocked(user_id)
              WHERE pg_catalog.lower(pg_catalog.btrim(blocked.user_id)) = seller.id::TEXT
            )
            OR EXISTS (
              SELECT 1 FROM pg_catalog.unnest(coalesce(seller.blocked_users, ARRAY[]::TEXT[])) AS blocked(user_id)
              WHERE pg_catalog.lower(pg_catalog.btrim(blocked.user_id)) = buyer.id::TEXT
            )
          )
    ) THEN
        RAISE EXCEPTION 'Trade participants have blocked one another.'
            USING ERRCODE = 'P0001', DETAIL = 'TRADE_PARTICIPANTS_BLOCKED';
    END IF;

$block$ || v_old;  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger participant loop boundary';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$patch_trade_creation_trigger$;

DO $patch_trade_escrow_rpc$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'::regprocedure
  ) INTO v_definition;

  v_old := $old$    IF v_ad_asset NOT IN ('USDT', 'BTC', 'ETH', 'LTC') THEN
        RAISE EXCEPTION 'Unsupported asset for trade: %. Supported assets: USDT, BTC, ETH, LTC', v_ad_asset
            USING ERRCODE = 'P0001', DETAIL = 'UNSUPPORTED_TRADE_ASSET';
    END IF;$old$;
  v_new := v_old || E'\n\n    IF NOT EXISTS (\n        SELECT 1 FROM public.assets a\n        WHERE a.code = v_ad_asset AND a.is_enabled IS TRUE\n    ) THEN\n        RAISE EXCEPTION ''Trade asset is disabled or unavailable.''\n            USING ERRCODE = ''P0001'', DETAIL = ''TRADE_ASSET_UNAVAILABLE'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate canonical trade asset allowlist';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    v_crypto_amount := ROUND(COALESCE(p_crypto_amount, 0), 8);';
  v_new := $new$    IF (p_crypto_amount IS NOT NULL AND p_crypto_amount::TEXT IN ('NaN', 'Infinity', '-Infinity'))
       OR (p_fiat_amount IS NOT NULL AND p_fiat_amount::TEXT IN ('NaN', 'Infinity', '-Infinity')) THEN
        RAISE EXCEPTION 'Trade amount must be finite.'
            USING ERRCODE = 'P0001', DETAIL = 'INVALID_TRADE_AMOUNT';
    END IF;
    IF p_crypto_amount IS NOT NULL AND p_crypto_amount <> ROUND(p_crypto_amount, 8) THEN
        RAISE EXCEPTION 'Crypto amount exceeds the supported 8 decimal places.'
            USING ERRCODE = 'P0001', DETAIL = 'INVALID_CRYPTO_PRECISION';
    END IF;
    IF p_fiat_amount IS NOT NULL AND p_fiat_amount <> ROUND(p_fiat_amount, 2) THEN
        RAISE EXCEPTION 'Fiat amount exceeds the supported 2 decimal places.'
            USING ERRCODE = 'P0001', DETAIL = 'INVALID_FIAT_PRECISION';
    END IF;

    v_crypto_amount := ROUND(COALESCE(p_crypto_amount, 0), 8);$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate canonical trade amount rounding';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    v_total_escrow := v_crypto_amount + v_escrow_fee;';
  v_new := v_old || E'\n\n    IF v_crypto_amount IS NULL OR v_crypto_amount <= 0\n       OR v_crypto_amount::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_escrow_fee IS NULL OR v_escrow_fee < 0\n       OR v_escrow_fee::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'')\n       OR v_total_escrow IS NULL OR v_total_escrow <= 0\n       OR v_total_escrow::TEXT IN (''NaN'', ''Infinity'', ''-Infinity'') THEN\n        RAISE EXCEPTION ''Computed escrow amount is invalid.''\n            USING ERRCODE = ''P0001'', DETAIL = ''INVALID_ESCROW_AMOUNT'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate total escrow calculation';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    IF v_seller_bal < v_total_escrow THEN$old$;
  v_new := $new$    IF v_seller_bal IS NULL OR v_seller_escrow IS NULL
       OR v_seller_bal < 0 OR v_seller_escrow < 0
       OR v_seller_bal::TEXT IN ('NaN', 'Infinity', '-Infinity')
       OR v_seller_escrow::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'Seller wallet asset has a null or corrupt available/escrow balance.'
            USING ERRCODE = 'P0001', DETAIL = 'CORRUPT_SELLER_WALLET_ASSET_STATE';
    END IF;

    IF v_seller_bal < v_total_escrow THEN$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate seller balance check';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := $old$    UPDATE public.wallet_assets
    SET balance = v_seller_bal_after,
        in_escrow = v_seller_escrow_after,
        updated_at = NOW()
    WHERE id = v_seller_wallet_asset_id;$old$;
  v_new := v_old || E'\n    IF NOT FOUND THEN\n        RAISE EXCEPTION ''Seller escrow lock update did not affect the reserved wallet asset.''\n            USING ERRCODE = ''P0001'', DETAIL = ''ESCROW_LOCK_UPDATE_FAILED'';\n    END IF;';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate seller escrow wallet update';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$patch_trade_escrow_rpc$;

ALTER FUNCTION public.initiate_trade_with_escrow(TEXT, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, UUID)
  SET search_path = '';

COMMIT;
