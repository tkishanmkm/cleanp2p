-- Step 52: shared BTC/LTC UTXO reservations for sweeps and withdrawals.
-- BTC/LTC dispatch and signing remain disabled.

ALTER TABLE public.utxo_reservations
  ADD COLUMN withdrawal_id uuid;
ALTER TABLE public.utxo_reservations
  ALTER COLUMN sweep_id DROP NOT NULL;
ALTER TABLE public.utxo_reservations
  ADD CONSTRAINT utxo_reservations_withdrawal_id_fkey
  FOREIGN KEY (withdrawal_id) REFERENCES public.onchain_withdrawals(id) ON DELETE RESTRICT;
ALTER TABLE public.utxo_reservations
  ADD CONSTRAINT utxo_reservations_exactly_one_owner_check
  CHECK ((sweep_id IS NOT NULL) <> (withdrawal_id IS NOT NULL));
CREATE INDEX idx_utxo_reservations_withdrawal_id
  ON public.utxo_reservations (withdrawal_id) WHERE withdrawal_id IS NOT NULL;
COMMENT ON COLUMN public.utxo_reservations.withdrawal_id IS
  'Withdrawal owner for a custodial BTC/LTC payout input; exactly one of sweep_id or withdrawal_id is non-null.';

-- Patch only the reviewed worker-lease sweep RPC. Keep all other function logic.
DO $step52_sweep$
DECLARE
  v_definition text;
  v_old_delete text := E'WHERE r.status = ''RESERVED''\n    AND r.reserved_until <= pg_catalog.clock_timestamp()';
  v_new_delete text := E'WHERE r.sweep_id IS NOT NULL\n    AND r.status = ''RESERVED''\n    AND r.reserved_until <= pg_catalog.clock_timestamp()';
  v_old_conflict text := 'WHERE r.sweep_id <> p_sweep_id';
  v_new_conflict text := 'WHERE r.sweep_id IS DISTINCT FROM p_sweep_id';
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.reserve_utxos_for_sweep(uuid,text,text,jsonb,integer)'::regprocedure
  );
  IF pg_catalog.strpos(v_definition, v_old_delete) = 0
     OR pg_catalog.strpos(v_definition, v_old_conflict) = 0 THEN
    RAISE EXCEPTION 'Step 52 preflight failed: live sweep reservation definition differs from the reviewed contract';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old_delete, v_new_delete);
  v_definition := pg_catalog.replace(v_definition, v_old_conflict, v_new_conflict);
  EXECUTE v_definition;
END;
$step52_sweep$;

-- Extend the existing lifecycle guard without replacing its sweep owner path.
DO $step52_lifecycle$
DECLARE
  v_definition text;
  v_old_declaration text := E'DECLARE\n  v_parent_status TEXT;';
  v_new_declaration text := E'DECLARE\n  v_parent_status TEXT;\n  v_withdrawal_status text;\n  v_withdrawal_network text;\n  v_withdrawal_tx_hash text;\n  v_withdrawal_signed_tx text;\n  v_withdrawal_lease_expires_at timestamptz;\n  v_withdrawal_protected boolean := false;';
  v_old_body text := E'BEGIN\n  SELECT s.status, s.network, s.signed_utxo_intent, s.signed_tx_hex, s.sweep_tx_hash';
  v_new_body text;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.protect_signed_utxo_reservation_lifecycle()'::regprocedure
  );
  v_new_body := $withdrawal_branch$BEGIN
  IF OLD.withdrawal_id IS NOT NULL THEN
    SELECT w.status, w.network, w.tx_hash, b.signed_tx, w.lease_expires_at
      INTO v_withdrawal_status, v_withdrawal_network, v_withdrawal_tx_hash,
           v_withdrawal_signed_tx, v_withdrawal_lease_expires_at
    FROM public.onchain_withdrawals AS w
    LEFT JOIN public.onchain_withdrawal_broadcasts AS b ON b.withdrawal_id = w.id
    WHERE w.id = OLD.withdrawal_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Cannot modify or delete UTXO reservation without its parent withdrawal'
        USING ERRCODE = '23503';
    END IF;

    v_withdrawal_protected :=
      nullif(pg_catalog.btrim(coalesce(v_withdrawal_tx_hash, '')), '') IS NOT NULL
      OR nullif(pg_catalog.btrim(coalesce(v_withdrawal_signed_tx, '')), '') IS NOT NULL
      OR pg_catalog.upper(coalesce(v_withdrawal_status, '')) IN (
        'READY_TO_BROADCAST', 'AMBIGUOUS_BROADCAST', 'BROADCASTED',
        'RECOVERY_REQUIRED', 'CONFIRMED', 'COMPLETED'
      );

    IF TG_OP = 'DELETE' THEN
      IF v_withdrawal_protected
         OR v_withdrawal_lease_expires_at > pg_catalog.clock_timestamp() THEN
        RAISE EXCEPTION 'Active, signed or potentially broadcast withdrawal UTXO reservation cannot be deleted'
          USING ERRCODE = '55000';
      END IF;
      RETURN OLD;
    END IF;

    IF NEW.status = 'RELEASED' THEN
      IF v_withdrawal_protected
         OR pg_catalog.upper(coalesce(v_withdrawal_status, '')) NOT IN ('FAILED', 'CANCELLED', 'REJECTED') THEN
        RAISE EXCEPTION 'Withdrawal UTXO reservation can be released only after an unsigned terminal withdrawal'
          USING ERRCODE = '55000';
      END IF;
      RETURN NEW;
    END IF;

    IF v_withdrawal_protected THEN
      IF NEW.sweep_id IS DISTINCT FROM OLD.sweep_id
         OR NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id
         OR NEW.txid IS DISTINCT FROM OLD.txid
         OR NEW.vout IS DISTINCT FROM OLD.vout
         OR NEW.network IS DISTINCT FROM OLD.network
         OR (NEW.reserved_until < OLD.reserved_until
             AND NEW.status NOT IN ('CONFIRMED', 'RECOVERY_REQUIRED')) THEN
        RAISE EXCEPTION 'Signed withdrawal UTXO reservation identity cannot be changed, reassigned or shortened'
          USING ERRCODE = '55000';
      END IF;
      IF OLD.status = 'CONFIRMED' AND NEW.status <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'Confirmed withdrawal UTXO reservation cannot move backwards'
          USING ERRCODE = '55000';
      END IF;
      IF OLD.status = 'RECOVERY_REQUIRED'
         AND NEW.status NOT IN ('RECOVERY_REQUIRED', 'CONFIRMED') THEN
        RAISE EXCEPTION 'Recovery-held withdrawal UTXO reservation cannot be reset or released'
          USING ERRCODE = '55000';
      END IF;
      IF OLD.status = 'BROADCASTED'
         AND NEW.status NOT IN ('BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED') THEN
        RAISE EXCEPTION 'Broadcast withdrawal UTXO reservation cannot move backwards'
          USING ERRCODE = '55000';
      END IF;
      IF OLD.status = 'SIGNED'
         AND NEW.status NOT IN ('SIGNED', 'BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED') THEN
        RAISE EXCEPTION 'Signed withdrawal UTXO reservation cannot move backwards'
          USING ERRCODE = '55000';
      END IF;
    ELSE
      IF OLD.status <> 'RELEASED'
         AND (NEW.sweep_id IS DISTINCT FROM OLD.sweep_id
              OR NEW.withdrawal_id IS DISTINCT FROM OLD.withdrawal_id
              OR NEW.txid IS DISTINCT FROM OLD.txid
              OR NEW.vout IS DISTINCT FROM OLD.vout
              OR NEW.network IS DISTINCT FROM OLD.network) THEN
        RAISE EXCEPTION 'Active unsigned withdrawal UTXO reservation cannot be reassigned'
          USING ERRCODE = '55000';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  SELECT s.status, s.network, s.signed_utxo_intent, s.signed_tx_hex, s.sweep_tx_hash$withdrawal_branch$;

  IF pg_catalog.strpos(v_definition, v_old_declaration) = 0
     OR pg_catalog.strpos(v_definition, v_old_body) = 0 THEN
    RAISE EXCEPTION 'Step 52 preflight failed: live UTXO lifecycle function differs from the reviewed contract';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old_declaration, v_new_declaration);
  v_definition := pg_catalog.replace(v_definition, v_old_body, v_new_body);
  EXECUTE v_definition;
END;
$step52_lifecycle$;

CREATE OR REPLACE FUNCTION public.reserve_utxos_for_withdrawal(
  p_withdrawal_id uuid, p_worker_id text, p_network text, p_utxos jsonb,
  p_lease_seconds integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_withdrawal public.onchain_withdrawals%ROWTYPE;
  v_network text := pg_catalog.upper(pg_catalog.btrim(coalesce(p_network, '')));
  v_item jsonb;
  v_txid text;
  v_vout integer;
  v_value bigint;
  v_count integer;
  v_unique_count integer;
  v_conflicts integer;
  v_existing_count integer;
  v_until timestamptz;
  v_rows integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required to reserve withdrawal UTXOs' USING ERRCODE = '42501';
  END IF;

  IF p_withdrawal_id IS NULL OR p_worker_id IS NULL
     OR pg_catalog.btrim(p_worker_id) = '' OR pg_catalog.length(p_worker_id) > 128
     OR v_network NOT IN ('BTC', 'LTC')
     OR p_utxos IS NULL OR pg_catalog.jsonb_typeof(p_utxos) IS DISTINCT FROM 'array'
     OR p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 1800 THEN
    RAISE EXCEPTION 'Invalid withdrawal UTXO reservation payload' USING ERRCODE = '22023';
  END IF;

  v_count := pg_catalog.jsonb_array_length(p_utxos);
  IF v_count < 1 OR v_count > 100 THEN
    RAISE EXCEPTION 'Withdrawal UTXO reservation must contain between 1 and 100 inputs' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_withdrawal
  FROM public.onchain_withdrawals WHERE id = p_withdrawal_id FOR UPDATE;

  IF NOT FOUND
     OR v_withdrawal.worker_id IS DISTINCT FROM p_worker_id
     OR v_withdrawal.lease_expires_at IS NULL
     OR v_withdrawal.lease_expires_at <= pg_catalog.clock_timestamp()
     OR pg_catalog.upper(coalesce(v_withdrawal.status, '')) <> 'PROCESSING'
     OR pg_catalog.upper(coalesce(v_withdrawal.network, '')) IS DISTINCT FROM v_network
     OR pg_catalog.upper(coalesce(v_withdrawal.asset_symbol, '')) IS DISTINCT FROM v_network
     OR nullif(pg_catalog.btrim(coalesce(v_withdrawal.tx_hash, '')), '') IS NOT NULL
     OR EXISTS (SELECT 1 FROM public.onchain_withdrawal_broadcasts b WHERE b.withdrawal_id = p_withdrawal_id) THEN
    RAISE EXCEPTION 'Active unsigned PROCESSING BTC/LTC withdrawal lease is required'
      USING ERRCODE = '42501';
  END IF;

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_utxos)
  LOOP
    IF pg_catalog.jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Withdrawal UTXO reservation entry must be an object' USING ERRCODE = '22023';
    END IF;
    v_txid := pg_catalog.lower(pg_catalog.btrim(coalesce(v_item->>'txid', '')));
    IF v_txid !~ '^[0-9a-f]{64}$'
       OR coalesce(v_item->>'vout', '') !~ '^(0|[1-9][0-9]{0,9})$'
       OR coalesce(v_item->>'value_sat', '') !~ '^[1-9][0-9]{0,15}$' THEN
      RAISE EXCEPTION 'Withdrawal UTXO reservation requires a valid outpoint and positive value_sat'
        USING ERRCODE = '22023';
    END IF;
    IF (v_item->>'vout')::numeric > 2147483647 THEN
      RAISE EXCEPTION 'Withdrawal UTXO output index exceeds the supported integer range' USING ERRCODE = '22023';
    END IF;
    v_vout := (v_item->>'vout')::integer;
    v_value := (v_item->>'value_sat')::bigint;
    IF v_value > 8400000000000000 THEN
      RAISE EXCEPTION 'Withdrawal UTXO value exceeds the supported range' USING ERRCODE = '22023';
    END IF;
  END LOOP;

  SELECT pg_catalog.count(DISTINCT pg_catalog.lower(value->>'txid') || ':' || (value->>'vout'))
    INTO v_unique_count
  FROM pg_catalog.jsonb_array_elements(p_utxos);
  IF v_unique_count <> v_count THEN
    RAISE EXCEPTION 'Withdrawal UTXO reservation contains duplicate outpoints' USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.utxo_reservations r
  WHERE r.withdrawal_id IS NOT NULL
    AND r.withdrawal_id <> p_withdrawal_id
    AND r.status = 'RESERVED'
    AND r.reserved_until <= pg_catalog.clock_timestamp()
    AND NOT EXISTS (
      SELECT 1 FROM public.onchain_withdrawals w
      LEFT JOIN public.onchain_withdrawal_broadcasts b ON b.withdrawal_id = w.id
      WHERE w.id = r.withdrawal_id
        AND (
          nullif(pg_catalog.btrim(coalesce(w.tx_hash, '')), '') IS NOT NULL
          OR nullif(pg_catalog.btrim(coalesce(b.signed_tx, '')), '') IS NOT NULL
          OR w.lease_expires_at > pg_catalog.clock_timestamp()
          OR pg_catalog.upper(coalesce(w.status, '')) IN (
            'READY_TO_BROADCAST', 'AMBIGUOUS_BROADCAST', 'BROADCASTED',
            'RECOVERY_REQUIRED', 'CONFIRMED', 'COMPLETED'
          )
        )
    );

  IF EXISTS (
    SELECT 1 FROM public.utxo_reservations r
    WHERE r.withdrawal_id = p_withdrawal_id AND r.status <> 'RESERVED'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'code', 'UTXO_RESERVATION_STATE_BLOCKED');
  END IF;

  SELECT pg_catalog.count(*) INTO v_existing_count
  FROM public.utxo_reservations r
  WHERE r.withdrawal_id = p_withdrawal_id AND r.status = 'RESERVED';

  IF v_existing_count > 0 AND (
    v_existing_count <> v_count
    OR EXISTS (
      SELECT 1 FROM public.utxo_reservations r
      WHERE r.withdrawal_id = p_withdrawal_id
        AND r.status = 'RESERVED'
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_utxos) AS i(value)
          WHERE pg_catalog.lower(i.value->>'txid') = r.txid
            AND (i.value->>'vout')::integer = r.vout
            AND (i.value->>'value_sat')::bigint = r.value_sat
        )
    )
  ) THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'code', 'UTXO_RESERVATION_MANIFEST_MISMATCH');
  END IF;

  SELECT pg_catalog.count(*) INTO v_conflicts
  FROM pg_catalog.jsonb_array_elements(p_utxos) AS item
  JOIN public.utxo_reservations r
    ON r.txid = pg_catalog.lower(item.value->>'txid')
   AND r.vout = (item.value->>'vout')::integer
   AND r.network = v_network
  WHERE r.withdrawal_id IS DISTINCT FROM p_withdrawal_id
    AND r.status IN ('RESERVED', 'SIGNED', 'BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED');

  IF v_conflicts > 0 THEN
    RETURN pg_catalog.jsonb_build_object('success', false, 'code', 'UTXO_CONFLICT');
  END IF;

  v_until := LEAST(
    v_withdrawal.lease_expires_at,
    pg_catalog.clock_timestamp() + (p_lease_seconds * interval '1 second')
  );

  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_utxos)
  LOOP
    v_txid := pg_catalog.lower(pg_catalog.btrim(v_item->>'txid'));
    v_vout := (v_item->>'vout')::integer;
    v_value := (v_item->>'value_sat')::bigint;

    INSERT INTO public.utxo_reservations (
      txid, vout, network, sweep_id, withdrawal_id, status, reserved_until, value_sat
    ) VALUES (v_txid, v_vout, v_network, NULL, p_withdrawal_id, 'RESERVED', v_until, v_value)
    ON CONFLICT (txid, vout, network)
    DO UPDATE SET
      sweep_id = NULL,
      withdrawal_id = EXCLUDED.withdrawal_id,
      status = 'RESERVED',
      reserved_until = EXCLUDED.reserved_until,
      value_sat = EXCLUDED.value_sat
    WHERE (public.utxo_reservations.withdrawal_id = p_withdrawal_id
           AND public.utxo_reservations.sweep_id IS NULL
           AND public.utxo_reservations.status = 'RESERVED')
       OR public.utxo_reservations.status = 'RELEASED';

    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'Withdrawal UTXO reservation conflict detected for outpoint %:%', v_txid, v_vout
        USING ERRCODE = '23505';
    END IF;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('success', true, 'count', v_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.sync_utxo_reservation_status_from_withdrawal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;

  IF NEW.status = 'READY_TO_BROADCAST' THEN
    UPDATE public.utxo_reservations
    SET status = 'SIGNED', reserved_until = 'infinity'::timestamptz
    WHERE withdrawal_id = NEW.id AND status IN ('RESERVED', 'SIGNED');
  ELSIF NEW.status = 'BROADCASTED' THEN
    UPDATE public.utxo_reservations
    SET status = 'BROADCASTED', reserved_until = 'infinity'::timestamptz
    WHERE withdrawal_id = NEW.id AND status IN ('RESERVED', 'SIGNED', 'BROADCASTED');
  ELSIF NEW.status IN ('AMBIGUOUS_BROADCAST', 'RECOVERY_REQUIRED') THEN
    UPDATE public.utxo_reservations
    SET status = 'RECOVERY_REQUIRED', reserved_until = 'infinity'::timestamptz
    WHERE withdrawal_id = NEW.id AND status IN ('RESERVED', 'SIGNED', 'BROADCASTED', 'RECOVERY_REQUIRED');
  ELSIF NEW.status IN ('CONFIRMED', 'COMPLETED') THEN
    UPDATE public.utxo_reservations
    SET status = 'CONFIRMED', reserved_until = 'infinity'::timestamptz
    WHERE withdrawal_id = NEW.id AND status IN ('RESERVED', 'SIGNED', 'BROADCASTED', 'RECOVERY_REQUIRED', 'CONFIRMED');
  ELSIF NEW.status IN ('FAILED', 'CANCELLED', 'REJECTED') THEN
    IF nullif(pg_catalog.btrim(coalesce(NEW.tx_hash, '')), '') IS NOT NULL
       OR EXISTS (SELECT 1 FROM public.onchain_withdrawal_broadcasts b WHERE b.withdrawal_id = NEW.id) THEN
      UPDATE public.utxo_reservations
      SET status = 'RECOVERY_REQUIRED', reserved_until = 'infinity'::timestamptz
      WHERE withdrawal_id = NEW.id AND status IN ('RESERVED', 'SIGNED', 'BROADCASTED', 'RECOVERY_REQUIRED');
    ELSE
      UPDATE public.utxo_reservations
      SET status = 'RELEASED', reserved_until = pg_catalog.clock_timestamp()
      WHERE withdrawal_id = NEW.id AND status = 'RESERVED';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_utxo_reservation_status_from_withdrawal ON public.onchain_withdrawals;
CREATE TRIGGER trg_sync_utxo_reservation_status_from_withdrawal
AFTER UPDATE OF status ON public.onchain_withdrawals
FOR EACH ROW
WHEN (upper(coalesce(NEW.network, '')) IN ('BTC', 'LTC'))
EXECUTE FUNCTION public.sync_utxo_reservation_status_from_withdrawal();

REVOKE ALL ON FUNCTION public.reserve_utxos_for_withdrawal(uuid,text,text,jsonb,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_utxos_for_withdrawal(uuid,text,text,jsonb,integer)
  TO service_role, postgres;
REVOKE ALL ON FUNCTION public.protect_signed_utxo_reservation_lifecycle()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.sync_utxo_reservation_status_from_withdrawal()
  FROM PUBLIC, anon, authenticated, service_role;
