-- Serialize authoritative approval consumption with administrator-role mutations.
-- Acquire per-approver actor mutexes in UUID order BEFORE locking approval rows.
-- This preserves the global Support Admin lock order and prevents role-change races.

DO $migration$
DECLARE
  v_signature regprocedure := pg_catalog.to_regprocedure(
    'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)'
  );
  v_definition text;
  v_rewritten text;
  v_decl_marker text := '  v_rec record;' || E'\n';
  v_loop_marker text := '  FOR v_rec IN' || E'\n' || '    SELECT a.*';
  v_prelock text := $replacement$
  -- Global lock order: actor advisory locks (sorted UUID) first, approval row
  -- locks second. configure_support_admin and approval recording use this same
  -- actor mutex before touching administrator/grant state.
  FOR v_actor_id IN
    SELECT DISTINCT a.approver_user_id
    FROM public.custody_operation_approvals AS a
    WHERE a.operation_id = pg_catalog.btrim(p_operation_id)
      AND a.operation_type = p_operation_type
      AND pg_catalog.lower(a.intent_digest) = pg_catalog.lower(pg_catalog.btrim(p_intent_digest))
      AND a.revoked_at IS NULL
      AND a.consumed_at IS NULL
      AND a.expires_at > pg_catalog.clock_timestamp()
    ORDER BY a.approver_user_id
  LOOP
    PERFORM public.acquire_support_admin_actor_lock(v_actor_id);
  END LOOP;

  FOR v_rec IN
    SELECT a.*
$replacement$;
BEGIN
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_CONSUMER_FUNCTION_MISSING';
  END IF;

  v_definition := pg_catalog.replace(pg_catalog.pg_get_functiondef(v_signature), E'\r\n', E'\n');
  IF pg_catalog.strpos(v_definition, 'public.acquire_support_admin_actor_lock(v_actor_id)') > 0 THEN
    RETURN;
  END IF;

  IF pg_catalog.strpos(v_definition, v_decl_marker) = 0
     OR pg_catalog.strpos(v_definition, v_loop_marker) = 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_CONSUMER_LOCK_ORDER_PATCH_ANCHOR_MISSING';
  END IF;

  v_rewritten := pg_catalog.replace(
    v_definition,
    v_decl_marker,
    v_decl_marker || '  v_actor_id uuid;' || E'\n'
  );
  v_rewritten := pg_catalog.replace(v_rewritten, v_loop_marker, v_prelock);

  IF v_rewritten = v_definition
     OR pg_catalog.strpos(v_rewritten, 'FOR v_actor_id IN') = 0
     OR pg_catalog.strpos(v_rewritten, 'ORDER BY a.approver_user_id') = 0 THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_CONSUMER_LOCK_ORDER_PATCH_FAILED';
  END IF;

  EXECUTE v_rewritten;

  IF NOT pg_catalog.has_function_privilege(
       'service_role',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'authenticated',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     )
     OR pg_catalog.has_function_privilege(
       'anon',
       'public.consume_authoritative_custody_approvals(text,text,text,text,uuid,text,text,text,text,text,text,text,numeric)',
       'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'CUSTODY_APPROVAL_CONSUMER_EXECUTE_ACL_INVALID';
  END IF;
END
$migration$;