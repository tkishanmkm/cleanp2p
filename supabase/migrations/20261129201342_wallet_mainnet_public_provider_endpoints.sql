BEGIN;

DO $public_provider_urls$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_eth_rpc_url') THEN
    PERFORM vault.create_secret('https://ethereum-rpc.publicnode.com','wayones_eth_rpc_url','Public Ethereum mainnet read-only JSON-RPC endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_eth_rpc_secondary_url') THEN
    PERFORM vault.create_secret('https://eth.drpc.org','wayones_eth_rpc_secondary_url','Independent public Ethereum mainnet read-only JSON-RPC endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_bsc_rpc_url') THEN
    PERFORM vault.create_secret('https://bsc-dataseed.bnbchain.org','wayones_bsc_rpc_url','Public BNB Smart Chain mainnet read-only JSON-RPC endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_bsc_rpc_secondary_url') THEN
    PERFORM vault.create_secret('https://bsc-dataseed.defibit.io','wayones_bsc_rpc_secondary_url','Independent public BNB Smart Chain mainnet read-only JSON-RPC endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_tron_rpc_url') THEN
    PERFORM vault.create_secret('https://api.trongrid.io','wayones_tron_rpc_url','TRON mainnet HTTP API base URL. Production API key is still required.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_btc_primary_api') THEN
    PERFORM vault.create_secret('https://mempool.space/api','wayones_btc_primary_api','Bitcoin mainnet read-only explorer API endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_btc_secondary_api') THEN
    PERFORM vault.create_secret('https://blockstream.info/api','wayones_btc_secondary_api','Independent Bitcoin mainnet read-only explorer API endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_ltc_primary_api') THEN
    PERFORM vault.create_secret('https://litecoinspace.org/api','wayones_ltc_primary_api','Litecoin mainnet read-only explorer API endpoint.',NULL);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.secrets WHERE name='wayones_ltc_secondary_api') THEN
    PERFORM vault.create_secret('https://api.blockcypher.com/v1/ltc/main','wayones_ltc_secondary_api','Independent Litecoin mainnet read-only API endpoint.',NULL);
  END IF;
END;
$public_provider_urls$;

CREATE OR REPLACE FUNCTION public.get_wallet_custody_runtime_readiness()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_users BIGINT;
  v_profiles BIGINT;
  v_wallets BIGINT;
  v_wallet_assets BIGINT;
  v_user_wallets BIGINT;
  v_active_deposit_addresses BIGINT;
  v_orphaned_deposit_addresses BIGINT;
  v_active_addresses_missing_fingerprint BIGINT;
  v_active_hot_wallet_config BIGINT;
  v_missing_provider_secrets TEXT[] := ARRAY[]::TEXT[];
  v_missing_custody_secrets TEXT[] := ARRAY[]::TEXT[];
  v_blockers TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  SELECT count(*) INTO v_auth_users FROM auth.users;
  SELECT count(*) INTO v_profiles FROM public.profiles;
  SELECT count(*) INTO v_wallets FROM public.wallets;
  SELECT count(*) INTO v_wallet_assets FROM public.wallet_assets;
  SELECT count(*) INTO v_user_wallets FROM public.user_wallets;

  SELECT count(*) INTO v_active_deposit_addresses
  FROM public.deposit_addresses
  WHERE is_active IS TRUE AND status = 'active';

  SELECT count(*) INTO v_orphaned_deposit_addresses
  FROM public.deposit_addresses
  WHERE is_active IS FALSE AND status = 'orphaned';

  SELECT count(*) INTO v_active_addresses_missing_fingerprint
  FROM public.deposit_addresses
  WHERE is_active IS TRUE
    AND status = 'active'
    AND (xpub_fingerprint IS NULL OR pg_catalog.btrim(xpub_fingerprint) = '');

  SELECT count(*) INTO v_active_hot_wallet_config
  FROM public.hot_wallet_config
  WHERE is_active IS TRUE;

  SELECT COALESCE(array_agg(required.name ORDER BY required.name), ARRAY[]::TEXT[])
    INTO v_missing_provider_secrets
  FROM (
    VALUES
      ('wayones_eth_rpc_url'),
      ('wayones_eth_rpc_secondary_url'),
      ('wayones_bsc_rpc_url'),
      ('wayones_bsc_rpc_secondary_url'),
      ('wayones_tron_rpc_url'),
      ('wayones_tron_api_key'),
      ('wayones_btc_primary_api'),
      ('wayones_btc_secondary_api'),
      ('wayones_ltc_primary_api'),
      ('wayones_ltc_secondary_api')
  ) AS required(name)
  WHERE NOT EXISTS (
    SELECT 1 FROM vault.secrets s WHERE s.name = required.name
  );

  SELECT COALESCE(array_agg(required.name ORDER BY required.name), ARRAY[]::TEXT[])
    INTO v_missing_custody_secrets
  FROM (
    VALUES
      ('wayones_deposit_hd_mnemonic'),
      ('wayones_evm_hot_wallet_private_key'),
      ('wayones_tron_hot_wallet_private_key'),
      ('wayones_btc_hot_wallet_private_key'),
      ('wayones_ltc_hot_wallet_private_key'),
      ('wayones_evm_hot_wallet_address'),
      ('wayones_tron_hot_wallet_address'),
      ('wayones_btc_hot_wallet_address'),
      ('wayones_ltc_hot_wallet_address')
  ) AS required(name)
  WHERE NOT EXISTS (
    SELECT 1 FROM vault.secrets s WHERE s.name = required.name
  );

  IF v_auth_users = 0 THEN v_blockers := array_append(v_blockers, 'NO_AUTH_USERS'); END IF;
  IF v_profiles = 0 THEN v_blockers := array_append(v_blockers, 'NO_PROFILES'); END IF;
  IF v_wallets = 0 OR v_wallet_assets = 0 OR v_user_wallets = 0 THEN
    v_blockers := array_append(v_blockers, 'NO_CUSTODIAL_WALLET_FIXTURES');
  END IF;
  IF v_active_deposit_addresses = 0 THEN
    v_blockers := array_append(v_blockers, 'NO_ACTIVE_OWNED_DEPOSIT_ADDRESSES');
  END IF;
  IF v_active_hot_wallet_config = 0 THEN
    v_blockers := array_append(v_blockers, 'NO_ACTIVE_HOT_WALLET_CONFIG');
  END IF;
  IF cardinality(v_missing_provider_secrets) > 0 THEN
    v_blockers := array_append(v_blockers, 'MISSING_MAINNET_PROVIDER_ENDPOINTS_OR_TRON_API_KEY');
  END IF;
  IF cardinality(v_missing_custody_secrets) > 0 THEN
    v_blockers := array_append(v_blockers, 'MISSING_CUSTODY_SIGNING_AND_ADDRESS_SECRETS');
  END IF;
  IF v_active_addresses_missing_fingerprint > 0 THEN
    v_blockers := array_append(v_blockers, 'ACTIVE_ADDRESS_XPUB_FINGERPRINT_MISSING');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', CASE WHEN cardinality(v_blockers) = 0 THEN 'ready' ELSE 'blocked' END,
    'blockers', to_jsonb(v_blockers),
    'missing_provider_secret_names', to_jsonb(v_missing_provider_secrets),
    'missing_custody_secret_names', to_jsonb(v_missing_custody_secrets),
    'provider_endpoints', pg_catalog.jsonb_build_object(
      'ethereum_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_eth_rpc_url'),
      'ethereum_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_eth_rpc_secondary_url'),
      'bsc_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_bsc_rpc_url'),
      'bsc_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_bsc_rpc_secondary_url'),
      'tron_base',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_tron_rpc_url'),
      'bitcoin_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_btc_primary_api'),
      'bitcoin_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_btc_secondary_api'),
      'litecoin_primary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_ltc_primary_api'),
      'litecoin_secondary',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='wayones_ltc_secondary_api'),
      'tron_api_key_present',EXISTS(SELECT 1 FROM vault.secrets WHERE name='wayones_tron_api_key')
    ),
    'counts', pg_catalog.jsonb_build_object(
      'auth_users', v_auth_users,
      'profiles', v_profiles,
      'wallets', v_wallets,
      'wallet_assets', v_wallet_assets,
      'user_wallets', v_user_wallets,
      'active_owned_deposit_addresses', v_active_deposit_addresses,
      'orphaned_deposit_addresses', v_orphaned_deposit_addresses,
      'active_addresses_missing_xpub_fingerprint', v_active_addresses_missing_fingerprint,
      'active_hot_wallet_config', v_active_hot_wallet_config
    ),
    'financial_mutations', 0,
    'broadcasts', 0
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_wallet_custody_runtime_readiness()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_custody_runtime_readiness()
  TO service_role;

COMMIT;
