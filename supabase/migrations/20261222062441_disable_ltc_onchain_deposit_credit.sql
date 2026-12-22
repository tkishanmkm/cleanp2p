-- Didit now documents managed Litecoin KYT, and the application adapter is implemented.
-- Keep LTC deposit credit blocked until the live Didit account/provider is configured,
-- end-to-end screening is independently verified, and the source-controlled release
-- interlock is approved. A direct/service-role write must not bypass that gate.

BEGIN;

CREATE OR REPLACE FUNCTION public.reject_ltc_onchain_deposits_disabled()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF upper(pg_catalog.btrim(coalesce(NEW.network, ''))) IN ('LTC', 'LITECOIN')
     OR upper(pg_catalog.btrim(coalesce(NEW.asset_symbol, ''))) IN ('LTC', 'LITECOIN')
     OR upper(pg_catalog.btrim(coalesce(NEW.asset, ''))) IN ('LTC', 'LITECOIN')
     OR upper(pg_catalog.btrim(coalesce(NEW.asset_code, ''))) IN ('LTC', 'LITECOIN')
     OR upper(pg_catalog.btrim(coalesce(NEW.network_code, ''))) IN ('LTC', 'LITECOIN') THEN
    RAISE EXCEPTION 'LTC_ONCHAIN_DEPOSITS_DISABLED: Litecoin deposits remain disabled until Didit LTC KYT is live-verified and the production release gate is approved.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.reject_ltc_onchain_deposits_disabled() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.reject_ltc_onchain_deposits_disabled()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_ltc_onchain_deposits_disabled
  ON public.onchain_deposits;

CREATE TRIGGER trg_ltc_onchain_deposits_disabled
  BEFORE INSERT OR UPDATE OF
    network, asset_symbol, asset, asset_code, network_code, status
  ON public.onchain_deposits
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_ltc_onchain_deposits_disabled();

COMMENT ON FUNCTION public.reject_ltc_onchain_deposits_disabled() IS
  'Defense-in-depth database guard: rejects Litecoin on-chain deposit rows until Didit LTC KYT is live-verified and production release is approved.';

COMMIT;
