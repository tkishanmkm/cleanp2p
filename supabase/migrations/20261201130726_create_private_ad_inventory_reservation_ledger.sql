BEGIN;

-- SELL inventory is principal-only collateral. Network/escrow fees are charged
-- separately at trade initiation. Do not reuse wallet_assets.reserved_balance:
-- it is a legacy alias for locked_balance in this project.
CREATE TABLE public.ad_inventory_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ad_id TEXT NOT NULL REFERENCES public.ads(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    public_ad_id TEXT NOT NULL,
    owner_id UUID NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    asset_symbol TEXT NOT NULL CHECK (asset_symbol IN ('USDT', 'BTC', 'ETH', 'LTC')),
    total_reserved_amount NUMERIC(36,18) NOT NULL CHECK (total_reserved_amount > 0),
    remaining_amount NUMERIC(36,18) NOT NULL CHECK (remaining_amount >= 0),
    in_escrow_amount NUMERIC(36,18) NOT NULL DEFAULT 0 CHECK (in_escrow_amount >= 0),
    consumed_amount NUMERIC(36,18) NOT NULL DEFAULT 0 CHECK (consumed_amount >= 0),
    released_amount NUMERIC(36,18) NOT NULL DEFAULT 0 CHECK (released_amount >= 0),
    status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DEPLETED', 'PAUSED', 'CLOSED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT ad_inventory_reservations_ad_id_key UNIQUE (ad_id),
    CONSTRAINT ad_inventory_reservations_public_ad_id_key UNIQUE (public_ad_id),
    CONSTRAINT ad_inventory_reservations_conservation_check CHECK (
        total_reserved_amount = remaining_amount + in_escrow_amount + consumed_amount + released_amount
    ),
    CONSTRAINT ad_inventory_reservations_status_remaining_check CHECK (
        (status = 'ACTIVE' AND remaining_amount > 0)
        OR (status <> 'ACTIVE' AND remaining_amount = 0)
    ),
    CONSTRAINT ad_inventory_reservations_closed_escrow_check CHECK (
        status <> 'CLOSED' OR in_escrow_amount = 0
    ),
    CONSTRAINT ad_inventory_reservations_composite_key UNIQUE (id, ad_id, owner_id, asset_symbol)
);

CREATE INDEX ad_inventory_reservations_owner_asset_status_idx
    ON public.ad_inventory_reservations (owner_id, asset_symbol, status);

CREATE TABLE public.ad_inventory_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL,
    ad_id TEXT NOT NULL,
    owner_id UUID NOT NULL,
    asset_symbol TEXT NOT NULL,
    trade_id UUID NOT NULL REFERENCES public.trades(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    principal_amount NUMERIC(36,18) NOT NULL CHECK (principal_amount > 0),
    state TEXT NOT NULL CHECK (state IN ('IN_ESCROW', 'CONSUMED', 'RESTORED_TO_AD', 'RETURNED_TO_WALLET')),
    idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 180),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    settled_at TIMESTAMPTZ,
    CONSTRAINT ad_inventory_allocations_trade_id_key UNIQUE (trade_id),
    CONSTRAINT ad_inventory_allocations_reservation_identity_fkey
      FOREIGN KEY (reservation_id, ad_id, owner_id, asset_symbol)
      REFERENCES public.ad_inventory_reservations (id, ad_id, owner_id, asset_symbol)
      ON UPDATE CASCADE ON DELETE RESTRICT,
    CONSTRAINT ad_inventory_allocations_terminal_time_check CHECK (
        (state = 'IN_ESCROW' AND settled_at IS NULL)
        OR (state <> 'IN_ESCROW' AND settled_at IS NOT NULL)
    )
);

CREATE INDEX ad_inventory_allocations_reservation_state_idx
    ON public.ad_inventory_allocations (reservation_id, state, created_at);

CREATE TABLE public.ad_inventory_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id UUID NOT NULL REFERENCES public.ad_inventory_reservations(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    allocation_id UUID REFERENCES public.ad_inventory_allocations(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    trade_id UUID REFERENCES public.trades(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    owner_id UUID NOT NULL REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
    actor_id UUID REFERENCES public.profiles(id) ON UPDATE CASCADE ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN (
        'RESERVED', 'ALLOCATED', 'RESTORED_TO_AD', 'RETURNED_TO_WALLET',
        'CONSUMED', 'RELEASED', 'REACTIVATED'
    )),
    amount NUMERIC(36,18) NOT NULL CHECK (amount > 0),
    idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 180),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX ad_inventory_events_reservation_created_idx
    ON public.ad_inventory_events (reservation_id, created_at DESC);
CREATE INDEX ad_inventory_events_trade_created_idx
    ON public.ad_inventory_events (trade_id, created_at DESC)
    WHERE trade_id IS NOT NULL;

ALTER TABLE public.ad_inventory_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_inventory_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_inventory_events ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.reject_ad_inventory_event_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
    RAISE EXCEPTION 'SELL inventory audit events are append-only.'
        USING ERRCODE = '55000', DETAIL = 'AD_INVENTORY_EVENT_IMMUTABLE';
END;
$function$;

CREATE TRIGGER ad_inventory_events_append_only
    BEFORE UPDATE OR DELETE ON public.ad_inventory_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_ad_inventory_event_mutation();

REVOKE ALL ON FUNCTION public.reject_ad_inventory_event_mutation() FROM PUBLIC, anon, authenticated, service_role;
-- No direct PostgREST/table access is granted. Future SECURITY DEFINER RPCs
-- owned by postgres perform all reserve/allocate/restore/consume transitions.
REVOKE ALL ON TABLE public.ad_inventory_reservations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.ad_inventory_allocations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.ad_inventory_events FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE public.ad_inventory_reservations IS
    'Private principal-only SELL ad inventory ledger. Conservation invariant: total = remaining + in-escrow + consumed + released. No direct client DML; trusted atomic RPCs only.';
COMMENT ON TABLE public.ad_inventory_allocations IS
    'Private one-allocation-per-trade mapping for SELL inventory. IN_ESCROW transitions once to CONSUMED, RESTORED_TO_AD, or RETURNED_TO_WALLET.';
COMMENT ON TABLE public.ad_inventory_events IS
    'Private idempotent event ledger for SELL inventory reserve, allocation, restoration, release, and consumption transitions.';

-- Feature remains disabled until atomic create, trade, cancel, expiry, pause,
-- release, and dispute-settlement RPCs plus isolated concurrency tests are complete.
INSERT INTO public.system_settings (key, value)
VALUES ('sell_ad_inventory_enabled', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

NOTIFY pgrst, 'reload schema';
COMMIT;