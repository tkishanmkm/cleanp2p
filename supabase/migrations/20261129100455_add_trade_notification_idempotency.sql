-- Durable, per-recipient notification idempotency for P2P trade lifecycle events.
BEGIN;
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS dedupe_key text;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedupe_key
  ON public.notifications (user_id, dedupe_key);

COMMENT ON COLUMN public.notifications.dedupe_key IS
  'Optional deterministic event key scoped to recipient; NULL for legacy/general notifications. Prevents duplicate P2P lifecycle notifications on request retries.';
COMMIT;
