-- Atomic user block/unblock operation.
-- LOCAL DRAFT ONLY: validate on a schema-matched disposable database before deployment.
-- Synchronizes public.user_blocks and profiles.blocked_users in one transaction.

BEGIN;

CREATE OR REPLACE FUNCTION public.set_user_block_atomic(
    p_target_user_id uuid,
    p_action text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_action text := UPPER(BTRIM(COALESCE(p_action, '')));
    v_my_role text;
    v_my_status text;
    v_my_account_status text;
    v_my_banned boolean := false;
    v_my_restricted boolean := false;
    v_my_suspended boolean := false;
    v_my_on_hold boolean := false;
    v_my_emergency_frozen boolean := false;
    v_my_minor_restricted boolean := false;
    v_target_role text;
    v_target_is_admin boolean := false;
    v_target_is_admin_account boolean := false;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Authentication is required.'
            USING ERRCODE = '42501', DETAIL = 'AUTH_REQUIRED';
    END IF;

    IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
        RAISE EXCEPTION 'A different target user is required.'
            USING ERRCODE = '22023', DETAIL = 'INVALID_BLOCK_TARGET';
    END IF;

    IF v_action NOT IN ('BLOCK', 'UNBLOCK') THEN
        RAISE EXCEPTION 'Action must be BLOCK or UNBLOCK.'
            USING ERRCODE = '22023', DETAIL = 'INVALID_BLOCK_ACTION';
    END IF;

    -- Serialize concurrent requests for the same directed relationship.
    PERFORM pg_advisory_xact_lock(
        hashtextextended('wayones-user-block:' || v_uid::text || ':' || p_target_user_id::text, 0)
    );

    -- Lock both profile rows in stable order to avoid inconsistent mirrors and
    -- reduce deadlock risk when two users block each other concurrently.
    PERFORM p.id
    FROM public.profiles p
    WHERE p.id IN (v_uid, p_target_user_id)
    ORDER BY p.id
    FOR UPDATE;

    SELECT
        p.role::text,
        p.status::text,
        p.account_status,
        COALESCE(p.is_banned, false),
        COALESCE(p.is_restricted, false),
        COALESCE(p.is_suspended, false),
        COALESCE(p.is_on_hold, false),
        COALESCE(p.is_emergency_frozen, false),
        COALESCE(p.is_minor_restricted, false)
    INTO
        v_my_role,
        v_my_status,
        v_my_account_status,
        v_my_banned,
        v_my_restricted,
        v_my_suspended,
        v_my_on_hold,
        v_my_emergency_frozen,
        v_my_minor_restricted
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account profile could not be verified.'
            USING ERRCODE = '42501', DETAIL = 'CALLER_PROFILE_UNAVAILABLE';
    END IF;

    IF v_my_banned OR v_my_restricted OR v_my_suspended
       OR v_my_on_hold OR v_my_emergency_frozen OR v_my_minor_restricted
       OR LOWER(COALESCE(v_my_status, '')) IN ('banned', 'restricted', 'suspended', 'deleted', 'inactive', 'on_hold', 'hold')
       OR UPPER(COALESCE(v_my_account_status, '')) IN ('BANNED', 'RESTRICTED', 'SUSPENDED', 'ON_HOLD', 'HOLD', 'BLOCKED', 'DELETION_PENDING', 'DELETED', 'INACTIVE', 'FROZEN', 'EMERGENCY_FROZEN', 'MINOR_RESTRICTED') THEN
        RAISE EXCEPTION 'Restricted accounts cannot manage block relationships.'
            USING ERRCODE = '42501', DETAIL = 'CALLER_ACCOUNT_RESTRICTED';
    END IF;

    SELECT p.role::text, COALESCE(p.is_admin, false), COALESCE(p.is_admin_account, false)
    INTO v_target_role, v_target_is_admin, v_target_is_admin_account
    FROM public.profiles p
    WHERE p.id = p_target_user_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user does not exist.'
            USING ERRCODE = 'P0002', DETAIL = 'BLOCK_TARGET_NOT_FOUND';
    END IF;

    IF v_target_is_admin OR v_target_is_admin_account
       OR LOWER(COALESCE(v_target_role, '')) IN ('admin', 'superadmin', 'moderator', 'support_admin') THEN
        RAISE EXCEPTION 'Administrator and moderator accounts cannot be blocked by this operation.'
            USING ERRCODE = '42501', DETAIL = 'BLOCK_TARGET_PROTECTED';
    END IF;

    IF v_action = 'BLOCK' THEN
        INSERT INTO public.user_blocks (blocker_id, blocked_id)
        VALUES (v_uid, p_target_user_id)
        ON CONFLICT (blocker_id, blocked_id) DO NOTHING;

        UPDATE public.profiles
        SET blocked_users = array_append(
                array_remove(COALESCE(blocked_users, ARRAY[]::text[]), p_target_user_id::text),
                p_target_user_id::text
            ),
            updated_at = NOW()
        WHERE id = v_uid;
    ELSE
        DELETE FROM public.user_blocks
        WHERE blocker_id = v_uid AND blocked_id = p_target_user_id;

        UPDATE public.profiles
        SET blocked_users = array_remove(COALESCE(blocked_users, ARRAY[]::text[]), p_target_user_id::text),
            updated_at = NOW()
        WHERE id = v_uid;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'action', v_action,
        'blocker_id', v_uid,
        'blocked_id', p_target_user_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_block_atomic(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_block_atomic(uuid, text) TO authenticated;

COMMIT;
