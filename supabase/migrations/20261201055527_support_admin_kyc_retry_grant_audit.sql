BEGIN;

CREATE TABLE IF NOT EXISTS public.support_admin_kyc_retry_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  support_admin_id uuid NOT NULL REFERENCES public.support_admin_grants(user_id) ON DELETE RESTRICT,
  target_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  request_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 10 AND 2000),
  previous_kyc_status text,
  previous_attempt_count integer NOT NULL CHECK (previous_attempt_count >= 0),
  previous_is_kyc_locked boolean NOT NULL,
  granted_attempts integer NOT NULL DEFAULT 3 CHECK (granted_attempts = 3),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT support_admin_kyc_retry_grants_request_unique UNIQUE (support_admin_id, request_id)
);
CREATE INDEX IF NOT EXISTS support_admin_kyc_retry_grants_target_idx
  ON public.support_admin_kyc_retry_grants(target_user_id, created_at DESC);
ALTER TABLE public.support_admin_kyc_retry_grants OWNER TO postgres;
ALTER TABLE public.support_admin_kyc_retry_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.support_admin_kyc_retry_grants FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT SELECT, INSERT ON TABLE public.support_admin_kyc_retry_grants TO service_role;

CREATE OR REPLACE FUNCTION public.prevent_support_admin_kyc_retry_grant_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'KYC retry grant audit records are immutable.' USING ERRCODE = '42501';
END;
$function$;
ALTER FUNCTION public.prevent_support_admin_kyc_retry_grant_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_support_admin_kyc_retry_grant_mutation() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER support_admin_kyc_retry_grants_immutable
  BEFORE UPDATE OR DELETE ON public.support_admin_kyc_retry_grants
  FOR EACH ROW EXECUTE FUNCTION public.prevent_support_admin_kyc_retry_grant_mutation();

CREATE OR REPLACE FUNCTION public.grant_support_admin_kyc_retries(
  p_support_admin_id uuid,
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
  v_target public.profiles%ROWTYPE;
  v_previous_attempts integer;
  v_grant_id uuid;
  v_existing public.support_admin_kyc_retry_grants%ROWTYPE;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend required.' USING ERRCODE = '42501';
  END IF;
  IF p_support_admin_id IS NULL OR p_target_user_id IS NULL OR p_request_id IS NULL
     OR p_support_admin_id = p_target_user_id
     OR p_reason IS NULL OR length(btrim(p_reason)) < 10 OR length(btrim(p_reason)) > 2000 THEN
    RAISE EXCEPTION 'A valid support admin, target, request ID and reason are required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
    FROM public.support_admin_kyc_retry_grants
   WHERE support_admin_id = p_support_admin_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_existing.target_user_id <> p_target_user_id OR v_existing.reason <> btrim(p_reason) THEN
      RAISE EXCEPTION 'Idempotency key was already used for a different KYC retry grant.' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('success', true, 'grant_id', v_existing.id, 'idempotent_replay', true, 'granted_attempts', 3);
  END IF;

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
     OR public.is_active_full_admin_actor(p_support_admin_id) THEN
    RAISE EXCEPTION 'An active Support Admin identity is required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_grant
    FROM public.support_admin_grants
   WHERE user_id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND OR NOT v_grant.is_enabled THEN
    RAISE EXCEPTION 'Support Admin access is disabled.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_target
    FROM public.profiles
   WHERE id = p_target_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF public.is_active_full_admin_actor(p_target_user_id)
     OR lower(coalesce(v_target.role::text, '')) = 'admin'
     OR coalesce(v_target.is_admin, false)
     OR coalesce(v_target.is_admin_account, false)
     OR EXISTS (SELECT 1 FROM public.app_admins a WHERE a.user_id = p_target_user_id) THEN
    RAISE EXCEPTION 'Support Admins cannot grant KYC retries to administrator accounts.' USING ERRCODE = '42501';
  END IF;
  IF lower(coalesce(v_target.kyc_status, '')) IN ('approved', 'verified')
     OR coalesce(v_target.is_verified, false)
     OR coalesce(v_target.id_verified, false) THEN
    RAISE EXCEPTION 'KYC is already approved; retry allowance cannot be changed.' USING ERRCODE = '22023';
  END IF;

  v_previous_attempts := greatest(coalesce(v_target.kyc_attempts, 0), coalesce(v_target.kyc_retry_count, 0));
  IF NOT coalesce(v_target.is_kyc_locked, false)
     AND v_previous_attempts < 3
     AND lower(coalesce(v_target.kyc_status, '')) NOT IN ('permanently_rejected', 'support_required') THEN
    RAISE EXCEPTION 'KYC retry allowance has not been exhausted.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.support_admin_kyc_retry_grants (
    support_admin_id, target_user_id, request_id, reason,
    previous_kyc_status, previous_attempt_count, previous_is_kyc_locked,
    granted_attempts, created_at
  ) VALUES (
    p_support_admin_id, p_target_user_id, p_request_id, btrim(p_reason),
    v_target.kyc_status, v_previous_attempts, coalesce(v_target.is_kyc_locked, false),
    3, v_now
  ) RETURNING id INTO v_grant_id;

  UPDATE public.profiles
     SET kyc_attempts = 0,
         kyc_retry_count = 0,
         is_kyc_locked = false,
         kyc_retry_after = NULL,
         kyc_status = CASE
           WHEN lower(coalesce(kyc_status, '')) IN ('permanently_rejected', 'support_required') THEN 'rejected'
           ELSE kyc_status
         END,
         updated_at = v_now
   WHERE id = p_target_user_id;

  INSERT INTO public.support_admin_activity (
    support_admin_id, emergency_session_id, action, target_type, target_id, outcome, details, created_at
  ) VALUES (
    p_support_admin_id, NULL, 'GRANT_KYC_RETRY_ALLOWANCE', 'user', p_target_user_id::text,
    'succeeded',
    jsonb_build_object(
      'grant_id', v_grant_id,
      'request_id', p_request_id,
      'reason', btrim(p_reason),
      'previous_attempt_count', v_previous_attempts,
      'granted_attempts', 3,
      'previous_kyc_status', v_target.kyc_status,
      'previous_is_kyc_locked', coalesce(v_target.is_kyc_locked, false),
      'new_attempt_count', 0
    ),
    v_now
  );

  RETURN jsonb_build_object('success', true, 'grant_id', v_grant_id, 'idempotent_replay', false, 'granted_attempts', 3);
END;
$function$;

ALTER FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_support_admin_kyc_retries(uuid, uuid, uuid, text)
  TO service_role, postgres;

COMMIT;