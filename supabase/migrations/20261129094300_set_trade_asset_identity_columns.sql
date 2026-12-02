-- Persist the canonical trade asset in every legacy/canonical trade symbol column.
BEGIN;

DO $patch_trade_asset_columns$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'::regprocedure
  ) INTO v_definition;

  v_old := E'            crypto,\n            asset_code,\n            crypto_currency,';
  v_new := E'            crypto,\n            asset,\n            asset_code,\n            crypto_currency,';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate canonical trade asset insert columns';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  v_old := E'            v_ad_asset,\n            v_ad_asset,\n            v_ad_asset,\n            v_crypto_amount,';
  v_new := E'            v_ad_asset,\n            v_ad_asset,\n            v_ad_asset,\n            v_ad_asset,\n            v_crypto_amount,';
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate canonical trade asset insert values';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  IF pg_catalog.strpos(v_definition, '            asset,') = 0 THEN
    RAISE EXCEPTION 'Trade asset column patch postcondition failed';
  END IF;

  EXECUTE v_definition;
END;
$patch_trade_asset_columns$;

ALTER FUNCTION public.initiate_trade_with_escrow(TEXT, NUMERIC, NUMERIC, TEXT, NUMERIC, TEXT, TEXT, TEXT, UUID)
  SET search_path = '';

COMMIT;
