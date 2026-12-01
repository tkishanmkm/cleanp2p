BEGIN;

-- A dedicated SELL-ad bucket. Do not reuse locked_balance/reserved_balance:
-- those two columns are synchronized by the legacy wallet trigger.
ALTER TABLE public.wallet_assets
    ADD COLUMN IF NOT EXISTS ad_reserved_balance NUMERIC(36,18) NOT NULL DEFAULT 0;

DO $constraint$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.wallet_assets'::regclass
          AND conname = 'wallet_assets_ad_reserved_balance_nonnegative'
    ) THEN
        ALTER TABLE public.wallet_assets
            ADD CONSTRAINT wallet_assets_ad_reserved_balance_nonnegative
            CHECK (ad_reserved_balance >= 0);
    END IF;
END;
$constraint$;

-- Build the SELL creation RPC from the currently deployed, hardened BUY
-- implementation so its account checks, price freshness, payment catalogue,
-- platform controls, listing limits, and dual-table insert stay in parity.
-- The exact source fragments are asserted before replacement: if production's
-- canonical function has drifted, this migration aborts rather than guessing.
DO $sell_rpc$
DECLARE
    v_definition TEXT;
    v_auth_anchor TEXT := $anchor$
    IF auth.role() IS DISTINCT FROM 'authenticated' OR v_actor IS NULL THEN
        RAISE EXCEPTION 'An authenticated user session is required to create an advertisement.'
            USING ERRCODE = '42501', DETAIL = 'AUTHENTICATION_REQUIRED';
    END IF;

    IF v_public_id !~ '^[A-Z0-9]{12}$'
$anchor$;
    v_auth_replacement TEXT := $replacement$
    IF auth.role() IS DISTINCT FROM 'authenticated' OR v_actor IS NULL THEN
        RAISE EXCEPTION 'An authenticated user session is required to create an advertisement.'
            USING ERRCODE = '42501', DETAIL = 'AUTHENTICATION_REQUIRED';
    END IF;

    SELECT s.value INTO v_sell_enabled
      FROM public.system_settings AS s
     WHERE s.key = 'sell_ad_inventory_enabled'
     FOR SHARE;
    IF v_sell_enabled IS DISTINCT FROM 'true'::jsonb THEN
        RAISE EXCEPTION 'SELL inventory reservation is not enabled.'
            USING ERRCODE = '55000', DETAIL = 'SELL_INVENTORY_FEATURE_DISABLED';
    END IF;

    IF v_public_id !~ '^[A-Z0-9]{12}$'
$replacement$;
    v_wallet_block TEXT := $wallet$
    -- The SELL ad's maximum is fiat-denominated. Reserve the corresponding
    -- crypto quantity, rounded UP to eight decimals so the listing can never
    -- advertise more principal than is actually segregated.
    IF public.get_user_kyc_tier(v_actor) < 2 THEN
        RAISE EXCEPTION 'KYC verification is required to create SELL advertisements.'
            USING ERRCODE = '42501', DETAIL = 'KYC_REQUIRED';
    END IF;

    IF v_price IS NULL OR v_price <= 0 OR v_max IS NULL OR v_max <= 0 THEN
        RAISE EXCEPTION 'SELL ad inventory amount or price is invalid.'
            USING ERRCODE = '22023', DETAIL = 'INVALID_SELL_INVENTORY_AMOUNT';
    END IF;

    v_reserved_crypto := CEIL((v_max / v_price) * 100000000::numeric) / 100000000::numeric;
    IF v_reserved_crypto IS NULL OR v_reserved_crypto <= 0
       OR v_reserved_crypto::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'Calculated SELL inventory reservation is invalid.'
            USING ERRCODE = '22023', DETAIL = 'INVALID_SELL_INVENTORY_AMOUNT';
    END IF;

    SELECT wa.balance, wa.ad_reserved_balance
      INTO v_wallet_balance, v_wallet_ad_reserved
      FROM public.wallet_assets AS wa
     WHERE wa.user_id = v_actor
       AND wa.asset_symbol = v_asset
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'An existing % wallet asset is required to create a SELL advertisement.', v_asset
            USING ERRCODE = '55000', DETAIL = 'SELLER_WALLET_ASSET_NOT_FOUND';
    END IF;

    IF v_wallet_balance IS NULL OR v_wallet_ad_reserved IS NULL
       OR v_wallet_balance < 0 OR v_wallet_ad_reserved < 0
       OR v_wallet_balance::text IN ('NaN', 'Infinity', '-Infinity')
       OR v_wallet_ad_reserved::text IN ('NaN', 'Infinity', '-Infinity') THEN
        RAISE EXCEPTION 'SELL inventory wallet state is corrupt; reservation stopped.'
            USING ERRCODE = '55000', DETAIL = 'CORRUPT_SELLER_WALLET_ASSET_STATE';
    END IF;

    IF v_wallet_balance < v_reserved_crypto THEN
        RAISE EXCEPTION 'Insufficient available % balance for SELL inventory reservation.', v_asset
            USING ERRCODE = 'P0001', DETAIL = 'INSUFFICIENT_SELL_INVENTORY_BALANCE';
    END IF;

    UPDATE public.wallet_assets
       SET balance = balance - v_reserved_crypto,
           ad_reserved_balance = ad_reserved_balance + v_reserved_crypto,
           updated_at = v_now
     WHERE user_id = v_actor
       AND asset_symbol = v_asset
       AND balance >= v_reserved_crypto
    RETURNING balance INTO v_wallet_balance_after;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Atomic SELL inventory reservation failed.'
            USING ERRCODE = '55000', DETAIL = 'SELL_INVENTORY_RESERVATION_FAILED';
    END IF;

$wallet$;
    v_persist_block TEXT := $persist$
    -- Persist the private per-ad reserve, its immutable audit event, and the
    -- spendable-wallet ledger debit in the same transaction as both ad rows.
    INSERT INTO public.ad_inventory_reservations (
        ad_id, public_ad_id, owner_id, asset_symbol,
        total_reserved_amount, remaining_amount, in_escrow_amount,
        consumed_amount, released_amount, status, created_at, updated_at
    ) VALUES (
        v_ad.id, v_public_id, v_actor, v_asset,
        v_reserved_crypto, v_reserved_crypto, 0, 0, 0, 'ACTIVE', v_now, v_now
    ) RETURNING id INTO v_inventory_reservation_id;

    INSERT INTO public.ad_inventory_events (
        reservation_id, owner_id, actor_id, event_type, amount,
        idempotency_key, metadata, created_at
    ) VALUES (
        v_inventory_reservation_id, v_actor, v_actor, 'RESERVED', v_reserved_crypto,
        'ad_inventory_reserved:' || v_ad.id::text,
        jsonb_build_object(
            'ad_id', v_ad.id,
            'public_ad_id', v_public_id,
            'asset_symbol', v_asset,
            'fiat_symbol', v_fiat,
            'maximum_fiat_limit', v_max,
            'unit_price', v_price,
            'rounding', 'ceil_8_decimals'
        ),
        v_now
    );

    INSERT INTO public.ledger_entries (
        user_id, crypto, asset, amount, type, reference_id,
        balance_after, metadata, status, idempotency_key
    ) VALUES (
        v_actor, v_asset, v_asset, -v_reserved_crypto, 'transfer',
        'ad_inventory_reserve:' || v_ad.id::text,
        v_wallet_balance_after,
        public.attach_ledger_audit_context(
            jsonb_build_object(
                'action', 'sell_ad_inventory_reserved',
                'ad_id', v_ad.id,
                'public_ad_id', v_public_id,
                'asset_symbol', v_asset,
                'reserved_crypto_amount', v_reserved_crypto,
                'maximum_fiat_limit', v_max,
                'unit_price', v_price
            ),
            'user', v_actor::text,
            'sell_ad_inventory_reserved',
            'Crypto moved from available wallet balance into SELL-ad inventory reservation',
            'ads', v_ad.id::text,
            'ad_inventory_reserve:' || v_ad.id::text
        ),
        'completed',
        'ad_inventory_reserve:' || v_ad.id::text
    );

$persist$;
BEGIN
    v_definition := pg_catalog.pg_get_functiondef(
        'public.create_buy_ad_atomic(text,text,text,numeric,numeric,numeric,text,numeric,text[],integer,text,text,text,text[],text[],text[],integer,boolean,boolean)'::regprocedure
    );

    IF pg_catalog.strpos(v_definition, 'public.create_buy_ad_atomic') = 0
       OR pg_catalog.strpos(v_definition, 'v_p2p_id UUID;') = 0
       OR pg_catalog.strpos(v_definition, v_auth_anchor) = 0
       OR pg_catalog.strpos(v_definition, '    INSERT INTO public.ads (') = 0
       OR pg_catalog.strpos(v_definition, 'v_min, v_max, v_min, v_max, NULL, NULL,') = 0
       OR pg_catalog.strpos(v_definition, '    RETURN pg_catalog.jsonb_build_object(') = 0 THEN
        RAISE EXCEPTION 'Deployed create_buy_ad_atomic definition no longer matches the reviewed SELL clone anchors.';
    END IF;

    v_definition := pg_catalog.replace(
        v_definition,
        'public.create_buy_ad_atomic',
        'public.create_sell_ad_atomic'
    );
    v_definition := pg_catalog.replace(v_definition, '''BUY''', '''SELL''');
    v_definition := pg_catalog.replace(v_definition, '''buy''', '''sell''');

    v_definition := pg_catalog.replace(
        v_definition,
        '    v_p2p_id UUID;' || E'\n',
        '    v_p2p_id UUID;' || E'\n' ||
        '    v_sell_enabled JSONB;' || E'\n' ||
        '    v_reserved_crypto NUMERIC(36,18);' || E'\n' ||
        '    v_wallet_balance NUMERIC(36,18);' || E'\n' ||
        '    v_wallet_ad_reserved NUMERIC(36,18);' || E'\n' ||
        '    v_wallet_balance_after NUMERIC(36,18);' || E'\n' ||
        '    v_inventory_reservation_id UUID;' || E'\n'
    );

    v_definition := pg_catalog.replace(v_definition, v_auth_anchor, v_auth_replacement);
    v_definition := pg_catalog.replace(
        v_definition,
        '    INSERT INTO public.ads (',
        v_wallet_block || '    INSERT INTO public.ads ('
    );
    v_definition := pg_catalog.replace(
        v_definition,
        'v_min, v_max, v_min, v_max, NULL, NULL,',
        'v_min, v_max, v_min, v_max, v_max, v_max,'
    );
    v_definition := pg_catalog.replace(
        v_definition,
        '    RETURN pg_catalog.jsonb_build_object(',
        v_persist_block || '    RETURN pg_catalog.jsonb_build_object('
    );
    v_definition := pg_catalog.replace(
        v_definition,
        '''max_limit'', v_ad.max_limit,' || E'\n',
        '''max_limit'', v_ad.max_limit,' || E'\n' ||
        '        ''reserved_crypto_amount'', v_reserved_crypto,' || E'\n'
    );

    IF pg_catalog.strpos(v_definition, 'public.create_sell_ad_atomic') = 0
       OR pg_catalog.strpos(v_definition, 'v_reserved_crypto := CEIL') = 0
       OR pg_catalog.strpos(v_definition, 'INSERT INTO public.ad_inventory_reservations') = 0
       OR pg_catalog.strpos(v_definition, 'INSERT INTO public.ledger_entries') = 0 THEN
        RAISE EXCEPTION 'SELL RPC clone failed required inventory, ledger, or reservation checks.';
    END IF;

    EXECUTE v_definition;
END;
$sell_rpc$;

ALTER FUNCTION public.create_sell_ad_atomic(
    TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC,
    TEXT[], INTEGER, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[],
    INTEGER, BOOLEAN, BOOLEAN
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.create_sell_ad_atomic(
    TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC,
    TEXT[], INTEGER, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[],
    INTEGER, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, service_role, supabase_auth_admin;

GRANT EXECUTE ON FUNCTION public.create_sell_ad_atomic(
    TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC,
    TEXT[], INTEGER, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[],
    INTEGER, BOOLEAN, BOOLEAN
) TO authenticated;

-- Old SELL RPC overloads are retired. Only the new authenticated, feature-gated
-- atomic create function may reserve SELL inventory.
REVOKE ALL ON FUNCTION public.create_sell_advertisement(uuid,text,text,numeric,numeric,numeric)
    FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_sell_advertisement(uuid,character varying,character varying,numeric,numeric,numeric)
    FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.assert_sell_ad_inventory_reservation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_is_sell BOOLEAN := FALSE;
    v_ad_id TEXT;
    v_public_ad_id TEXT;
    v_owner_id UUID;
    v_asset TEXT;
BEGIN
    IF TG_TABLE_NAME = 'ads' THEN
        v_is_sell := pg_catalog.upper(COALESCE(NEW.type::text, '')) = 'SELL';
        v_ad_id := NEW.id::text;
        v_public_ad_id := COALESCE(NEW.public_ad_id, NEW.public_id, NEW.id::text);
        v_owner_id := NEW.user_id;
        v_asset := pg_catalog.upper(COALESCE(NEW.asset_symbol, NEW.asset, NEW.coin, ''));
    ELSIF TG_TABLE_NAME = 'p2p_ads' THEN
        v_is_sell := pg_catalog.upper(COALESCE(NEW.ad_type::text, NEW.type::text, '')) = 'SELL';
        v_public_ad_id := NEW.public_ad_id::text;
        v_owner_id := NEW.user_id;
        v_asset := pg_catalog.upper(COALESCE(NEW.asset_symbol, NEW.crypto_currency, NEW.coin, ''));
        SELECT a.id INTO v_ad_id
          FROM public.ads AS a
         WHERE a.public_ad_id = v_public_ad_id
            OR a.public_id = v_public_ad_id
         LIMIT 1;
    ELSE
        RAISE EXCEPTION 'Unexpected SELL inventory assertion trigger target %.', TG_TABLE_NAME;
    END IF;

    IF NOT v_is_sell THEN
        RETURN NEW;
    END IF;

    IF v_ad_id IS NULL OR v_public_ad_id IS NULL OR v_owner_id IS NULL OR v_asset = ''
       OR NOT EXISTS (
            SELECT 1
              FROM public.ad_inventory_reservations AS r
             WHERE r.ad_id = v_ad_id
               AND r.public_ad_id = v_public_ad_id
               AND r.owner_id = v_owner_id
               AND r.asset_symbol = v_asset
               AND r.total_reserved_amount > 0
       ) THEN
        RAISE EXCEPTION 'SELL advertisement must have a matching atomic crypto inventory reservation.'
            USING ERRCODE = '55000', DETAIL = 'SELL_AD_INVENTORY_RESERVATION_REQUIRED';
    END IF;

    RETURN NEW;
END;
$function$;

ALTER FUNCTION public.assert_sell_ad_inventory_reservation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assert_sell_ad_inventory_reservation() FROM PUBLIC, anon, authenticated, service_role;

CREATE CONSTRAINT TRIGGER ads_require_sell_inventory_reservation
AFTER INSERT OR UPDATE ON public.ads
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.assert_sell_ad_inventory_reservation();

CREATE CONSTRAINT TRIGGER p2p_ads_require_sell_inventory_reservation
AFTER INSERT OR UPDATE ON public.p2p_ads
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.assert_sell_ad_inventory_reservation();

COMMENT ON FUNCTION public.create_sell_ad_atomic(
    TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC,
    TEXT[], INTEGER, TEXT, TEXT, TEXT, TEXT[], TEXT[], TEXT[],
    INTEGER, BOOLEAN, BOOLEAN
) IS 'Creates SELL ads and atomically reserves the exact crypto principal from wallet balance into ad_reserved_balance, with private reservation and ledger records. Feature-gated off until initiation/cancel/expiry/release/dispute lifecycle RPCs are complete.';

NOTIFY pgrst, 'reload schema';
COMMIT;