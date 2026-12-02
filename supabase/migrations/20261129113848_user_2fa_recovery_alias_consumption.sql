-- Step 86: consume legacy/current recovery-code aliases atomically as one logical code.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.user_2fa_recovery_codes') IS NULL
     OR to_regclass('public.user_security_audit_logs') IS NULL
     OR to_regprocedure('public.consume_user_2fa_recovery_code_with_audit(uuid,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'User recovery-code schema or canonical consume procedure is missing.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.consume_user_2fa_recovery_code_with_audit(
  p_user_id UUID,
  p_code_hash TEXT,
  p_context TEXT DEFAULT '2fa_verification',
  p_legacy_code_hash TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_rows INTEGER;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted user 2FA server execution required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL
     OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
     OR (p_legacy_code_hash IS NOT NULL AND p_legacy_code_hash !~ '^[0-9a-f]{64}$')
     OR p_context IS NULL OR length(p_context) < 1 OR length(p_context) > 64
     OR p_context !~ '^[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'Invalid recovery-code consumption request.'
      USING ERRCODE = '22023';
  END IF;

  -- Current HMAC and legacy SHA-256 are two stored aliases for the same
  -- user-supplied recovery value during migration. Consume every matching
  -- alias in one statement; audit once. The partial unique index bounds this
  -- to at most one row per hash, so 1 or 2 rows is the only valid outcome.
  UPDATE public.user_2fa_recovery_codes
     SET used_at = v_now
   WHERE user_id = p_user_id
     AND code_hash IN (p_code_hash, p_legacy_code_hash)
     AND used_at IS NULL
     AND invalidated_at IS NULL;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN false;
  END IF;
  IF v_rows > 2 THEN
    RAISE EXCEPTION 'Recovery-code hash matched an unexpected number of active aliases.'
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.user_security_audit_logs (user_id, action, details, created_at)
  VALUES (
    p_user_id,
    '2fa_recovery_code_used',
    pg_catalog.jsonb_build_object(
      'context', p_context,
      'matched_alias_count', v_rows
    ),
    v_now
  );

  RETURN true;
END;
$function$;

ALTER FUNCTION public.consume_user_2fa_recovery_code_with_audit(uuid,text,text,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.consume_user_2fa_recovery_code_with_audit(uuid,text,text,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_user_2fa_recovery_code_with_audit(uuid,text,text,text)
  TO service_role, postgres;

COMMIT;
