BEGIN;

-- Refuse to replace an unexpected function or run against a drifted schema.
DO $preflight$
DECLARE
  v_signature regprocedure := pg_catalog.to_regprocedure(
    'public.submit_p2p_appeal(uuid,uuid,uuid,text,jsonb)'
  );
  v_definition text;
  v_actual_columns integer;
  v_expected_columns constant integer := 17;
BEGIN
  IF v_signature IS NULL THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_PREFLIGHT_FUNCTION_MISSING';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_signature
      AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
      AND p.prosecdef IS TRUE
      AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
      AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
      AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_PREFLIGHT_OWNER_SECURITY_PATH_OR_ACL_INVALID';
  END IF;

  WITH expected(table_name, column_name, udt_name) AS (
    VALUES
      ('p2p_user_restrictions','id','uuid'),
      ('p2p_user_restrictions','user_id','uuid'),
      ('p2p_user_restrictions','evidence_event_ids','_uuid'),
      ('p2p_responsibility_events','id','uuid'),
      ('p2p_responsibility_events','subject_user_id','uuid'),
      ('p2p_responsibility_events','trade_id','uuid'),
      ('trades','id','uuid'),
      ('trades','buyer_id','text'),
      ('trades','seller_id','text'),
      ('p2p_appeals','id','uuid'),
      ('p2p_appeals','user_id','uuid'),
      ('p2p_appeals','restriction_id','uuid'),
      ('p2p_appeals','event_id','uuid'),
      ('p2p_appeals','trade_id','uuid'),
      ('p2p_appeals','reason','text'),
      ('p2p_appeals','evidence_refs','jsonb'),
      ('p2p_appeals','status','text')
  )
  SELECT count(*)::integer
    INTO v_actual_columns
  FROM expected e
  JOIN information_schema.columns c
    ON c.table_schema = 'public'
   AND c.table_name = e.table_name
   AND c.column_name = e.column_name
   AND c.udt_name = e.udt_name;

  IF v_actual_columns <> v_expected_columns THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_PREFLIGHT_SCHEMA_MISMATCH: expected %, found %',
      v_expected_columns, v_actual_columns;
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_signature)
    INTO v_definition;

  IF pg_catalog.strpos(v_definition, 'WAYONES_P2P_APPEAL_REFERENCE_OWNERSHIP_V1') = 0
     AND pg_catalog.strpos(
       v_definition,
       'SELECT user_id INTO v_owner FROM public.p2p_user_restrictions WHERE id = p_restriction_id'
     ) = 0 THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_PREFLIGHT_UNREVIEWED_FUNCTION_DEFINITION';
  END IF;
END;
$preflight$;

-- A user may only appeal restrictions, responsibility events, and trades that
-- belong to them. When multiple references are supplied, they must be linked.
CREATE OR REPLACE FUNCTION public.submit_p2p_appeal(
  p_restriction_id uuid,
  p_event_id uuid,
  p_trade_id uuid,
  p_reason text,
  p_evidence_refs jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  -- WAYONES_P2P_APPEAL_REFERENCE_OWNERSHIP_V1
  v_uid uuid := auth.uid();
  v_role text := COALESCE(auth.role(), pg_catalog.current_setting('role', true), '');
  v_clean_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_appeal_id uuid;
  v_owner uuid;
  v_restriction_event_ids uuid[] := ARRAY[]::uuid[];
  v_event_trade_id uuid;
  v_trade_buyer_id text;
  v_trade_seller_id text;
  v_trade_linked_to_restriction boolean := false;
  v_evidence_refs jsonb := COALESCE(p_evidence_refs, '[]'::jsonb);
BEGIN
  IF v_role IS DISTINCT FROM 'authenticated' OR v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required to submit an appeal.'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.length(v_clean_reason) < 10 OR pg_catalog.length(v_clean_reason) > 4000 THEN
    RAISE EXCEPTION 'Appeal reason must be between 10 and 4000 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(v_evidence_refs) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Appeal evidence references must be a JSON array.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_array_length(v_evidence_refs) > 20
     OR pg_catalog.pg_column_size(v_evidence_refs) > 32768 THEN
    RAISE EXCEPTION 'Appeal evidence references exceed the allowed limit.'
      USING ERRCODE = '22023';
  END IF;

  IF p_restriction_id IS NULL AND p_event_id IS NULL AND p_trade_id IS NULL THEN
    RAISE EXCEPTION 'Appeal must reference an owned restriction, responsibility event, or trade.'
      USING ERRCODE = '22023';
  END IF;

  IF p_restriction_id IS NOT NULL THEN
    SELECT r.user_id, r.evidence_event_ids
      INTO v_owner, v_restriction_event_ids
      FROM public.p2p_user_restrictions AS r
     WHERE r.id = p_restriction_id
     FOR KEY SHARE;

    IF NOT FOUND OR v_owner IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Cannot appeal another user restriction.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_event_id IS NOT NULL THEN
    SELECT e.subject_user_id, e.trade_id
      INTO v_owner, v_event_trade_id
      FROM public.p2p_responsibility_events AS e
     WHERE e.id = p_event_id
     FOR KEY SHARE;

    IF NOT FOUND OR v_owner IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Cannot appeal another user responsibility event.'
        USING ERRCODE = '42501';
    END IF;

    IF p_restriction_id IS NOT NULL
       AND NOT (p_event_id = ANY(COALESCE(v_restriction_event_ids, ARRAY[]::uuid[]))) THEN
      RAISE EXCEPTION 'Appeal event is not linked to the supplied restriction.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_trade_id IS NOT NULL THEN
    SELECT t.buyer_id::text, t.seller_id::text
      INTO v_trade_buyer_id, v_trade_seller_id
      FROM public.trades AS t
     WHERE t.id = p_trade_id
     FOR KEY SHARE;

    IF NOT FOUND
       OR (
         v_trade_buyer_id IS DISTINCT FROM v_uid::text
         AND v_trade_seller_id IS DISTINCT FROM v_uid::text
       ) THEN
      RAISE EXCEPTION 'Cannot appeal a trade you do not participate in.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_event_id IS NOT NULL
     AND p_trade_id IS NOT NULL
     AND v_event_trade_id IS DISTINCT FROM p_trade_id THEN
    RAISE EXCEPTION 'Appeal event does not match the supplied trade.'
      USING ERRCODE = '22023';
  END IF;

  IF p_restriction_id IS NOT NULL
     AND p_trade_id IS NOT NULL
     AND p_event_id IS NULL THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.p2p_responsibility_events AS e
       WHERE e.id = ANY(COALESCE(v_restriction_event_ids, ARRAY[]::uuid[]))
         AND e.subject_user_id = v_uid
         AND e.trade_id = p_trade_id
    )
    INTO v_trade_linked_to_restriction;

    IF NOT v_trade_linked_to_restriction THEN
      RAISE EXCEPTION 'Appeal trade is not linked to the supplied restriction.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  INSERT INTO public.p2p_appeals (
    user_id,
    restriction_id,
    event_id,
    trade_id,
    reason,
    evidence_refs,
    status
  )
  VALUES (
    v_uid,
    p_restriction_id,
    p_event_id,
    p_trade_id,
    v_clean_reason,
    v_evidence_refs,
    'pending'
  )
  RETURNING id INTO v_appeal_id;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'appeal_id', v_appeal_id,
    'status', 'pending'
  );
END;
$function$;

-- This is an authenticated self-service endpoint. It intentionally rejects
-- service-role calls and does not grant a privileged server bypass.
REVOKE ALL ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) TO authenticated;

DO $postflight$
DECLARE
  v_signature regprocedure := pg_catalog.to_regprocedure(
    'public.submit_p2p_appeal(uuid,uuid,uuid,text,jsonb)'
  );
  v_definition text;
BEGIN
  IF v_signature IS NULL
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_proc p
       WHERE p.oid = v_signature
         AND pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
         AND p.prosecdef IS TRUE
         AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=""']
         AND pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE')
         AND NOT pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')
     ) THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_POSTFLIGHT_OWNER_SECURITY_PATH_OR_ACL_INVALID';
  END IF;

  SELECT pg_catalog.pg_get_functiondef(v_signature)
    INTO v_definition;

  IF pg_catalog.strpos(v_definition, 'WAYONES_P2P_APPEAL_REFERENCE_OWNERSHIP_V1') = 0
     OR pg_catalog.strpos(v_definition, 'Cannot appeal another user responsibility event') = 0
     OR pg_catalog.strpos(v_definition, 'Cannot appeal a trade you do not participate in') = 0
     OR pg_catalog.strpos(v_definition, 'Appeal event does not match the supplied trade') = 0
     OR pg_catalog.strpos(v_definition, 'Appeal trade is not linked to the supplied restriction') = 0 THEN
    RAISE EXCEPTION 'P2P_APPEAL_REFERENCE_POSTFLIGHT_OWNERSHIP_CHECKS_MISSING';
  END IF;
END;
$postflight$;

COMMENT ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) IS
  'Authenticated self-service appeal. Restriction, event, and trade references are ownership-checked and cross-linked before insert.';

COMMIT;
