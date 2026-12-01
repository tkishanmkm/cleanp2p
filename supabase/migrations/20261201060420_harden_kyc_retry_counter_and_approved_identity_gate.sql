-- Defense in depth: use both KYC counters and honor lock/approved state in the database RPC.
CREATE OR REPLACE FUNCTION public.initiate_didit_kyc_secure(p_user_id uuid, p_session_id text, p_actor_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_attempts integer;
    v_last_attempt timestamptz;
    v_current_status text;
    v_banned boolean;
    v_suspended boolean;
    v_on_hold boolean;
    v_locked boolean;
    v_is_verified boolean;
    v_id_verified boolean;
    v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
    -- Only a trusted server may invoke this endpoint. The Next.js API verifies
    -- the user JWT; here we bind the requested target to that verified actor.
    IF coalesce(auth.jwt() ->> 'role','') <> 'service_role' THEN
        RAISE EXCEPTION 'Trusted server execution required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS NULL
       OR p_session_id IS NULL
       OR pg_catalog.btrim(p_session_id) = ''
       OR pg_catalog.length(p_session_id) > 512
       OR p_session_id ~ '[[:cntrl:]]' THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','invalid_request'
        );
    END IF;

    -- Safe availability probe used by the API before sending PII/provider
    -- requests. This branch exits before identity lookup or any data mutation.
    IF p_actor_id IS NULL THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','actor_required'
        );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM auth.users u WHERE u.id=p_actor_id
    ) THEN
        RAISE EXCEPTION 'Verified KYC initiation actor does not exist.'
            USING ERRCODE = '42501';
    END IF;

    IF p_actor_id IS DISTINCT FROM p_user_id
       AND NOT public.is_active_admin_identity(p_actor_id) THEN
        RAISE EXCEPTION 'Only the target user or a full active administrator may initiate this KYC session.'
            USING ERRCODE = '42501';
    END IF;

    -- Serialize concurrent attempts for the same profile before applying the
    -- under-review timeout and support-controlled retry rules.
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('didit-session-registration:' || p_session_id,0)
    );

    PERFORM 1
      FROM public.profiles p
     WHERE p.id=p_user_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','user_not_found'
        );
    END IF;

    PERFORM public.check_kyc_review_timeout(p_user_id);

    SELECT greatest(coalesce(p.kyc_attempts,0),coalesce(p.kyc_retry_count,0)),
           coalesce(p.is_banned,false),
           coalesce(p.is_suspended,false),
           coalesce(p.is_on_hold,false),
           p.kyc_last_attempt_at,
           lower(coalesce(p.kyc_status,'none')),
           coalesce(p.is_kyc_locked,false),
           coalesce(p.is_verified,false),
           coalesce(p.id_verified,false)
      INTO v_attempts,v_banned,v_suspended,v_on_hold,v_last_attempt,v_current_status,
           v_locked,v_is_verified,v_id_verified
      FROM public.profiles p
     WHERE p.id=p_user_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','user_not_found'
        );
    END IF;

    IF v_banned OR v_current_status='banned' THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','user_banned'
        );
    END IF;

    IF v_suspended OR v_on_hold THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','account_restricted'
        );
    END IF;

    -- Retry allowance is support-controlled. Time passing never replenishes attempts.

    IF v_current_status IN ('approved','verified') OR v_is_verified OR v_id_verified THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','already_verified'
        );
    END IF;

    IF v_current_status IN ('in_review','under_review','pending_review') THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,
            'error','already_in_review',
            'message','Your verification is under review. Please wait up to 24 hours.'
        );
    END IF;

    IF v_locked OR v_attempts >= 3
       OR v_current_status IN ('permanently_rejected','support_required') THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,
            'error','max_attempts_exceeded',
            'code','max_attempts_exceeded',
            'message','Maximum KYC attempts (3/3) reached. Contact support to request another set of attempts.'
        );
    END IF;

    -- A provider session ID must never be reattached to a different user or
    -- reused after another initiation. The UNIQUE index is the final race guard.
    IF EXISTS (
        SELECT 1 FROM public.kyc_verifications kv
        WHERE kv.session_id=p_session_id
    ) OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.didit_session_id=p_session_id
           OR p.kyc_vendor_session_id=p_session_id
    ) THEN
        RETURN pg_catalog.jsonb_build_object(
            'success',false,'error','session_already_registered'
        );
    END IF;

    UPDATE public.profiles
       SET kyc_status='in_review',
           didit_session_id=p_session_id,
           kyc_vendor_session_id=p_session_id,
           kyc_submitted_at=v_now,
           kyc_attempts=v_attempts+1,
           kyc_retry_count=v_attempts+1,
           kyc_last_attempt_at=v_now,
           updated_at=v_now
     WHERE id=p_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'KYC profile could not be updated.'
            USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.kyc_verifications (
        user_id,session_id,status,vendor_data,decision,created_at,updated_at
    ) VALUES (
        p_user_id,
        p_session_id,
        'PENDING_REVIEW',
        pg_catalog.jsonb_build_object('initiated_at',v_now,'attempt',v_attempts+1),
        '{}'::jsonb,
        v_now,
        v_now
    );

    RETURN pg_catalog.jsonb_build_object(
        'success',true,
        'session_id',p_session_id,
        'attempts',v_attempts+1
    );
END;
$function$
;
