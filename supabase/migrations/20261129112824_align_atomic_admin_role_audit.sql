-- Step 85 follow-up: align canonical role mutation RPC with the live audit schema.
BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('public.admin_update_user_role(uuid,uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Canonical admin_update_user_role RPC is missing.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_audit_logs'
       AND column_name='target_id' AND data_type='character varying'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='admin_audit_logs'
       AND column_name='target_user_id' AND data_type='uuid'
  ) THEN
    RAISE EXCEPTION 'The live admin audit target columns do not match the verified role RPC contract.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.admin_update_user_role(
    p_admin_id uuid,
    p_target_user_id uuid,
    p_new_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_caller_id uuid;
    v_is_authorized boolean := false;
    v_norm_role text;
    v_admin_email text;
BEGIN
    IF auth.role() = 'service_role'
       OR current_setting('role', true) = 'service_role' THEN
        v_caller_id := p_admin_id;
        v_is_authorized := public.is_active_admin_identity(p_admin_id);
    ELSE
        v_caller_id := auth.uid();
        v_is_authorized := v_caller_id IS NOT NULL
            AND p_admin_id = v_caller_id
            AND public.is_active_admin_identity(v_caller_id);
    END IF;

    IF NOT COALESCE(v_is_authorized, false) THEN
        RAISE EXCEPTION 'Unauthorized: Caller is not a verified active administrator.'
          USING ERRCODE = '42501';
    END IF;
    IF p_target_user_id IS NULL THEN
        RAISE EXCEPTION 'A target user is required.' USING ERRCODE = '22023';
    END IF;
    IF v_caller_id = p_target_user_id THEN
        RAISE EXCEPTION 'Forbidden: Self-modification of administrative role is not permitted.'
          USING ERRCODE = '42501';
    END IF;

    v_norm_role := lower(btrim(coalesce(p_new_role, '')));
    IF v_norm_role NOT IN ('user', 'admin') THEN
        RAISE EXCEPTION 'Invalid role: must be user or admin.' USING ERRCODE = '22023';
    END IF;

    PERFORM 1 FROM public.profiles WHERE id = p_target_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target user not found.' USING ERRCODE = 'P0002';
    END IF;

    SELECT NULLIF(btrim(u.email), '') INTO v_admin_email
      FROM auth.users AS u WHERE u.id = v_caller_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Administrator Auth user not found.' USING ERRCODE = '42501';
    END IF;

    UPDATE public.profiles
       SET role = v_norm_role,
           is_admin = (v_norm_role = 'admin'),
           is_admin_account = (v_norm_role = 'admin'),
           updated_at = pg_catalog.clock_timestamp()
     WHERE id = p_target_user_id;

    IF v_norm_role = 'admin' THEN
        INSERT INTO public.app_admins (user_id, role, granted_at)
        VALUES (p_target_user_id, 'admin', pg_catalog.clock_timestamp())
        ON CONFLICT (user_id) DO UPDATE SET role = 'admin';
    ELSE
        DELETE FROM public.app_admins WHERE user_id = p_target_user_id;
    END IF;

    -- This insert intentionally uses only columns present in the connected
    -- live admin_audit_logs schema. It commits with the role change.
    INSERT INTO public.admin_audit_logs (
        admin_id, admin_email, action, target_id, target_user_id, details, created_at
    )
    VALUES (
        v_caller_id,
        v_admin_email,
        'UPDATE_USER_ROLE',
        p_target_user_id::text,
        p_target_user_id,
        pg_catalog.jsonb_build_object(
            'new_role', v_norm_role,
            'updated_by', v_caller_id,
            'actor_type', 'verified_admin'
        ),
        pg_catalog.clock_timestamp()
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'target_user_id', p_target_user_id,
        'role', v_norm_role,
        'audit_logged', true
    );
END;
$function$;

ALTER FUNCTION public.admin_update_user_role(uuid,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_update_user_role(uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_user_role(uuid,uuid,text) TO service_role, postgres;

COMMIT;
