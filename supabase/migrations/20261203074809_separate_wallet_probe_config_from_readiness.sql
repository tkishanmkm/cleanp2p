BEGIN;

-- The readiness report is persisted for operational diagnostics. It must never
-- contain decrypted endpoint URLs or other provider credentials.
DO $redact_readiness$
DECLARE
  v_definition text;
  v_start integer;
  v_counts integer;
  v_new text := $new$'provider_endpoint_presence', pg_catalog.jsonb_build_object(
      'ethereum_primary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_eth_rpc_url'),
      'ethereum_secondary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_eth_rpc_secondary_url'),
      'bsc_primary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_bsc_rpc_url'),
      'bsc_secondary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_bsc_rpc_secondary_url'),
      'tron_base',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_tron_rpc_url'),
      'tron_api_key',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_tron_api_key'),
      'bitcoin_primary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_btc_primary_api'),
      'bitcoin_secondary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_btc_secondary_api'),
      'litecoin_primary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_ltc_primary_api'),
      'litecoin_secondary',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_ltc_secondary_api')
    ),$new$ || E'\n    ';
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.get_wallet_custody_runtime_readiness()'::regprocedure
  ) INTO v_definition;

  v_start := pg_catalog.strpos(
    v_definition,
    $anchor$'provider_endpoints', pg_catalog.jsonb_build_object($anchor$
  );
  IF v_start = 0 THEN
    RAISE EXCEPTION 'Provider endpoint output anchor was not found; refusing to replace readiness RPC.';
  END IF;

  v_counts := pg_catalog.strpos(
    pg_catalog.substr(v_definition, v_start),
    $anchor$'counts', pg_catalog.jsonb_build_object($anchor$
  );
  IF v_counts = 0 THEN
    RAISE EXCEPTION 'Counts output anchor was not found after provider endpoints; refusing to replace readiness RPC.';
  END IF;

  v_definition :=
      pg_catalog.substr(v_definition, 1, v_start - 1)
      || v_new
      || pg_catalog.substr(v_definition, v_start + v_counts - 1);

  IF pg_catalog.strpos(v_definition, 'vault.decrypted_secrets') > 0
     OR pg_catalog.strpos(v_definition, 'decrypted_secret') > 0 THEN
    RAISE EXCEPTION 'Readiness RPC still references decrypted Vault values after redaction.';
  END IF;

  EXECUTE v_definition;
END;
$redact_readiness$;

-- Provider URLs are delivered only to the internal scheduled worker that
-- performs allowlisted HTTPS connectivity/finality probes. They are not part
-- of the persisted readiness report or any user/admin API response.
CREATE OR REPLACE FUNCTION public.get_wallet_provider_probe_configuration()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'provider_endpoints', pg_catalog.jsonb_build_object(
      'ethereum_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_eth_rpc_url'),
      'ethereum_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_eth_rpc_secondary_url'),
      'bsc_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_bsc_rpc_url'),
      'bsc_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_bsc_rpc_secondary_url'),
      'tron_base',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_tron_rpc_url'),
      'bitcoin_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_btc_primary_api'),
      'bitcoin_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_btc_secondary_api'),
      'litecoin_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_ltc_primary_api'),
      'litecoin_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_ltc_secondary_api')
    )
  );
END;
$function$;

ALTER FUNCTION public.get_wallet_provider_probe_configuration() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.get_wallet_provider_probe_configuration()
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.get_wallet_provider_probe_configuration()
  TO service_role, postgres;

REVOKE ALL ON FUNCTION public.get_wallet_custody_runtime_readiness()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_custody_runtime_readiness()
  TO service_role, postgres;

COMMENT ON FUNCTION public.get_wallet_custody_runtime_readiness() IS
  'Service-only read-only custody report. Returns blocker codes, secret names, presence booleans and counts only; never returns decrypted provider endpoints, signing keys, mnemonics or wallet addresses.';

COMMENT ON FUNCTION public.get_wallet_provider_probe_configuration() IS
  'Service-only internal worker configuration. Returns provider endpoint URLs for allowlisted read-only probes; never returns signing keys, mnemonics, hot-wallet addresses or Tron API credentials.';

DO $verify$
DECLARE
  v_readiness regprocedure := to_regprocedure('public.get_wallet_custody_runtime_readiness()');
  v_probe regprocedure := to_regprocedure('public.get_wallet_provider_probe_configuration()');
  v_readiness_definition text;
  v_probe_definition text;
BEGIN
  IF v_readiness IS NULL OR v_probe IS NULL THEN
    RAISE EXCEPTION 'Wallet readiness/probe RPC is missing after replacement.';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_readiness) INTO v_readiness_definition;
  SELECT pg_catalog.pg_get_functiondef(v_probe) INTO v_probe_definition;

  IF pg_catalog.strpos(v_readiness_definition, 'vault.decrypted_secrets') > 0
     OR pg_catalog.strpos(v_readiness_definition, 'decrypted_secret') > 0
     OR pg_catalog.strpos(v_readiness_definition, 'provider_endpoint_presence') = 0 THEN
    RAISE EXCEPTION 'Custody readiness RPC does not meet the non-secret response contract.';
  END IF;

  IF pg_catalog.strpos(v_probe_definition, 'vault.decrypted_secrets') = 0
     OR NOT pg_catalog.has_function_privilege('service_role', v_probe, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_probe, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_probe, 'EXECUTE')
     OR pg_catalog.has_function_privilege('supabase_auth_admin', v_probe, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('postgres', v_probe, 'EXECUTE') THEN
    RAISE EXCEPTION 'Provider probe RPC must remain service-role-only and postgres-owned.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = v_readiness
      AND prosecdef IS TRUE
      AND proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'Custody readiness RPC security-definer/owner/search-path contract is invalid.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc
    WHERE oid = v_probe
      AND prosecdef IS TRUE
      AND proconfig @> ARRAY['search_path=""']::text[]
      AND pg_catalog.pg_get_userbyid(proowner) = 'postgres'
  ) THEN
    RAISE EXCEPTION 'Provider probe RPC security-definer/owner/search-path contract is invalid.';
  END IF;
END;
$verify$;

COMMIT;
