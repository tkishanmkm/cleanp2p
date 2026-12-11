BEGIN;

-- Extend the canonical provisioning RPC without mutating any existing production
-- rows. The prior six-argument overload is retained for owner-only recovery but
-- is revoked from service_role so application code must supply all fingerprints.
DO $patch_wallet_provisioning$
DECLARE
  v_old_oid OID := pg_catalog.to_regprocedure(
    'public.provision_user_wallets_atomic(uuid,integer,text,text,text,text)'
  );
  v_old_definition TEXT;
  v_new_definition TEXT;
  v_old_fragment TEXT;
  v_new_fragment TEXT;
  v_occurrences INTEGER;
  v_owner TEXT;
  v_is_definer BOOLEAN;
  v_config TEXT[];
BEGIN
  IF v_old_oid IS NULL THEN
    RAISE EXCEPTION 'Canonical six-argument wallet provisioning RPC is missing';
  END IF;

  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO STRICT v_owner, v_is_definer, v_config
  FROM pg_catalog.pg_proc p
  WHERE p.oid = v_old_oid;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_is_definer IS DISTINCT FROM TRUE
     OR v_config IS DISTINCT FROM ARRAY['search_path=""']::TEXT[] THEN
    RAISE EXCEPTION 'Wallet provisioning RPC owner/security/search_path drift; refusing patch';
  END IF;

  -- Normalize Windows CRLF bodies before applying exact, reviewed anchors.
  v_old_definition := pg_catalog.replace(pg_catalog.pg_get_functiondef(v_old_oid), E'\r', '');
  v_new_definition := pg_catalog.replace(
    v_old_definition,
    'CREATE OR REPLACE FUNCTION public.provision_user_wallets_atomic(p_user_id uuid, p_wallet_index integer, p_evm_address text, p_tron_address text, p_btc_address text, p_ltc_address text)',
    'CREATE OR REPLACE FUNCTION public.provision_user_wallets_atomic(p_user_id uuid, p_wallet_index integer, p_evm_address text, p_tron_address text, p_btc_address text, p_ltc_address text, p_evm_xpub_fingerprint text, p_tron_xpub_fingerprint text, p_btc_xpub_fingerprint text, p_ltc_xpub_fingerprint text)'
  );

  IF v_new_definition = v_old_definition THEN
    RAISE EXCEPTION 'Wallet provisioning RPC signature did not match reviewed definition';
  END IF;

  v_old_fragment := E'    IF p_evm_address IS NULL OR length(trim(p_evm_address)) = 0 OR\n       p_tron_address IS NULL OR length(trim(p_tron_address)) = 0 OR\n       p_btc_address IS NULL OR length(trim(p_btc_address)) = 0 OR\n       p_ltc_address IS NULL OR length(trim(p_ltc_address)) = 0 THEN\n        RAISE EXCEPTION ''All 4 supplied addresses (EVM, TRON, BTC, LTC) must be non-empty'';\n    END IF;\n\n    -- Ensure supplied addresses are distinct';
  v_new_fragment := E'    IF p_evm_address IS NULL OR length(trim(p_evm_address)) = 0 OR\n       p_tron_address IS NULL OR length(trim(p_tron_address)) = 0 OR\n       p_btc_address IS NULL OR length(trim(p_btc_address)) = 0 OR\n       p_ltc_address IS NULL OR length(trim(p_ltc_address)) = 0 THEN\n        RAISE EXCEPTION ''All 4 supplied addresses (EVM, TRON, BTC, LTC) must be non-empty'';\n    END IF;\n\n    IF p_evm_xpub_fingerprint IS NULL OR p_evm_xpub_fingerprint !~ ''^[0-9a-f]{8}$''\n       OR p_tron_xpub_fingerprint IS NULL OR p_tron_xpub_fingerprint !~ ''^[0-9a-f]{8}$''\n       OR p_btc_xpub_fingerprint IS NULL OR p_btc_xpub_fingerprint !~ ''^[0-9a-f]{8}$''\n       OR p_ltc_xpub_fingerprint IS NULL OR p_ltc_xpub_fingerprint !~ ''^[0-9a-f]{8}$'' THEN\n        RAISE EXCEPTION ''All four account xpub fingerprints must be lowercase 8-character BIP-32 fingerprints'';\n    END IF;\n\n    -- Ensure supplied addresses are distinct';
  IF pg_catalog.strpos(v_new_definition, v_old_fragment) = 0 THEN
    RAISE EXCEPTION 'Wallet provisioning address-validation anchor changed; refusing patch';
  END IF;
  v_new_definition := pg_catalog.replace(v_new_definition, v_old_fragment, v_new_fragment);

  -- Every canonical deposit_addresses SELECT must include the immutable
  -- fingerprint so retries reject missing or mismatched provenance.
  v_old_fragment := 'SELECT address, derivation_index, derivation_path, asset, chain, asset_symbol, network_code, asset_code INTO v_existing_da';
  v_new_fragment := 'SELECT address, derivation_index, derivation_path, asset, chain, asset_symbol, network_code, asset_code, xpub_fingerprint INTO v_existing_da';
  v_occurrences := (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, v_old_fragment, ''))) / pg_catalog.length(v_old_fragment);
  IF v_occurrences <> 4 THEN
    RAISE EXCEPTION 'Expected four canonical deposit-address identity lookups; found %', v_occurrences;
  END IF;
  v_new_definition := pg_catalog.replace(v_new_definition, v_old_fragment, v_new_fragment);

  v_new_definition := pg_catalog.replace(
    v_new_definition,
    'v_existing_da.asset_code IS DISTINCT FROM ''BTC'' THEN',
    'v_existing_da.asset_code IS DISTINCT FROM ''BTC'' OR v_existing_da.xpub_fingerprint IS DISTINCT FROM p_btc_xpub_fingerprint THEN'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    'v_existing_da.asset_code IS DISTINCT FROM ''ETH'' THEN',
    'v_existing_da.asset_code IS DISTINCT FROM ''ETH'' OR v_existing_da.xpub_fingerprint IS DISTINCT FROM p_evm_xpub_fingerprint THEN'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    'v_existing_da.asset_code IS DISTINCT FROM ''USDT'' THEN',
    'v_existing_da.asset_code IS DISTINCT FROM ''USDT'' OR v_existing_da.xpub_fingerprint IS DISTINCT FROM p_tron_xpub_fingerprint THEN'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    'v_existing_da.asset_code IS DISTINCT FROM ''LTC'' THEN',
    'v_existing_da.asset_code IS DISTINCT FROM ''LTC'' OR v_existing_da.xpub_fingerprint IS DISTINCT FROM p_ltc_xpub_fingerprint THEN'
  );

  v_old_fragment := 'asset_code, custody_provider, status, created_at, updated_at';
  v_new_fragment := 'asset_code, custody_provider, status, created_at, updated_at, xpub_fingerprint';
  v_occurrences := (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, v_old_fragment, ''))) / pg_catalog.length(v_old_fragment);
  IF v_occurrences <> 4 THEN
    RAISE EXCEPTION 'Expected four deposit-address INSERT column lists; found %', v_occurrences;
  END IF;
  v_new_definition := pg_catalog.replace(v_new_definition, v_old_fragment, v_new_fragment);

  v_new_definition := pg_catalog.replace(
    v_new_definition,
    '''BTC'', ''bitcoin'', ''BTC'', ''bitcoin'', ''BTC'', ''internal_hd'', ''active'', NOW(), NOW()',
    '''BTC'', ''bitcoin'', ''BTC'', ''bitcoin'', ''BTC'', ''internal_hd'', ''active'', NOW(), NOW(), p_btc_xpub_fingerprint'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    '''ETH'', ''ethereum'', ''ETH'', ''ethereum'', ''ETH'', ''internal_hd'', ''active'', NOW(), NOW()',
    '''ETH'', ''ethereum'', ''ETH'', ''ethereum'', ''ETH'', ''internal_hd'', ''active'', NOW(), NOW(), p_evm_xpub_fingerprint'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    '''USDT'', ''tron'', ''USDT'', ''TRC20'', ''USDT'', ''internal_hd'', ''active'', NOW(), NOW()',
    '''USDT'', ''tron'', ''USDT'', ''TRC20'', ''USDT'', ''internal_hd'', ''active'', NOW(), NOW(), p_tron_xpub_fingerprint'
  );
  v_new_definition := pg_catalog.replace(
    v_new_definition,
    '''LTC'', ''litecoin'', ''LTC'', ''litecoin'', ''LTC'', ''internal_hd'', ''active'', NOW(), NOW()',
    '''LTC'', ''litecoin'', ''LTC'', ''litecoin'', ''LTC'', ''internal_hd'', ''active'', NOW(), NOW(), p_ltc_xpub_fingerprint'
  );

  -- wallet_assets is the canonical customer balance table. Provision only
  -- zero-valued rows; never update an existing balance during wallet setup.
  v_old_fragment := '    -- 6. Fail-Closed user_deposit_addresses Provisioning';
  v_new_fragment := $asset_rows$
    INSERT INTO public.wallet_assets (
      user_id, asset_symbol, balance, locked_balance, reserved_balance,
      in_escrow, in_withdrawal, ad_reserved_balance, created_at, updated_at
    ) VALUES
      (p_user_id, 'BTC', 0, 0, 0, 0, 0, 0, NOW(), NOW()),
      (p_user_id, 'ETH', 0, 0, 0, 0, 0, 0, NOW(), NOW()),
      (p_user_id, 'LTC', 0, 0, 0, 0, 0, 0, NOW(), NOW()),
      (p_user_id, 'USDT', 0, 0, 0, 0, 0, 0, NOW(), NOW())
    ON CONFLICT (user_id, asset_symbol) DO NOTHING;

    -- 6. Fail-Closed user_deposit_addresses Provisioning$asset_rows$;
  IF pg_catalog.strpos(v_new_definition, v_old_fragment) = 0 THEN
    RAISE EXCEPTION 'Wallet asset insertion anchor changed; refusing patch';
  END IF;
  v_new_definition := pg_catalog.replace(v_new_definition, v_old_fragment, v_new_fragment);

  IF (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, 'p_evm_xpub_fingerprint', ''))) / pg_catalog.length('p_evm_xpub_fingerprint') <> 5
     OR (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, 'p_tron_xpub_fingerprint', ''))) / pg_catalog.length('p_tron_xpub_fingerprint') <> 5
     OR (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, 'p_btc_xpub_fingerprint', ''))) / pg_catalog.length('p_btc_xpub_fingerprint') <> 5
     OR (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, 'p_ltc_xpub_fingerprint', ''))) / pg_catalog.length('p_ltc_xpub_fingerprint') <> 5
     OR (pg_catalog.length(v_new_definition) - pg_catalog.length(pg_catalog.replace(v_new_definition, 'updated_at, xpub_fingerprint', ''))) / pg_catalog.length('updated_at, xpub_fingerprint') <> 4
     OR pg_catalog.strpos(v_new_definition, 'ON CONFLICT (user_id, asset_symbol) DO NOTHING') = 0 THEN
    RAISE EXCEPTION 'Fingerprint/zero-balance wallet provisioning patch failed verification';
  END IF;

  EXECUTE v_new_definition;
END;
$patch_wallet_provisioning$;

-- The legacy overload cannot bypass mandatory xpub-fingerprint persistence.
REVOKE ALL ON FUNCTION public.provision_user_wallets_atomic(uuid,integer,text,text,text,text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.provision_user_wallets_atomic(uuid,integer,text,text,text,text)
  TO postgres;

REVOKE ALL ON FUNCTION public.provision_user_wallets_atomic(uuid,integer,text,text,text,text,text,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_user_wallets_atomic(uuid,integer,text,text,text,text,text,text,text,text)
  TO service_role, postgres;

DO $verify_wallet_provisioning$
DECLARE
  v_oid OID := pg_catalog.to_regprocedure(
    'public.provision_user_wallets_atomic(uuid,integer,text,text,text,text,text,text,text,text)'
  );
BEGIN
  IF v_oid IS NULL
     OR NOT (SELECT p.prosecdef AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
                    AND p.proconfig = ARRAY['search_path=""']::TEXT[]
             FROM pg_catalog.pg_proc p WHERE p.oid = v_oid)
     OR pg_catalog.has_function_privilege('anon', v_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_oid, 'EXECUTE')
     OR NOT pg_catalog.has_function_privilege('service_role', v_oid, 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role',
          'public.provision_user_wallets_atomic(uuid,integer,text,text,text,text)'::regprocedure,
          'EXECUTE') THEN
    RAISE EXCEPTION 'Fingerprint-aware wallet provisioning RPC verification failed';
  END IF;
END;
$verify_wallet_provisioning$;

-- user_wallets is a legacy realtime compatibility surface, not the canonical
-- balance store. Keep its count as diagnostic metadata, but do not block
-- readiness when wallet_assets and chain wallet rows are correctly provisioned.
DO $patch_custody_readiness$
DECLARE
  v_oid OID := pg_catalog.to_regprocedure('public.get_wallet_custody_runtime_readiness()');
  v_definition TEXT;
  v_old TEXT := 'IF v_wallets = 0 OR v_wallet_assets = 0 OR v_user_wallets = 0 THEN';
  v_new TEXT := 'IF v_wallets = 0 OR v_wallet_assets = 0 THEN';
BEGIN
  IF v_oid IS NULL THEN
    RAISE EXCEPTION 'Custody readiness function is missing';
  END IF;
  v_definition := pg_catalog.pg_get_functiondef(v_oid);
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Custody readiness wallet fixture condition changed; refusing patch';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$patch_custody_readiness$;

COMMIT;
