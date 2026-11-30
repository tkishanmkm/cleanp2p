-- Align every application and database KYC tier decision with the verified Didit result.
-- Preserve the existing SECURITY DEFINER boundary and service-role-only execution.
CREATE OR REPLACE FUNCTION public.get_user_kyc_tier(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_kyc_status text := 'none';
  v_is_verified boolean := false;
  v_id_verified boolean := false;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN 1;
  END IF;

  SELECT
    LOWER(BTRIM(COALESCE(kyc_status, 'none'))),
    COALESCE(is_verified, false),
    COALESCE(id_verified, false)
  INTO v_kyc_status, v_is_verified, v_id_verified
  FROM public.profiles
  WHERE id = p_user_id;

  IF v_kyc_status IN ('approved', 'verified')
     AND v_is_verified IS TRUE
     AND v_id_verified IS TRUE THEN
    RETURN 2;
  END IF;

  RETURN 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_kyc_tier(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_user_kyc_tier(uuid) TO service_role;
