-- WAYONES KYC Personal-Data Minimisation & Atomic Fingerprint Persistence
-- Forward-only migration:
-- 1. Updates public.apply_didit_webhook_state (preserving its exact 9-parameter signature)
--    so raw id_document_number and unnecessary street addresses are NEVER written to public.profiles.
-- 2. Atomically persists keyed HMAC-SHA256 document fingerprints into private service-role-only
--    public.kyc_identity_fingerprints inside the same transaction as profile + verification updates,
--    and strips document_fingerprint_hash from kyc_verifications.vendor_data.
-- 3. Prevents out-of-order/delayed non-kyc_expired webhooks from downgrading an already-approved user.

UPDATE public.profiles
   SET id_document_number = NULL
 WHERE id_document_number IS NOT NULL;

CREATE OR REPLACE FUNCTION public.apply_didit_webhook_state(
  p_user_id UUID,
  p_session_id TEXT,
  p_event_key TEXT,
  p_payload_digest TEXT,
  p_lease_token UUID,
  p_profile_patch JSONB,
  p_verification_status public.kyc_status_enum,
  p_decision JSONB,
  p_vendor_data JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_profile_patch public.profiles%ROWTYPE;
  v_existing_profile public.profiles%ROWTYPE;
  v_rows INTEGER;
  v_event_id BIGINT;
  v_kyc_id UUID;
  v_doc_fingerprint_hash TEXT;
  v_clean_vendor_data JSONB;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server execution required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_session_id IS NULL OR pg_catalog.btrim(p_session_id) = ''
     OR p_event_key IS NULL OR pg_catalog.btrim(p_event_key) = ''
     OR p_payload_digest IS NULL OR p_payload_digest !~ '^[0-9a-f]{64}$'
     OR p_lease_token IS NULL OR p_verification_status IS NULL
     OR p_profile_patch IS NULL OR pg_catalog.jsonb_typeof(p_profile_patch) <> 'object'
     OR p_decision IS NULL OR pg_catalog.jsonb_typeof(p_decision) <> 'object'
     OR p_vendor_data IS NULL OR pg_catalog.jsonb_typeof(p_vendor_data) <> 'object' THEN
    RAISE EXCEPTION 'Invalid Didit state application request.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_object_keys(p_profile_patch) AS supplied(key)
     WHERE supplied.key NOT IN (
       'kyc_status', 'is_banned', 'status', 'is_suspended',
       'is_kyc_locked', 'is_verified', 'id_verified',
       'kyc_retry_count', 'kyc_attempts', 'kyc_last_attempt_at',
       'kyc_approved_at', 'suspension_reason', 'full_name',
       'date_of_birth', 'dob', 'country',
       'is_country_locked', 'updated_at'
     )
  ) THEN
    RAISE EXCEPTION 'KYC profile patch contains an unsupported or non-minimized field.'
      USING ERRCODE = '22023';
  END IF;

  v_doc_fingerprint_hash := NULLIF(pg_catalog.btrim(COALESCE(p_vendor_data ->> 'document_fingerprint_hash', '')), '');
  IF v_doc_fingerprint_hash IS NOT NULL AND v_doc_fingerprint_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid KYC document fingerprint format.'
      USING ERRCODE = '22023';
  END IF;
  v_clean_vendor_data := p_vendor_data - 'document_fingerprint_hash';

  -- The event's lease token is the database fencing authority.
  SELECT id
    INTO v_event_id
    FROM public.kyc_webhook_events
   WHERE session_id = p_session_id
     AND event_key = p_event_key
     AND payload_digest = p_payload_digest
     AND lease_token = p_lease_token
     AND status = 'PROCESSING'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Didit webhook event lease was lost or already finalized.'
      USING ERRCODE = '40001';
  END IF;

  -- Lock and re-validate the active profile/session binding before any mutation.
  SELECT p.*
    INTO v_existing_profile
    FROM public.profiles AS p
   WHERE p.id = p_user_id
     AND (p.didit_session_id = p_session_id OR p.kyc_vendor_session_id = p_session_id)
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Didit session is no longer bound to the expected profile.'
      USING ERRCODE = '42501';
  END IF;

  SELECT id
    INTO v_kyc_id
    FROM public.kyc_verifications
   WHERE session_id = p_session_id
     AND user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Didit verification row is missing or belongs to another user.'
      USING ERRCODE = '42501';
  END IF;

  -- Out-of-order protection: an already-approved KYC profile cannot be downgraded by
  -- a delayed in-progress/in-review/abandoned/declined event unless it is explicit KYC expiry.
  IF COALESCE(pg_catalog.lower(v_existing_profile.kyc_status), '') IN ('approved', 'verified')
     AND COALESCE(v_existing_profile.is_verified, false)
     AND COALESCE(v_existing_profile.id_verified, false)
     AND p_verification_status <> 'APPROVED'::public.kyc_status_enum
     AND p_verification_status <> 'EXPIRED'::public.kyc_status_enum THEN
    UPDATE public.kyc_webhook_events
       SET status = 'PROCESSED',
           lease_token = NULL,
           lease_expires_at = NULL,
           processed_at = NOW(),
           updated_at = NOW()
     WHERE id = v_event_id
       AND lease_token = p_lease_token
       AND status = 'PROCESSING';

    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'status', v_existing_profile.kyc_status,
      'processed', true,
      'ignored', 'already_approved'
    );
  END IF;

  v_profile_patch := pg_catalog.jsonb_populate_record(NULL::public.profiles, p_profile_patch);

  UPDATE public.profiles AS p
     SET kyc_status = COALESCE(v_profile_patch.kyc_status, p.kyc_status),
         is_banned = COALESCE(v_profile_patch.is_banned, p.is_banned),
         status = COALESCE(v_profile_patch.status, p.status),
         is_suspended = COALESCE(v_profile_patch.is_suspended, p.is_suspended),
         is_kyc_locked = COALESCE(v_profile_patch.is_kyc_locked, p.is_kyc_locked),
         is_verified = COALESCE(v_profile_patch.is_verified, p.is_verified),
         id_verified = COALESCE(v_profile_patch.id_verified, p.id_verified),
         kyc_retry_count = COALESCE(v_profile_patch.kyc_retry_count, p.kyc_retry_count),
         kyc_attempts = COALESCE(v_profile_patch.kyc_attempts, p.kyc_attempts),
         kyc_last_attempt_at = COALESCE(v_profile_patch.kyc_last_attempt_at, p.kyc_last_attempt_at),
         kyc_approved_at = COALESCE(v_profile_patch.kyc_approved_at, p.kyc_approved_at),
         suspension_reason = COALESCE(v_profile_patch.suspension_reason, p.suspension_reason),
         full_name = COALESCE(v_profile_patch.full_name, p.full_name),
         date_of_birth = COALESCE(v_profile_patch.date_of_birth, p.date_of_birth),
         dob = COALESCE(v_profile_patch.dob, p.dob),
         id_document_number = NULL,
         country = COALESCE(v_profile_patch.country, p.country),
         is_country_locked = COALESCE(v_profile_patch.is_country_locked, p.is_country_locked),
         updated_at = COALESCE(v_profile_patch.updated_at, NOW())
   WHERE p.id = p_user_id;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'KYC profile state update did not affect exactly one row.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_doc_fingerprint_hash IS NOT NULL THEN
    INSERT INTO public.kyc_identity_fingerprints (user_id, id_document_number_hash)
    VALUES (p_user_id, v_doc_fingerprint_hash)
    ON CONFLICT (user_id) DO UPDATE
      SET id_document_number_hash = EXCLUDED.id_document_number_hash;
  END IF;

  UPDATE public.kyc_verifications
     SET status = p_verification_status,
         decision = p_decision,
         vendor_data = v_clean_vendor_data,
         updated_at = NOW()
   WHERE id = v_kyc_id
     AND session_id = p_session_id
     AND user_id = p_user_id;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'KYC verification state update did not affect exactly one row.'
      USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.kyc_webhook_events
     SET status = 'PROCESSED',
         lease_token = NULL,
         lease_expires_at = NULL,
         processed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_event_id
     AND lease_token = p_lease_token
     AND status = 'PROCESSING';

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'KYC webhook event could not be finalized atomically.'
      USING ERRCODE = '40001';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'status', p_verification_status::TEXT,
    'processed', true
  );
END;
$function$;

ALTER FUNCTION public.apply_didit_webhook_state(
  UUID, TEXT, TEXT, TEXT, UUID, JSONB, public.kyc_status_enum, JSONB, JSONB
) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.apply_didit_webhook_state(
  UUID, TEXT, TEXT, TEXT, UUID, JSONB, public.kyc_status_enum, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_didit_webhook_state(
  UUID, TEXT, TEXT, TEXT, UUID, JSONB, public.kyc_status_enum, JSONB, JSONB
) TO service_role;
