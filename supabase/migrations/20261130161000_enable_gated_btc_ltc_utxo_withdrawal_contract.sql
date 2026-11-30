-- Gated BTC/LTC UTXO withdrawal request/claim contracts.
-- The feature switch defaults OFF. No wallet balance, reservation, signed payload,
-- transaction, or withdrawal row is created by this migration.
BEGIN;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS utxo_withdrawals_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.platform_settings.utxo_withdrawals_enabled IS
  'Separate database feature gate for BTC/LTC UTXO withdrawals. Defaults false; requires separate test-chain/provider and signer certification before enablement.';

ALTER TABLE public.onchain_withdrawals
  DROP CONSTRAINT IF EXISTS onchain_withdrawals_asset_network_check;

ALTER TABLE public.onchain_withdrawals
  ADD CONSTRAINT onchain_withdrawals_asset_network_check
  CHECK (
    (upper(asset_symbol::text) = 'USDT' AND upper(network::text) IN ('TRC20', 'ERC20', 'BEP20'))
    OR (upper(asset_symbol::text) = 'ETH' AND upper(network::text) = 'ERC20')
    OR (upper(asset_symbol::text) = 'BTC' AND upper(network::text) = 'BTC')
    OR (upper(asset_symbol::text) = 'LTC' AND upper(network::text) = 'LTC')
  );

DO $migration$
DECLARE
  v_request_definition text;
  v_claim_definition text;
  v_old text;
  v_new text;
BEGIN
  v_request_definition := pg_catalog.pg_get_functiondef(
    'public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)'::regprocedure
  );

  v_old := $old$
  -- Only networks the canonical withdrawal worker can actually sign and broadcast.
  IF NOT (
    (v_asset = 'USDT' AND v_network IN ('TRC20', 'ERC20', 'BEP20'))
    OR (v_asset = 'ETH' AND v_network = 'ERC20')
  ) THEN
    RAISE EXCEPTION 'Unsupported external withdrawal asset/network pair: %/%', v_asset, v_network
      USING ERRCODE = '22023';
  END IF;
$old$;

  v_new := $new$
  -- BTC/LTC use a distinct shared-UTXO reservation and durable signed-intent flow.
  -- The independent platform setting remains false until a separate release gate.
  IF NOT (
    (v_asset = 'USDT' AND v_network IN ('TRC20', 'ERC20', 'BEP20'))
    OR (v_asset = 'ETH' AND v_network = 'ERC20')
    OR (v_asset = 'BTC' AND v_network = 'BTC')
    OR (v_asset = 'LTC' AND v_network = 'LTC')
  ) THEN
    RAISE EXCEPTION 'Unsupported external withdrawal asset/network pair: %/%', v_asset, v_network
      USING ERRCODE = '22023';
  END IF;
$new$;

  IF pg_catalog.position(v_old IN v_request_definition) = 0 THEN
    RAISE EXCEPTION 'request_withdrawal source anchor for asset/network allowlist changed; migration aborted';
  END IF;
  v_request_definition := pg_catalog.replace(v_request_definition, v_old, v_new);

  v_old := $old$
  v_asset_decimals := CASE
    WHEN v_asset = 'ETH' OR (v_asset = 'USDT' AND v_network = 'BEP20') THEN 18
    ELSE 6
  END;
$old$;
  v_new := $new$
  v_asset_decimals := CASE
    WHEN v_asset IN ('BTC', 'LTC') THEN 8
    WHEN v_asset = 'ETH' OR (v_asset = 'USDT' AND v_network = 'BEP20') THEN 18
    ELSE 6
  END;
$new$;
  IF pg_catalog.position(v_old IN v_request_definition) = 0 THEN
    RAISE EXCEPTION 'request_withdrawal source anchor for asset precision changed; migration aborted';
  END IF;
  v_request_definition := pg_catalog.replace(v_request_definition, v_old, v_new);

  v_old := $old$
  IF p_usd_equivalent > v_settings.max_single_withdrawal_usd THEN
$old$;
  v_new := $new$
  IF v_asset IN ('BTC', 'LTC')
     AND v_settings.utxo_withdrawals_enabled IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'BTC/LTC UTXO withdrawals are disabled by the platform feature control'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_usd_equivalent > v_settings.max_single_withdrawal_usd THEN
$new$;
  IF pg_catalog.position(v_old IN v_request_definition) = 0 THEN
    RAISE EXCEPTION 'request_withdrawal source anchor for the database UTXO feature gate changed; migration aborted';
  END IF;
  v_request_definition := pg_catalog.replace(v_request_definition, v_old, v_new);

  IF pg_catalog.position('v_settings.utxo_withdrawals_enabled IS DISTINCT FROM TRUE' IN v_request_definition) = 0
     OR pg_catalog.position('WHEN v_asset IN (''BTC'', ''LTC'') THEN 8' IN v_request_definition) = 0 THEN
    RAISE EXCEPTION 'request_withdrawal UTXO precision/feature-gate postflight failed';
  END IF;
  EXECUTE v_request_definition;

  v_claim_definition := pg_catalog.pg_get_functiondef(
    'public.claim_pending_withdrawals(integer,text)'::regprocedure
  );

  v_old := $old$
  SELECT withdrawals_enabled, global_kill_switch_active
    INTO v_platform_settings
$old$;
  v_new := $new$
  SELECT withdrawals_enabled, global_kill_switch_active, utxo_withdrawals_enabled
    INTO v_platform_settings
$new$;
  IF pg_catalog.position(v_old IN v_claim_definition) = 0 THEN
    RAISE EXCEPTION 'claim_pending_withdrawals source anchor for platform controls changed; migration aborted';
  END IF;
  v_claim_definition := pg_catalog.replace(v_claim_definition, v_old, v_new);

  v_old := $old$
    AND (
      (w.network = 'TRC20' AND w.asset_symbol = 'USDT')
      OR (w.network IN ('ERC20', 'BEP20') AND w.asset_symbol = 'USDT')
      OR (w.network = 'ERC20' AND w.asset_symbol = 'ETH')
    )
$old$;
  v_new := $new$
    AND (
      (w.network = 'TRC20' AND w.asset_symbol = 'USDT')
      OR (w.network IN ('ERC20', 'BEP20') AND w.asset_symbol = 'USDT')
      OR (w.network = 'ERC20' AND w.asset_symbol = 'ETH')
      OR (w.network = 'BTC' AND w.asset_symbol = 'BTC' AND v_platform_settings.utxo_withdrawals_enabled IS TRUE)
      OR (w.network = 'LTC' AND w.asset_symbol = 'LTC' AND v_platform_settings.utxo_withdrawals_enabled IS TRUE)
    )
$new$;
  IF pg_catalog.position(v_old IN v_claim_definition) = 0 THEN
    RAISE EXCEPTION 'claim_pending_withdrawals source anchor for asset/network filter changed; migration aborted';
  END IF;
  v_claim_definition := pg_catalog.replace(v_claim_definition, v_old, v_new);

  IF pg_catalog.position('utxo_withdrawals_enabled' IN v_claim_definition) = 0
     OR pg_catalog.position('w.network = ''BTC''' IN v_claim_definition) = 0
     OR pg_catalog.position('w.network = ''LTC''' IN v_claim_definition) = 0 THEN
    RAISE EXCEPTION 'claim_pending_withdrawals UTXO gate postflight failed';
  END IF;
  EXECUTE v_claim_definition;
END;
$migration$;

COMMIT;
