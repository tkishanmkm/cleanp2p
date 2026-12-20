BEGIN;

-- Only one pending appeal per user/reference is permitted. Historical appeals
-- remain intact after status changes, so users can appeal again when an
-- earlier appeal has been resolved.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.p2p_appeals
     WHERE status = 'pending' AND restriction_id IS NOT NULL
     GROUP BY user_id, restriction_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate pending P2P appeals exist for a restriction; reconcile before adding uniqueness.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.p2p_appeals
     WHERE status = 'pending' AND event_id IS NOT NULL
     GROUP BY user_id, event_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate pending P2P appeals exist for a responsibility event; reconcile before adding uniqueness.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.p2p_appeals
     WHERE status = 'pending' AND trade_id IS NOT NULL
     GROUP BY user_id, trade_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate pending P2P appeals exist for a trade; reconcile before adding uniqueness.';
  END IF;
END;
$migration$;

CREATE UNIQUE INDEX IF NOT EXISTS p2p_appeals_one_pending_per_restriction_idx
  ON public.p2p_appeals (user_id, restriction_id)
  WHERE status = 'pending' AND restriction_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS p2p_appeals_one_pending_per_event_idx
  ON public.p2p_appeals (user_id, event_id)
  WHERE status = 'pending' AND event_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS p2p_appeals_one_pending_per_trade_idx
  ON public.p2p_appeals (user_id, trade_id)
  WHERE status = 'pending' AND trade_id IS NOT NULL;

COMMIT;
