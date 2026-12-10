BEGIN;

DO $preflight$
BEGIN
  IF pg_catalog.to_regclass('vault.secrets') IS NULL
     OR pg_catalog.to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE EXCEPTION 'Supabase Vault tables/views are required before installing custody secret access';
  END IF;

  IF pg_catalog.to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Expected service_role database role does not exist';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.get_wallet_custody_vault_secret(
  p_secret_name TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_secret_name TEXT;
  v_match_count BIGINT;
  v_secret_value TEXT;
BEGIN
  -- Fail closed unless called through the trusted backend service_role context.
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  v_secret_name := NULLIF(pg_catalog.btrim(p_secret_name), '');

  -- Explicit single-secret allowlist prevents arbitrary Vault reads from
  -- leaking unrelated platform, webhook, or database credentials.
  IF v_secret_name IS NULL OR v_secret_name NOT IN (
    'wayones_deposit_hd_mnemonic',
    'wayones_evm_hot_wallet_private_key',
    'wayones_tron_hot_wallet_private_key',
    'wayones_btc_hot_wallet_private_key',
    'wayones_ltc_hot_wallet_private_key',
    'wayones_evm_hot_wallet_address',
    'wayones_tron_hot_wallet_address',
    'wayones_btc_hot_wallet_address',
    'wayones_ltc_hot_wallet_address',
    'wayones_tron_api_key'
  ) THEN
    RAISE EXCEPTION 'Secret name is not on the wallet custody allowlist'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_match_count
  FROM vault.decrypted_secrets AS ds
  WHERE ds.name = v_secret_name;

  IF v_match_count > 1 THEN
    RAISE EXCEPTION 'Ambiguous duplicate custody secret record detected'
      USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(ds.decrypted_secret), '')
    INTO v_secret_value
  FROM vault.decrypted_secrets AS ds
  WHERE ds.name = v_secret_name
  LIMIT 1;

  RETURN v_secret_value;
END;
$function$;

ALTER FUNCTION public.get_wallet_custody_vault_secret(TEXT)
  OWNER TO postgres;

REVOKE ALL ON FUNCTION public.get_wallet_custody_vault_secret(TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_custody_vault_secret(TEXT)
  TO service_role;

COMMENT ON FUNCTION public.get_wallet_custody_vault_secret(TEXT) IS
  'Service-role-only, explicitly allowlisted Vault secret accessor for server/worker custody & TRON provider operations. Never cache, log, or expose returned values.';

COMMIT;
