BEGIN;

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

REVOKE ALL ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) TO authenticated, service_role;

COMMENT ON FUNCTION public.submit_p2p_appeal(uuid, uuid, uuid, text, jsonb) IS
  'Authenticated self-service appeal. Restriction, event, and trade references are ownership-checked and cross-linked before insert.';

COMMIT;
