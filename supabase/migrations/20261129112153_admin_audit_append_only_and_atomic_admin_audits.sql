-- Step 85: enforce append-only administrator audit history and atomically
-- audit administrator alert resolution and user-unblock actions.
BEGIN;

DO $preflight$
DECLARE
  v_count bigint;
  v_admin_fk text;
BEGIN
  IF to_regclass('public.admin_audit_logs') IS NULL
     OR to_regclass('public.user_security_audit_logs') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.system_alerts') IS NULL
     OR to_regclass('public.user_blocks') IS NULL THEN
    RAISE EXCEPTION 'Required audit/admin tables are missing; refusing Step 85 migration.';
  END IF;

  SELECT pg_get_constraintdef(oid)
    INTO v_admin_fk
    FROM pg_constraint
   WHERE conrelid = 'public.admin_audit_logs'::regclass
     AND conname = 'admin_audit_logs_admin_id_fkey'
     AND contype = 'f';

  IF v_admin_fk IS DISTINCT FROM 'FOREIGN KEY (admin_id) REFERENCES profiles(id) ON DELETE CASCADE' THEN
    RAISE EXCEPTION 'Unexpected admin audit actor foreign key definition: %', COALESCE(v_admin_fk, '<missing>');
  END IF;

  SELECT count(*) INTO v_count
    FROM public.admin_audit_logs
   WHERE admin_id IS NULL
      OR created_at IS NULL
      OR action IS NULL
      OR length(btrim(action)) = 0;
  IF v_count <> 0 THEN
    RAISE EXCEPTION 'Cannot make admin audit actor/timestamp/action mandatory; % existing row(s) need reconciliation.', v_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='profiles'
       AND column_name='blocked_users' AND udt_name='_text'
  ) THEN
    RAISE EXCEPTION 'profiles.blocked_users is not the expected text[] mirror.';
  END IF;

  IF to_regprocedure('public.verify_admin_login(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Canonical verify_admin_login(uuid,uuid) is missing.';
  END IF;
END;
$preflight$;

-- Admin audit rows must retain their actor and timestamp for their lifetime.
ALTER TABLE public.admin_audit_logs
  ALTER COLUMN admin_id SET NOT NULL,
  ALTER COLUMN created_at SET DEFAULT pg_catalog.now(),
  ALTER COLUMN created_at SET NOT NULL,
  ALTER COLUMN details SET DEFAULT '{}'::jsonb,
  ALTER COLUMN details SET NOT NULL;

ALTER TABLE public.admin_audit_logs
  DROP CONSTRAINT admin_audit_logs_admin_id_fkey;

ALTER TABLE public.admin_audit_logs
  ADD CONSTRAINT admin_audit_logs_admin_id_fkey
  FOREIGN KEY (admin_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;

ALTER TABLE public.admin_audit_logs
  ADD CONSTRAINT admin_audit_logs_action_nonempty_check
  CHECK (length(btrim(action)) > 0);

CREATE OR REPLACE FUNCTION public.prevent_admin_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Administrator audit history is append-only; UPDATE and DELETE are prohibited.'
    USING ERRCODE = '55000';
END;
$function$;

ALTER FUNCTION public.prevent_admin_audit_log_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_admin_audit_log_mutation() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_admin_audit_logs_append_only ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_append_only
BEFORE UPDATE OR DELETE ON public.admin_audit_logs
FOR EACH ROW
EXECUTE FUNCTION public.prevent_admin_audit_log_mutation();

-- Browser roles stay denied. Server-side consumers may read and append only.
REVOKE ALL PRIVILEGES ON TABLE public.admin_audit_logs FROM PUBLIC, anon, authenticated;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.admin_audit_logs FROM service_role;
GRANT SELECT, INSERT ON TABLE public.admin_audit_logs TO service_role;

-- Resolve an alert only after verifying a real full administrator. The state
-- change and append-only audit record share one PostgreSQL transaction.
CREATE OR REPLACE FUNCTION public.resolve_system_alert(
  p_alert_id uuid,
  p_admin_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_admin_valid boolean := false;
  v_admin_email text;
  v_alert public.system_alerts%ROWTYPE;
  v_audit_exists boolean := false;
  v_rows integer := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted administrator server execution required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_alert_id IS NULL OR p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Alert ID and administrator actor ID are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(v.is_valid, false)
    INTO v_admin_valid
    FROM public.verify_admin_login(p_admin_id, NULL::uuid) AS v;
  IF NOT COALESCE(v_admin_valid, false) THEN
    RAISE EXCEPTION 'A full active administrator is required to resolve a system alert.'
      USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(u.email), '')
    INTO v_admin_email
    FROM auth.users AS u
   WHERE u.id = p_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator Auth user was not found.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_alert
    FROM public.system_alerts
   WHERE id = p_alert_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'System alert was not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_alert.is_resolved THEN
    IF v_alert.resolved_by IS DISTINCT FROM p_admin_id THEN
      RAISE EXCEPTION 'System alert was already resolved by another administrator.'
        USING ERRCODE = '40001';
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.admin_audit_logs AS al
       WHERE al.admin_id = p_admin_id
         AND al.action = 'SYSTEM_ALERT_RESOLVED'
         AND al.target_id = p_alert_id::text
    ) INTO v_audit_exists;

    IF v_audit_exists THEN
      RETURN;
    END IF;
  ELSE
    UPDATE public.system_alerts
       SET is_resolved = true,
           resolved_by = p_admin_id,
           resolved_at = pg_catalog.clock_timestamp()
     WHERE id = p_alert_id
       AND is_resolved = false;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'System alert resolution did not update exactly one row.'
        USING ERRCODE = '40001';
    END IF;
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, details, created_at
  )
  VALUES (
    p_admin_id,
    v_admin_email,
    'SYSTEM_ALERT_RESOLVED',
    p_alert_id::text,
    pg_catalog.jsonb_build_object(
      'alert_id', p_alert_id,
      'alert_type', v_alert.alert_type,
      'severity', v_alert.severity,
      'previously_resolved', v_alert.is_resolved,
      'audit_reconciled', v_alert.is_resolved,
      'resolved_at', pg_catalog.clock_timestamp()
    ),
    pg_catalog.clock_timestamp()
  );
END;
$function$;

ALTER FUNCTION public.resolve_system_alert(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.resolve_system_alert(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_system_alert(uuid, uuid) TO service_role, postgres;

-- Atomic administrator unblock: user_blocks deletion, profile mirror repair and
-- audit record commit together. This replaces the former multi-request helper.
CREATE OR REPLACE FUNCTION public.admin_unblock_user_block_atomic(
  p_block_id uuid,
  p_blocker_id uuid,
  p_blocked_id uuid,
  p_admin_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_admin_valid boolean := false;
  v_admin_email text;
  v_blocker_id uuid := p_blocker_id;
  v_blocked_id uuid := p_blocked_id;
  v_found_blocker_id uuid;
  v_found_blocked_id uuid;
  v_use_block_id boolean := false;
  v_deleted_count integer := 0;
  v_profile_rows integer := 0;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted administrator server execution required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_admin_id IS NULL THEN
    RAISE EXCEPTION 'Administrator actor ID is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_block_id IS NULL AND (p_blocker_id IS NULL OR p_blocked_id IS NULL) THEN
    RAISE EXCEPTION 'A block ID or both blocker and blocked user IDs are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(v.is_valid, false)
    INTO v_admin_valid
    FROM public.verify_admin_login(p_admin_id, NULL::uuid) AS v;
  IF NOT COALESCE(v_admin_valid, false) THEN
    RAISE EXCEPTION 'A full active administrator is required to unblock a user.'
      USING ERRCODE = '42501';
  END IF;

  SELECT NULLIF(pg_catalog.btrim(u.email), '')
    INTO v_admin_email
    FROM auth.users AS u
   WHERE u.id = p_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Administrator Auth user was not found.'
      USING ERRCODE = '42501';
  END IF;

  IF p_block_id IS NOT NULL THEN
    SELECT blocker_id, blocked_id
      INTO v_found_blocker_id, v_found_blocked_id
      FROM public.user_blocks
     WHERE id = p_block_id
     FOR UPDATE;

    IF FOUND THEN
      IF (p_blocker_id IS NOT NULL AND p_blocker_id IS DISTINCT FROM v_found_blocker_id)
         OR (p_blocked_id IS NOT NULL AND p_blocked_id IS DISTINCT FROM v_found_blocked_id) THEN
        RAISE EXCEPTION 'Supplied block IDs do not match the stored block record.'
          USING ERRCODE = '22023';
      END IF;
      v_blocker_id := v_found_blocker_id;
      v_blocked_id := v_found_blocked_id;
      v_use_block_id := true;
    END IF;
  END IF;

  IF v_blocker_id IS NULL OR v_blocked_id IS NULL OR v_blocker_id = v_blocked_id THEN
    RAISE EXCEPTION 'A valid blocker and blocked user pair is required.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
    FROM public.profiles
   WHERE id = v_blocker_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The blocker profile does not exist.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_use_block_id THEN
    DELETE FROM public.user_blocks
     WHERE id = p_block_id;
  ELSE
    DELETE FROM public.user_blocks
     WHERE blocker_id = v_blocker_id
       AND blocked_id = v_blocked_id;
  END IF;
  GET DIAGNOSTICS v_deleted_count = ROW_COUNT;

  UPDATE public.profiles
     SET blocked_users = pg_catalog.array_remove(
           COALESCE(blocked_users, ARRAY[]::text[]),
           v_blocked_id::text
         ),
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = v_blocker_id;
  GET DIAGNOSTICS v_profile_rows = ROW_COUNT;
  IF v_profile_rows <> 1 THEN
    RAISE EXCEPTION 'The blocker profile mirror was not updated exactly once.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_id, target_user_id, details, created_at
  )
  VALUES (
    p_admin_id,
    v_admin_email,
    'USER_UNBLOCKED_BY_ADMIN',
    v_blocked_id::text,
    v_blocked_id,
    pg_catalog.jsonb_build_object(
      'block_id', CASE WHEN v_use_block_id THEN p_block_id ELSE NULL END,
      'blocker_id', v_blocker_id,
      'blocked_id', v_blocked_id,
      'deleted_block_rows', v_deleted_count,
      'actor_id', p_admin_id
    ),
    pg_catalog.clock_timestamp()
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'audit_logged', true,
    'deleted_count', v_deleted_count,
    'blocker_id', v_blocker_id,
    'blocked_id', v_blocked_id
  );
END;
$function$;

ALTER FUNCTION public.admin_unblock_user_block_atomic(uuid, uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.admin_unblock_user_block_atomic(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_unblock_user_block_atomic(uuid, uuid, uuid, uuid)
  TO service_role, postgres;

COMMIT;
