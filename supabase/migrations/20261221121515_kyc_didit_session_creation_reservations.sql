-- Serialize billable Didit session creation before calling the provider.
-- No user PII or identity document data is stored in this reservation table.
BEGIN;

CREATE TABLE IF NOT EXISTS public.kyc_session_initiation_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  actor_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  lease_token UUID,
  status TEXT NOT NULL DEFAULT 'RESERVED'
    CHECK (status IN ('RESERVED', 'COMPLETED', 'FAILED', 'EXPIRED')),
  lease_expires_at TIMESTAMPTZ,
  provider_session_id TEXT UNIQUE,
  failure_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT kyc_session_initiation_reservation_lease_state CHECK (
    (status = 'RESERVED' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR
    (status <> 'RESERVED' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CONSTRAINT kyc_session_initiation_reservation_provider_session CHECK (
    provider_session_id IS NULL OR length(provider_session_id) BETWEEN 1 AND 512
  ),
  CONSTRAINT kyc_session_initiation_reservation_failure_code CHECK (
    failure_code IS NULL OR failure_code IN (
      'PROVIDER_REQUEST_FAILED',
      'PROVIDER_RESPONSE_INVALID',
      'PROVIDER_SESSION_UNTRUSTED',
      'PROVIDER_SESSION_REGISTRATION_FAILED',
      'REQUEST_ABORTED'
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_kyc_session_initiation_one_active_per_user
  ON public.kyc_session_initiation_reservations(user_id)
  WHERE status = 'RESERVED';

CREATE INDEX IF NOT EXISTS idx_kyc_session_initiation_reservations_created_at
  ON public.kyc_session_initiation_reservations(created_at DESC);

ALTER TABLE public.kyc_session_initiation_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kyc_session_initiation_reservations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.kyc_session_initiation_reservations FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.reserve_didit_kyc_session_initiation(
  p_user_id UUID,
  p_actor_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_reservation public.kyc_session_initiation_reservations%ROWTYPE;
  v_attempts INTEGER;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server execution required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid KYC reservation actor.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_actor_id) THEN
    RAISE EXCEPTION 'KYC reservation actor does not exist.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_id IS DISTINCT FROM p_user_id
     AND NOT public.is_active_admin_identity(p_actor_id) THEN
    RAISE EXCEPTION 'Only the target user or a full active administrator may initiate KYC.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('didit-kyc-session-initiation:' || p_user_id::text, 0)
  );

  -- Expire only this user's stale reservation. The lease token fences a late
  -- request from completing after a subsequent request has acquired a new lease.
  UPDATE public.kyc_session_initiation_reservations
     SET status = 'EXPIRED',
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = v_now,
         failure_code = NULL
   WHERE user_id = p_user_id
     AND status = 'RESERVED'
     AND lease_expires_at <= v_now;

  PERFORM 1
    FROM public.profiles p
   WHERE p.id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  -- Apply the existing review timeout and support-controlled retry policy
  -- before authorizing another billable provider session.
  PERFORM public.check_kyc_review_timeout(p_user_id);

  SELECT p.*
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'user_not_found');
  END IF;

  IF COALESCE(v_profile.is_banned, false)
     OR pg_catalog.lower(COALESCE(v_profile.kyc_status, '')) = 'banned' THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'user_banned');
  END IF;

  IF COALESCE(v_profile.is_suspended, false)
     OR COALESCE(v_profile.is_on_hold, false)
     OR pg_catalog.lower(COALESCE(v_profile.status, '')) IN
       ('banned', 'suspended', 'disabled', 'deleted', 'inactive', 'on_hold', 'hold') THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'account_restricted');
  END IF;

  IF pg_catalog.lower(COALESCE(v_profile.kyc_status, '')) IN ('approved', 'verified')
     OR COALESCE(v_profile.is_verified, false)
     OR COALESCE(v_profile.id_verified, false) THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'already_verified');
  END IF;

  IF pg_catalog.lower(COALESCE(v_profile.kyc_status, '')) IN
       ('in_review', 'under_review', 'pending_review') THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'already_in_review');
  END IF;

  v_attempts := GREATEST(
    COALESCE(v_profile.kyc_attempts, 0),
    COALESCE(v_profile.kyc_retry_count, 0)
  );

  IF COALESCE(v_profile.is_kyc_locked, false)
     OR v_attempts >= 3
     OR pg_catalog.lower(COALESCE(v_profile.kyc_status, '')) IN
       ('permanently_rejected', 'support_required') THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'max_attempts_exceeded');
  END IF;

  SELECT r.*
    INTO v_reservation
    FROM public.kyc_session_initiation_reservations r
   WHERE r.user_id = p_user_id
     AND r.status = 'RESERVED'
     AND r.lease_expires_at > v_now
   FOR UPDATE;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false,
      'error', 'initiation_in_progress',
      'retry_after', v_reservation.lease_expires_at
    );
  END IF;

  INSERT INTO public.kyc_session_initiation_reservations (
    user_id, actor_id, lease_token, status, lease_expires_at, created_at, updated_at
  )
  VALUES (
    p_user_id, p_actor_id, gen_random_uuid(), 'RESERVED',
    v_now + INTERVAL '90 seconds', v_now, v_now
  )
  RETURNING * INTO v_reservation;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'reservation_id', v_reservation.id,
    'lease_token', v_reservation.lease_token,
    'lease_expires_at', v_reservation.lease_expires_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_didit_kyc_session_initiation(
  p_reservation_id UUID,
  p_lease_token UUID,
  p_user_id UUID,
  p_actor_id UUID,
  p_session_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reservation public.kyc_session_initiation_reservations%ROWTYPE;
  v_result JSONB;
  v_now TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server execution required.' USING ERRCODE = '42501';
  END IF;

  IF p_reservation_id IS NULL OR p_lease_token IS NULL OR p_user_id IS NULL
     OR p_actor_id IS NULL OR p_session_id IS NULL
     OR pg_catalog.length(p_session_id) > 512
     OR p_session_id ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Invalid KYC reservation finalization request.' USING ERRCODE = '22023';
  END IF;

  SELECT r.*
    INTO v_reservation
    FROM public.kyc_session_initiation_reservations r
   WHERE r.id = p_reservation_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_reservation.user_id IS DISTINCT FROM p_user_id
     OR v_reservation.actor_id IS DISTINCT FROM p_actor_id
     OR v_reservation.lease_token IS DISTINCT FROM p_lease_token
     OR v_reservation.status <> 'RESERVED'
     OR v_reservation.lease_expires_at <= v_now THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'error', 'initiation_reservation_expired');
  END IF;

  -- The existing secure RPC performs the final identity/session uniqueness,
  -- actor authorization, attempt limit, profile lock, and KYC history insert.
  v_result := public.initiate_didit_kyc_secure(p_user_id, p_session_id, p_actor_id);

  IF COALESCE(v_result ->> 'success', 'false') = 'true' THEN
    UPDATE public.kyc_session_initiation_reservations
       SET status = 'COMPLETED',
           provider_session_id = p_session_id,
           lease_token = NULL,
           lease_expires_at = NULL,
           completed_at = v_now,
           updated_at = v_now,
           failure_code = NULL
     WHERE id = p_reservation_id
       AND status = 'RESERVED'
       AND lease_token = p_lease_token;

    RETURN v_result || pg_catalog.jsonb_build_object('reservation_id', p_reservation_id);
  END IF;

  UPDATE public.kyc_session_initiation_reservations
     SET status = 'FAILED',
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = v_now,
         failure_code = 'PROVIDER_SESSION_REGISTRATION_FAILED'
   WHERE id = p_reservation_id
     AND status = 'RESERVED'
     AND lease_token = p_lease_token;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finish_didit_kyc_session_initiation(
  p_reservation_id UUID,
  p_lease_token UUID,
  p_failure_code TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_rows INTEGER;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted server execution required.' USING ERRCODE = '42501';
  END IF;

  IF p_reservation_id IS NULL OR p_lease_token IS NULL
     OR p_failure_code IS NULL
     OR p_failure_code NOT IN (
       'PROVIDER_REQUEST_FAILED',
       'PROVIDER_RESPONSE_INVALID',
       'PROVIDER_SESSION_UNTRUSTED',
       'PROVIDER_SESSION_REGISTRATION_FAILED',
       'REQUEST_ABORTED'
     ) THEN
    RAISE EXCEPTION 'Invalid KYC reservation release request.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.kyc_session_initiation_reservations
     SET status = 'FAILED',
         lease_token = NULL,
         lease_expires_at = NULL,
         updated_at = clock_timestamp(),
         failure_code = p_failure_code
   WHERE id = p_reservation_id
     AND status = 'RESERVED'
     AND lease_token = p_lease_token;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

REVOKE ALL ON FUNCTION public.reserve_didit_kyc_session_initiation(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_didit_kyc_session_initiation(UUID, UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_didit_kyc_session_initiation(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_didit_kyc_session_initiation(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_didit_kyc_session_initiation(UUID, UUID, UUID, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_didit_kyc_session_initiation(UUID, UUID, TEXT) TO service_role;

COMMIT;
