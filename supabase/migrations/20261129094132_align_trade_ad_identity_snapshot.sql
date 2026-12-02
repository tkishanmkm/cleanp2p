-- Align trade insert invariant ad asset/fiat/price resolution with the canonical escrow RPC.
BEGIN;

DO $patch_trade_ad_identity$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.enforce_trade_creation_invariants()'::regprocedure
  ) INTO v_definition;

  v_old := $old$v_ad_asset := CASE
        WHEN v_ad_source = 'p2p_ads' THEN pg_catalog.upper(COALESCE(v_ad ->> 'crypto', v_ad ->> 'asset', 'USDT'))
        ELSE pg_catalog.upper(COALESCE(v_ad ->> 'crypto', 'USDT'))
    END;$old$;
  v_new := $new$v_ad_asset := pg_catalog.upper(COALESCE(
        v_ad ->> 'asset_symbol',
        v_ad ->> 'crypto',
        v_ad ->> 'asset',
        v_ad ->> 'coin',
        v_ad ->> 'token_symbol',
        'USDT'
    ));$new$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger asset identity resolution';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    v_ad_fiat_currency := pg_catalog.upper(COALESCE(v_ad ->> ''fiat_currency'', ''USD''));';
  v_new := '    v_ad_fiat_currency := pg_catalog.upper(COALESCE(v_ad ->> ''fiat_symbol'', v_ad ->> ''fiat_currency'', ''USD''));';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger fiat currency identity resolution';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := '    v_ad_price := COALESCE(NULLIF(v_ad ->> ''price'', '''')::NUMERIC, 1);';
  v_new := '    v_ad_price := COALESCE(NULLIF(v_ad ->> ''price'', '''')::NUMERIC, NULLIF(v_ad ->> ''unit_price'', '''')::NUMERIC, 1);';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate trade trigger price identity resolution';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$patch_trade_ad_identity$;

COMMIT;
