BEGIN;

CREATE OR REPLACE FUNCTION public.get_wallet_tron_provider_api_key()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required' USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT decrypted_secret
    FROM vault.decrypted_secrets
    WHERE name = 'wayones_tron_api_key'
    LIMIT 1
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_wallet_tron_provider_api_key()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_wallet_tron_provider_api_key()
  TO service_role;

COMMENT ON FUNCTION public.get_wallet_tron_provider_api_key() IS
  'Returns only the TronGrid API key to service-role Edge Functions for the TRON-PRO-API-KEY header; never log or persist the returned value.';

COMMIT;
