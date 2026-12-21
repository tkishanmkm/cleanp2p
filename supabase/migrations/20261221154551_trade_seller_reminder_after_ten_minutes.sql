-- Server-enforced seller reminder: one bell notification per trade, with bounded email retries.
CREATE TABLE IF NOT EXISTS public.trade_seller_reminders (
    trade_id uuid PRIMARY KEY REFERENCES public.trades(id) ON DELETE RESTRICT,
    buyer_id uuid NOT NULL,
    seller_id uuid NOT NULL,
    paid_at timestamptz NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    email_status text NOT NULL DEFAULT 'PENDING'
        CHECK (email_status IN ('PENDING', 'SENDING', 'SENT', 'FAILED')),
    email_attempts integer NOT NULL DEFAULT 0
        CHECK (email_attempts >= 0 AND email_attempts <= 3),
    email_attempted_at timestamptz,
    email_sent_at timestamptz,
    email_error_code text,
    created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT trade_seller_reminders_distinct_participants
      CHECK (buyer_id <> seller_id)
);

ALTER TABLE public.trade_seller_reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trade_seller_reminders FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.trade_seller_reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.trade_seller_reminders TO service_role;
GRANT ALL ON TABLE public.trade_seller_reminders TO postgres;

CREATE INDEX IF NOT EXISTS idx_trade_seller_reminders_email_retry
  ON public.trade_seller_reminders (email_status, email_attempted_at)
  WHERE email_status IN ('PENDING', 'FAILED', 'SENDING');

COMMENT ON TABLE public.trade_seller_reminders IS
  'One buyer-triggered seller reminder per paid trade. Private server-only outbox; never contains email addresses or user-entered text.';

CREATE OR REPLACE FUNCTION public.request_trade_seller_reminder(
    p_trade_id uuid,
    p_caller_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_trade record;
    v_paid_at timestamptz;
    v_buyer_id uuid;
    v_seller_id uuid;
    v_created boolean := false;
    v_should_send_email boolean := false;
    v_reminder public.trade_seller_reminders%ROWTYPE;
    v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
    IF COALESCE(auth.jwt() ->> 'role', '') <> 'service_role' THEN
        RAISE EXCEPTION 'Trusted server execution required.' USING ERRCODE = '42501';
    END IF;

    IF p_trade_id IS NULL OR p_caller_id IS NULL THEN
        RAISE EXCEPTION 'Trade and buyer identity are required.' USING ERRCODE = '22023';
    END IF;

    SELECT t.id, t.buyer_id, t.seller_id, t.status::text AS status,
           t.escrow_status, t.paid_at, t.marked_paid_at, t.is_disputed,
           t.released_at, t.cancelled_at, t.completed_at, t.expired_at
      INTO v_trade
      FROM public.trades AS t
     WHERE t.id = p_trade_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Trade not found.' USING ERRCODE = 'P0002';
    END IF;

    IF v_trade.buyer_id IS DISTINCT FROM p_caller_id::text THEN
        RAISE EXCEPTION 'Only the trade buyer can remind the seller.' USING ERRCODE = '42501';
    END IF;

    v_paid_at := COALESCE(v_trade.paid_at, v_trade.marked_paid_at);

    IF v_paid_at IS NULL
       OR pg_catalog.lower(COALESCE(v_trade.status, '')) NOT IN ('paid', 'buyer_marked_paid', 'payment_sent')
       OR pg_catalog.lower(COALESCE(v_trade.escrow_status, '')) <> 'paid' THEN
        RAISE EXCEPTION 'The buyer must mark the trade as paid before reminding the seller.' USING ERRCODE = '23514';
    END IF;

    IF COALESCE(v_trade.is_disputed, false)
       OR pg_catalog.lower(COALESCE(v_trade.status, '')) IN ('disputed', 'dispute', 'released', 'completed', 'cancelled', 'canceled', 'expired')
       OR pg_catalog.lower(COALESCE(v_trade.escrow_status, '')) IN ('disputed', 'released', 'completed', 'cancelled', 'canceled', 'expired')
       OR v_trade.released_at IS NOT NULL
       OR v_trade.cancelled_at IS NOT NULL
       OR v_trade.completed_at IS NOT NULL
       OR v_trade.expired_at IS NOT NULL THEN
        RAISE EXCEPTION 'A terminal or disputed trade cannot send a seller reminder.' USING ERRCODE = '23514';
    END IF;

    IF v_paid_at > v_now - interval '10 minutes' THEN
        RAISE EXCEPTION 'Seller reminders are available ten minutes after the buyer marks the trade as paid.' USING ERRCODE = '23514';
    END IF;

    BEGIN
        v_buyer_id := v_trade.buyer_id::uuid;
        v_seller_id := v_trade.seller_id::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Trade participant identity is invalid.' USING ERRCODE = '22023';
    END;

    IF v_buyer_id = v_seller_id THEN
        RAISE EXCEPTION 'Trade participants must be different.' USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.trade_seller_reminders (
        trade_id, buyer_id, seller_id, paid_at
    ) VALUES (
        p_trade_id, v_buyer_id, v_seller_id, v_paid_at
    )
    ON CONFLICT (trade_id) DO NOTHING
    RETURNING true INTO v_created;

    v_created := COALESCE(v_created, false);

    SELECT *
      INTO v_reminder
      FROM public.trade_seller_reminders
     WHERE trade_id = p_trade_id
     FOR UPDATE;

    IF NOT FOUND
       OR v_reminder.buyer_id <> v_buyer_id
       OR v_reminder.seller_id <> v_seller_id
       OR v_reminder.paid_at IS DISTINCT FROM v_paid_at THEN
        RAISE EXCEPTION 'Reminder identity no longer matches the paid trade.' USING ERRCODE = '23514';
    END IF;

    IF v_created THEN
        INSERT INTO public.notifications (
            user_id, dedupe_key, title, message, type, "read", is_read, metadata, created_at
        ) VALUES (
            v_seller_id,
            'trade:' || p_trade_id::text || ':seller-reminder:' || v_seller_id::text,
            'Buyer is waiting for a payment review',
            'The buyer has asked you to review the payment status. Verify your receiving account before releasing escrow.',
            'trade_action',
            false,
            false,
            pg_catalog.jsonb_build_object('link', '/trade/' || p_trade_id::text, 'event', 'SELLER_REMINDER'),
            v_now
        )
        ON CONFLICT (user_id, dedupe_key) DO NOTHING;
    END IF;

    IF v_reminder.email_status = 'SENT' THEN
        v_should_send_email := false;
    ELSIF v_reminder.email_attempts < 3
       AND (
          v_reminder.email_attempted_at IS NULL
          OR v_reminder.email_attempted_at < v_now - interval '2 minutes'
       )
       AND v_reminder.email_status <> 'SENDING' THEN
        UPDATE public.trade_seller_reminders
           SET email_status = 'SENDING',
               email_attempts = email_attempts + 1,
               email_attempted_at = v_now,
               email_error_code = NULL,
               updated_at = v_now
         WHERE trade_id = p_trade_id
         RETURNING * INTO v_reminder;
        v_should_send_email := true;
    ELSIF v_reminder.email_status = 'SENDING'
       AND v_reminder.email_attempted_at < v_now - interval '2 minutes'
       AND v_reminder.email_attempts < 3 THEN
        UPDATE public.trade_seller_reminders
           SET email_attempts = email_attempts + 1,
               email_attempted_at = v_now,
               email_error_code = NULL,
               updated_at = v_now
         WHERE trade_id = p_trade_id
         RETURNING * INTO v_reminder;
        v_should_send_email := true;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'created', v_created,
        'should_send_email', v_should_send_email,
        'email_status', v_reminder.email_status,
        'email_attempts', v_reminder.email_attempts,
        'paid_at', v_paid_at,
        'requested_at', v_reminder.requested_at
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.request_trade_seller_reminder(uuid, uuid) FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.request_trade_seller_reminder(uuid, uuid) TO service_role, postgres;
