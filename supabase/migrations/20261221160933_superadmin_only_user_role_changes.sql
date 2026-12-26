-- Only the Superadmin identity may promote or demote full administrator roles.
-- The migration replaces only the canonical actor predicate; the existing
-- service-role execution boundary, empty search_path, row locks, audit log and
-- grants are preserved by CREATE OR REPLACE FUNCTION.
CREATE OR REPLACE FUNCTION public.admin_update_user_role_authorized(p_admin_id uuid, p_admin_email text, p_target_user_id uuid, p_new_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    v_actor_email TEXT;
    v_supplied_email TEXT := NULLIF(BTRIM(p_admin_email), '');
    v_new_role TEXT := LOWER(BTRIM(COALESCE(p_new_role, '')));
    v_target_profile public.profiles%ROWTYPE;
    v_was_admin BOOLEAN := FALSE;
    v_other_active_admins BIGINT := 0;
BEGIN
    IF COALESCE(auth.role(), '') <> 'service_role' THEN
        RAISE EXCEPTION 'Trusted server execution required.'
            USING ERRCODE = '42501';
    END IF;

    IF p_admin_id IS NULL OR p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'Administrator and target user are required.'
            USING ERRCODE = '22023';
    END IF;

    IF p_admin_id = p_target_user_id THEN
        RAISE EXCEPTION 'Self-modification of administrative privileges is prohibited.'
            USING ERRCODE = '42501';
    END IF;

    IF v_new_role NOT IN ('admin', 'user') THEN
        RAISE EXCEPTION 'Role must be admin or user.'
            USING ERRCODE = '22023';
    END IF;

    IF NOT public.is_active_superadmin_identity(p_admin_id) THEN
        RAISE EXCEPTION 'A full, active administrator grant is required.'
            USING ERRCODE = '42501';
    END IF;

    SELECT NULLIF(BTRIM(u.email), '')
      INTO v_actor_email
      FROM auth.users AS u
     WHERE u.id = p_admin_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator Auth account was not found.'
            USING ERRCODE = '42501';
    END IF;

    IF v_actor_email IS NOT NULL
       AND v_supplied_email IS NOT NULL
       AND LOWER(v_actor_email) <> LOWER(v_supplied_email) THEN
        RAISE EXCEPTION 'Administrator email does not match the canonical Auth email.'
            USING ERRCODE = '42501';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(1380011313, 1);

    SELECT p.* INTO v_target_profile
      FROM public.profiles AS p
     WHERE p.id = p_target_user_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT (
      COALESCE(v_target_profile.is_admin,FALSE)
      OR COALESCE(v_target_profile.is_admin_account,FALSE)
      OR LOWER(COALESCE(v_target_profile.role::TEXT,''))='admin'
      OR EXISTS (SELECT 1 FROM public.app_admins aa WHERE aa.user_id=p_target_user_id)
      OR EXISTS (
        SELECT 1 FROM auth.users target_auth
        WHERE target_auth.id=p_target_user_id
          AND (LOWER(COALESCE(target_auth.raw_app_meta_data->>'role',''))='admin'
            OR LOWER(COALESCE(target_auth.raw_app_meta_data->>'is_admin','false')) IN ('true','1'))
      )
    ) INTO v_was_admin;

    IF v_new_role='admin' AND (
      LOWER(COALESCE(v_target_profile.status::TEXT,'')) <> 'active'
      OR (v_target_profile.account_status IS NOT NULL AND LOWER(v_target_profile.account_status)<>'active')
      OR COALESCE(v_target_profile.is_banned,FALSE)
      OR COALESCE(v_target_profile.is_suspended,FALSE)
      OR COALESCE(v_target_profile.is_restricted,FALSE)
      OR COALESCE(v_target_profile.is_on_hold,FALSE)
      OR COALESCE(v_target_profile.is_emergency_frozen,FALSE)
      OR COALESCE(v_target_profile.is_minor_restricted,FALSE)
    ) THEN
      RAISE EXCEPTION 'Only an active, unrestricted account can be promoted to administrator.' USING ERRCODE='42501';
    END IF;

    IF v_new_role='user' AND v_was_admin THEN
      SELECT COUNT(*) INTO v_other_active_admins
      FROM public.profiles other_profile
      WHERE other_profile.id<>p_target_user_id
        AND public.is_active_full_admin_actor(other_profile.id);
      IF v_other_active_admins<1 THEN
        RAISE EXCEPTION 'The last active administrator cannot be demoted.' USING ERRCODE='23514';
      END IF;
    END IF;

    IF v_new_role='admin' THEN
      UPDATE public.support_admin_emergency_sessions
      SET revoked_at=clock_timestamp(),
          revoke_reason='Support-admin access ended by full-admin promotion'
      WHERE support_admin_id=p_target_user_id AND revoked_at IS NULL;
      UPDATE public.support_admin_grants
      SET is_enabled=FALSE, updated_at=clock_timestamp()
      WHERE user_id=p_target_user_id AND is_enabled IS TRUE;
    END IF;

    UPDATE public.profiles
       SET role = v_new_role::public.user_role,
           is_admin = (v_new_role = 'admin'),
           is_admin_account = (v_new_role = 'admin'),
           updated_at = NOW()
     WHERE id = p_target_user_id;

    IF v_new_role = 'admin' THEN
        INSERT INTO public.app_admins (user_id, granted_at)
        VALUES (p_target_user_id, NOW())
        ON CONFLICT (user_id) DO UPDATE SET granted_at=EXCLUDED.granted_at;
    ELSE
        DELETE FROM public.app_admins
         WHERE user_id = p_target_user_id;
    END IF;

    -- Keep the server-managed Auth app metadata synchronized with the durable
    -- profile/admin registry so legacy policies and JWT claims cannot retain a
    -- stale administrator grant after demotion.
    UPDATE auth.users
       SET raw_app_meta_data = CASE
           WHEN v_new_role = 'admin' THEN
               (COALESCE(raw_app_meta_data, '{}'::JSONB) - 'role' - 'is_admin')
               || JSONB_BUILD_OBJECT('role', 'admin', 'is_admin', TRUE)
           ELSE
               COALESCE(raw_app_meta_data, '{}'::JSONB) - 'role' - 'is_admin'
       END
     WHERE id = p_target_user_id;

    INSERT INTO public.admin_audit_logs (
        admin_id, admin_email, action, target_id, target_user_id, details, created_at
    ) VALUES (
        p_admin_id,
        v_actor_email,
        'UPDATE_USER_ROLE',
        p_target_user_id::TEXT,
        p_target_user_id,
        JSONB_BUILD_OBJECT(
            'new_role', v_new_role,
            'updated_by', p_admin_id,
            'timestamp', NOW()
        ),
        NOW()
    );

    RETURN JSONB_BUILD_OBJECT(
        'success', TRUE,
        'target_user_id', p_target_user_id,
        'role', v_new_role,
        'actor_id', p_admin_id
    );
END;
$function$

