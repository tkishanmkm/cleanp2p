-- Keep the releasable escrow-state guard on first settlement, not on verified idempotent replay.
BEGIN;

DO $move_release_state_guard$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.release_trade_escrow(uuid,uuid)'::regprocedure
  ) INTO v_definition;

  v_old := $old$    IF LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) NOT IN ('escrow_locked', 'paid', 'disputed') THEN
        RAISE EXCEPTION 'Trade escrow is not in a releasable locked/paid/disputed state.'
            USING ERRCODE = 'P0001', DETAIL = 'TRADE_ESCROW_NOT_RELEASABLE';
    END IF;$old$;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate release escrow state guard';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, '');

  v_old := '    -- 7. Atomic Financial Settlement Mutations';
  v_new := $new$    IF LOWER(COALESCE(v_trade.escrow_status::TEXT, '')) NOT IN ('escrow_locked', 'paid', 'disputed') THEN
        RAISE EXCEPTION 'Trade escrow is not in a releasable locked/paid/disputed state.'
            USING ERRCODE = 'P0001', DETAIL = 'TRADE_ESCROW_NOT_RELEASABLE';
    END IF;

$new$ || v_old;
  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Could not locate first-settlement boundary';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  EXECUTE v_definition;
END;
$move_release_state_guard$;

ALTER FUNCTION public.release_trade_escrow(UUID, UUID)
  SET search_path = '';

COMMIT;
