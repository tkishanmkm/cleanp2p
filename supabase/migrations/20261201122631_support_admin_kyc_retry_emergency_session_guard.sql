-- Bind every new Support Admin KYC retry grant to a live, 2FA-verified emergency session.
-- Historical rows are preserved; new rows must carry the session ID.
BEGIN;

ALTER TABLE public.support_admin_kyc_retry_grants
  ADD COLUMN emergency_session_id uuid;

ALTER TABLE public.support_admin_kyc_retry_grants
  ADD CONSTRAINT support_admin_kyc_retry_grants_emergency_session_required
  CHECK (emergency_session_id IS NOT NULL) NOT VALID,
  ADD CONSTRAINT support_admin_kyc_retry_grants_emergency_session_fk
  FOREIGN KEY (emergency_session_id)
  REFERENCES public.support_admin_emergency_sessions(id)
  ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE public.support_admin_kyc_retry_grants
  VALIDATE CONSTRAINT support_admin_kyc_retry_grants_emergency_session_required;
ALTER TABLE public.support_admin_kyc_retry_grants
  VALIDATE CONSTRAINT support_admin_kyc_retry_grants_emergency_session_fk;
ALTER TABLE public.support_admin_kyc_retry_grants
  ALTER COLUMN emergency_session_id SET NOT NULL;

CREATE INDEX support_admin_kyc_retry_grants_emergency_session_idx
  ON public.support_admin_kyc_retry_grants(emergency_session_id);

-- Remove the old 4-argument RPC so there is no session-less service-role path.
DROP FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, text);

CREATE FUNCTION public.grant_support_admin_kyc_retries(
  p_support_admin_id uuid,
  p_emergency_session_id uuid,
  p_target_user_id uuid,
  p_request_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_grant public.support_admin_grants%ROWTYPE;
  v_actor public.profiles%ROWTYPE;
  v_session public.support_admin_emergency_sessions%ROWTYPE;
  v_target public.profiles%ROWTYPE;
  v_previous_attempts integer;
  v_new_kyc_status text;
  v_grant_id uuid;
  v_existing public.support_admin_kyc_retry_grants%ROWTYPE;
  v_now timestamptz;
BEGIN
  IF coalesce(auth.jwt() ->> 'role', '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend required.' USING ERRCODE = '42501';
  END IF;

  IF p_support_admin_id IS NULL
     OR p_emergency_session_id IS NULL
     OR p_target_user_id IS NULL
     OR p_request_id IS NULL
     OR p_support_admin_id = p_target_user_id
     OR p_reason IS NULL
     OR length(btrim(p_reason)) < 10
     OR length(btrim(p_reason)) > 2000 THEN
    RAISE EXCEPTION 'A valid support admin, emergency session, target, request ID and reason are required.'
      USING ERRCODE = '22023';
  END IF;

  -- Preserve the established actor -> grant lock order used by emergency activation.
  SELECT * INTO v_actor
    FROM public.profiles
   WHERE id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND
     OR lower(coalesce(v_actor.status::text, '')) <> 'active'
     OR lower(coalesce(v_actor.account_status, 'active')) <> 'active'
     OR coalesce(v_actor.is_banned, false)
     OR coalesce(v_actor.is_suspended, false)
     OR coalesce(v_actor.is_restricted, false)
     OR coalesce(v_actor.is_on_hold, false)
     OR coalesce(v_actor.is_emergency_frozen, false)
     OR coalesce(v_actor.is_minor_restricted, false)
     OR NOT (
       coalesce(v_actor.admin_2fa_enabled, false)
       OR coalesce(v_actor.is_2fa_enabled, false)
       OR coalesce(v_actor.is_mfa_enabled, false)
       OR coalesce(v_actor.two_factor_enabled, false)
     )
     OR public.is_active_full_admin_actor(p_support_admin_id) THEN
    RAISE EXCEPTION 'An active, 2FA-enrolled Support Admin identity is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_grant
    FROM public.support_admin_grants
   WHERE user_id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND OR NOT v_grant.is_enabled THEN
    RAISE EXCEPTION 'Support Admin access is disabled.' USING ERRCODE = '42501';
  END IF;

  -- Lock and independently validate the exact session supplied by the server.
  v_now := clock_timestamp();
  SELECT * INTO v_session
    FROM public.support_admin_emergency_sessions
   WHERE id = p_emergency_session_id
     AND support_admin_id = p_support_admin_id
     AND revoked_at IS NULL
     AND expires_at > v_now
     AND two_factor_verified_at IS NOT NULL
     AND two_factor_verified_at >= activated_at - interval '90 seconds'
     AND two_factor_verified_at <= activated_at + interval '10 seconds'
   FOR UPDATE;
  IF NOT FOUND OR v_session.expires_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'An active, unrevoked, 2FA-verified emergency session belonging to this Support Admin is required.'
      USING ERRCODE = '42501';
  END IF;

  -- Replay is permitted only within the same still-active emergency session.
  SELECT * INTO v_existing
    FROM public.support_admin_kyc_retry_grants
   WHERE support_admin_id = p_support_admin_id
     AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.target_user_id <> p_target_user_id
       OR v_existing.reason <> btrim(p_reason)
       OR v_existing.emergency_session_id <> p_emergency_session_id THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different KYC retry grant or emergency session.'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'success', true,
      'grant_id', v_existing.id,
      'idempotent_replay', true,
      'granted_attempts', 3
    );
  END IF;

  SELECT * INTO v_target
    FROM public.profiles
   WHERE id = p_target_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user was not found.' USING ERRCODE = 'P0002';
  END IF;

  IF coalesce(v_target.is_banned, false)
     OR coalesce(v_target.is_suspended, false)
     OR coalesce(v_target.is_on_hold, false)
     OR coalesce(v_target.is_emergency_frozen, false)
     OR lower(coalesce(v_target.status::text, '')) <> 'active'
     OR lower(coalesce(v_target.account_status, 'active')) NOT IN ('active', 'verified') THEN
    RAISE EXCEPTION 'KYC retry grants are unavailable for an inactive or blocked account.'
      USING ERRCODE = '42501';
  END IF;

  IF public.is_active_full_admin_actor(p_target_user_id)
     OR lower(coalesce(v_target.role::text, '')) = 'admin'
     OR coalesce(v_target.is_admin, false)
     OR coalesce(v_target.is_admin_account, false)
     OR EXISTS (
       SELECT 1 FROM public.app_admins a WHERE a.user_id = p_target_user_id
     ) THEN
    RAISE EXCEPTION 'Support Admins cannot grant KYC retries to administrator accounts.'
      USING ERRCODE = '42501';
  END IF;

  IF lower(coalesce(v_target.kyc_status, '')) IN ('approved', 'verified')
     OR coalesce(v_target.is_verified, false)
     OR coalesce(v_target.id_verified, false) THEN
    RAISE EXCEPTION 'KYC is already approved; retry allowance cannot be changed.'
      USING ERRCODE = '22023';
  END IF;

  v_previous_attempts := greatest(
    coalesce(v_target.kyc_attempts, 0),
    coalesce(v_target.kyc_retry_count, 0)
  );
  IF NOT coalesce(v_target.is_kyc_locked, false)
     AND v_previous_attempts < 3
     AND lower(coalesce(v_target.kyc_status, '')) NOT IN ('permanently_rejected', 'support_required') THEN
    RAISE EXCEPTION 'KYC retry allowance has not been exhausted.'
      USING ERRCODE = '22023';
  END IF;

  v_new_kyc_status := CASE
    WHEN lower(coalesce(v_target.kyc_status, '')) IN ('permanently_rejected', 'support_required') THEN 'rejected'
    ELSE coalesce(v_target.kyc_status, 'not_started')
  END;

  INSERT INTO public.support_admin_kyc_retry_grants (
    support_admin_id,
    emergency_session_id,
    target_user_id,
    request_id,
    reason,
    previous_kyc_status,
    previous_attempt_count,
    previous_is_kyc_locked,
    granted_attempts,
    new_kyc_status,
    new_attempt_count,
    new_is_kyc_locked,
    created_at
  ) VALUES (
    p_support_admin_id,
    p_emergency_session_id,
    p_target_user_id,
    p_request_id,
    btrim(p_reason),
    v_target.kyc_status,
    v_previous_attempts,
    coalesce(v_target.is_kyc_locked, false),
    3,
    v_new_kyc_status,
    0,
    false,
    v_now
  ) RETURNING id INTO v_grant_id;

  UPDATE public.profiles
     SET kyc_attempts = 0,
         kyc_retry_count = 0,
         is_kyc_locked = false,
         kyc_retry_after = NULL,
         didit_session_id = NULL,
         kyc_vendor_session_id = NULL,
         kyc_status = v_new_kyc_status,
         updated_at = v_now
   WHERE id = p_target_user_id;

  INSERT INTO public.support_admin_activity (
    support_admin_id,
    emergency_session_id,
    action,
    target_type,
    target_id,
    outcome,
    details,
    created_at
  ) VALUES (
    p_support_admin_id,
    p_emergency_session_id,
    'GRANT_KYC_RETRY_ALLOWANCE',
    'user',
    p_target_user_id::text,
    'succeeded',
    jsonb_build_object(
      'grant_id', v_grant_id,
      'request_id', p_request_id,
      'reason', btrim(p_reason),
      'previous_attempt_count', v_previous_attempts,
      'granted_attempts', 3,
      'previous_kyc_status', v_target.kyc_status,
      'previous_is_kyc_locked', coalesce(v_target.is_kyc_locked, false),
      'new_attempt_count', 0,
      'new_kyc_status', v_new_kyc_status,
      'new_is_kyc_locked', false,
      'emergency_session_id', p_emergency_session_id
    ),
    v_now
  );

  RETURN jsonb_build_object(
    'success', true,
    'grant_id', v_grant_id,
    'idempotent_replay', false,
    'granted_attempts', 3
  );
END;
$function$;

ALTER FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, uuid, text)
  TO service_role, postgres;

COMMIT;
