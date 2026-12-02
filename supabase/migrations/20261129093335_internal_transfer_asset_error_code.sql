-- Preserve structured error codes for unsupported internal-transfer assets.
BEGIN;

DO $patch_transfer_asset_error_code$
DECLARE
  v_definition TEXT;
  v_old TEXT := $old$'error', 'Unsupported asset for transfer: ' || v_asset_clean || '. Supported: USDT, BTC, ETH, LTC'$old$;
  v_new TEXT := $new$'error', 'Unsupported asset for transfer: ' || v_asset_clean || '. Supported: USDT, BTC, ETH, LTC',
            'code', 'UNSUPPORTED_TRANSFER_ASSET'$new$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.execute_internal_transfer(uuid,text,text,numeric,text)'::regprocedure
  ) INTO v_definition;

  IF pg_catalog.strpos(v_definition, v_old) = 0
     OR pg_catalog.strpos(
       pg_catalog.substr(v_definition, pg_catalog.strpos(v_definition, v_old) + pg_catalog.length(v_old)),
       v_old
     ) > 0 THEN
    RAISE EXCEPTION 'Could not uniquely locate unsupported transfer asset response';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  IF pg_catalog.strpos(v_definition, '''code'', ''UNSUPPORTED_TRANSFER_ASSET''') = 0 THEN
    RAISE EXCEPTION 'Unsupported transfer asset response code patch failed';
  END IF;

  EXECUTE v_definition;
END;
$patch_transfer_asset_error_code$;

ALTER FUNCTION public.execute_internal_transfer(UUID, TEXT, TEXT, NUMERIC, TEXT)
  SET search_path = '';

COMMIT;
