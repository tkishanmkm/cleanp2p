-- Never release exportable signer secrets from the Vault RPC to the application service role.
-- This is a database-side backstop for older production application builds that do not
-- yet include the candidate's production custody-vault secret guard.
--
-- Public hot-wallet addresses and the read-only TRON provider API key remain available.
-- The underlying Vault secrets are retained; no secret value is selected or modified.

BEGIN;

DO $migration$
DECLARE
  v_signature regprocedure;
  v_definition text;
  v_owner text;
  v_security_definer boolean;
  v_config text[];
BEGIN
  v_signature := pg_catalog.to_regprocedure('public.get_wallet_custody_vault_secret(text)');
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_MISSING';
  END IF;

  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig
    INTO v_owner, v_security_definer, v_config
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_signature;

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_security_definer IS DISTINCT FROM TRUE
     OR v_config IS NULL
     OR NOT (v_config @> ARRAY['search_path=""']) THEN
    RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_OWNER_SECURITY_MODE_OR_SEARCH_PATH_MISMATCH';
  END IF;

  IF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
    RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_EXECUTE_ACL_MISMATCH';
  END IF;

  v_definition := pg_catalog.pg_get_functiondef(v_signature);
  IF pg_catalog.strpos(v_definition, 'CUSTODY_EXPORTABLE_SIGNING_DISABLED') = 0 THEN
    -- The current Supabase Vault grants service_role direct schema/table access.
    -- This hotfix assumes that exact baseline so the preflight fails closed on drift.
    IF NOT pg_catalog.has_schema_privilege('service_role', 'vault', 'USAGE')
       OR NOT pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'SELECT')
       OR NOT pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'DELETE')
       OR NOT pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'SELECT')
       OR NOT pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'DELETE')
       OR pg_catalog.has_schema_privilege('service_role', 'vault', 'CREATE')
       OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'INSERT')
       OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'UPDATE')
       OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'TRUNCATE')
       OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'REFERENCES')
       OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'TRIGGER')
       OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'INSERT')
       OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'UPDATE')
       OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'TRUNCATE')
       OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'REFERENCES')
       OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'TRIGGER')
       OR NOT pg_catalog.has_function_privilege('service_role', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
       OR NOT pg_catalog.has_function_privilege('service_role', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('anon', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
       OR pg_catalog.has_schema_privilege('anon', 'vault', 'USAGE')
       OR pg_catalog.has_schema_privilege('authenticated', 'vault', 'USAGE')
       OR pg_catalog.has_table_privilege('anon', 'vault.secrets', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'vault.secrets', 'SELECT') THEN
      RAISE EXCEPTION 'CUSTODY_VAULT_DIRECT_SERVICE_ROLE_ACL_PREFLIGHT_FAILED';
    END IF;

    IF pg_catalog.strpos(v_definition, 'auth.role() IS DISTINCT FROM ''service_role''') = 0
       OR pg_catalog.strpos(v_definition, 'current_setting(''role'', true) IS DISTINCT FROM ''service_role''') = 0
       OR pg_catalog.strpos(v_definition, 'v_secret_name := NULLIF(pg_catalog.btrim(p_secret_name)') = 0
       OR pg_catalog.strpos(v_definition, 'FROM vault.decrypted_secrets AS ds') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_deposit_hd_mnemonic''') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_evm_hot_wallet_private_key''') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_tron_hot_wallet_private_key''') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_btc_hot_wallet_private_key''') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_ltc_hot_wallet_private_key''') = 0
       OR pg_catalog.strpos(v_definition, '''wayones_tron_api_key''') = 0 THEN
      RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_DEFINITION_DRIFT; REFUSING TO REPLACE';
    END IF;
  END IF;
END;
$migration$;

CREATE OR REPLACE FUNCTION public.get_wallet_custody_vault_secret(p_secret_name text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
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

  IF v_secret_name IS NULL THEN
    RAISE EXCEPTION 'Secret name is not on the wallet custody allowlist'
      USING ERRCODE = '42501';
  END IF;

  -- Private keys and the seed phrase must never be exported to the Node.js
  -- application process. The key material remains in Vault for future
  -- controlled migration to a separately operated non-exportable signer.
  IF v_secret_name IN (
    'wayones_deposit_hd_mnemonic',
    'wayones_evm_hot_wallet_private_key',
    'wayones_tron_hot_wallet_private_key',
    'wayones_btc_hot_wallet_private_key',
    'wayones_ltc_hot_wallet_private_key'
  ) THEN
    RAISE EXCEPTION 'CUSTODY_EXPORTABLE_SIGNING_DISABLED' USING ERRCODE = '42501';
  END IF;

  -- Only public addresses and the read-only TRON provider API key remain
  -- available through the service-role RPC.
  IF v_secret_name NOT IN (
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

-- Do not permit the app's service_role to read, mutate, or invoke objects in
-- Vault directly. Public SECURITY DEFINER wrappers below/above continue to
-- run with their postgres owner and are the only application access path.
REVOKE USAGE ON SCHEMA vault FROM service_role;
REVOKE SELECT, DELETE ON TABLE vault.secrets, vault.decrypted_secrets FROM service_role;
REVOKE EXECUTE ON FUNCTION vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea) FROM service_role;
REVOKE EXECUTE ON FUNCTION vault.create_secret(text,text,text,uuid) FROM service_role;
REVOKE EXECUTE ON FUNCTION vault.update_secret(uuid,text,text,text,uuid) FROM service_role;

DO $postflight$
DECLARE
  v_signature regprocedure;
  v_definition text;
  v_owner text;
  v_security_definer boolean;
  v_config text[];
  v_acl_snapshot jsonb;
BEGIN
  v_signature := pg_catalog.to_regprocedure('public.get_wallet_custody_vault_secret(text)');
  SELECT pg_catalog.pg_get_userbyid(p.proowner), p.prosecdef, p.proconfig,
         pg_catalog.pg_get_functiondef(p.oid)
    INTO v_owner, v_security_definer, v_config, v_definition
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_signature;

  v_acl_snapshot := pg_catalog.jsonb_build_object(
    'owner', v_owner,
    'security_definer', v_security_definer,
    'search_path_empty', COALESCE(v_config @> ARRAY['search_path=""'], FALSE),
    'vault_usage', pg_catalog.has_schema_privilege('service_role', 'vault', 'USAGE'),
    'secrets_select', pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'SELECT'),
    'secrets_delete', pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'DELETE'),
    'decrypted_select', pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'SELECT'),
    'decrypted_delete', pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'DELETE'),
    'decrypt_exec', pg_catalog.has_function_privilege('service_role', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE'),
    'create_exec', pg_catalog.has_function_privilege('service_role', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE'),
    'update_exec', pg_catalog.has_function_privilege('service_role', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
  );

  IF v_owner IS DISTINCT FROM 'postgres'
     OR v_security_definer IS DISTINCT FROM TRUE
     OR v_config IS NULL
     OR NOT (v_config @> ARRAY['search_path=""'])
     OR pg_catalog.strpos(v_definition, 'CUSTODY_EXPORTABLE_SIGNING_DISABLED') = 0
     OR pg_catalog.strpos(v_definition, 'IF v_secret_name IN (') = 0
     OR pg_catalog.strpos(v_definition, 'v_secret_name NOT IN (') = 0
     OR pg_catalog.strpos(v_definition, '''wayones_evm_hot_wallet_private_key''') = 0
     OR pg_catalog.strpos(v_definition, '''wayones_tron_api_key''') = 0
     OR pg_catalog.has_schema_privilege('service_role', 'vault', 'USAGE')
     OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'vault.secrets', 'DELETE')
     OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'SELECT')
     OR pg_catalog.has_table_privilege('service_role', 'vault.decrypted_secrets', 'DELETE')
     OR pg_catalog.has_function_privilege('service_role', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('service_role', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'vault._crypto_aead_det_decrypt(bytea,bytea,bigint,bytea,bytea)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'vault.create_secret(text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'vault.update_secret(uuid,text,text,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_POSTCONDITION_FAILED: %', v_acl_snapshot;
  END IF;

  IF NOT pg_catalog.has_function_privilege('service_role', v_signature, 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', v_signature, 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', v_signature, 'EXECUTE') THEN
    RAISE EXCEPTION 'CUSTODY_VAULT_SECRET_RPC_POSTCONDITION_ACL_FAILED';
  END IF;
END;
$postflight$;

COMMIT;