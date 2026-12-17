-- Archive and permanently quarantine legacy orphaned deposit_addresses rows
-- without deleting historical chain evidence. Prevents reactivation/reuse and
-- records any late deposit arriving at quarantined addresses for support triage.
BEGIN;

CREATE TABLE IF NOT EXISTS public.legacy_quarantined_deposit_addresses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    legacy_deposit_address_id uuid UNIQUE NOT NULL,
    legacy_user_id uuid NOT NULL,
    asset_code text NOT NULL,
    network_code text NOT NULL,
    address text NOT NULL,
    derivation_path text,
    derivation_index integer,
    xpub_fingerprint text,
    quarantine_reason text NOT NULL,
    had_prior_ledger_activity boolean NOT NULL DEFAULT false,
    quarantined_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network_code, address)
);

CREATE TABLE IF NOT EXISTS public.legacy_quarantined_deposit_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    quarantined_address_id uuid NOT NULL REFERENCES public.legacy_quarantined_deposit_addresses(id) ON DELETE RESTRICT,
    tx_hash text NOT NULL,
    output_index integer NOT NULL DEFAULT 0,
    asset_code text NOT NULL,
    network_code text NOT NULL,
    amount numeric(36, 18) NOT NULL CHECK (amount >= 0),
    triage_status text NOT NULL DEFAULT 'PENDING_MANUAL_TRIAGE' CHECK (triage_status IN ('PENDING_MANUAL_TRIAGE', 'SWEPT_TO_COLD', 'REFUNDED', 'IGNORED')),
    notes text,
    detected_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (network_code, tx_hash, output_index)
);

ALTER TABLE public.legacy_quarantined_deposit_addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legacy_quarantined_deposit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.legacy_quarantined_deposit_addresses FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.legacy_quarantined_deposit_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.legacy_quarantined_deposit_addresses TO service_role;
GRANT ALL ON TABLE public.legacy_quarantined_deposit_events TO service_role;

DROP POLICY IF EXISTS "Quarantined legacy addresses service_role only" ON public.legacy_quarantined_deposit_addresses;
CREATE POLICY "Quarantined legacy addresses service_role only"
ON public.legacy_quarantined_deposit_addresses
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

DROP POLICY IF EXISTS "Quarantined legacy deposit events service_role only" ON public.legacy_quarantined_deposit_events;
CREATE POLICY "Quarantined legacy deposit events service_role only"
ON public.legacy_quarantined_deposit_events
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

-- Snapshot all inactive orphaned deposit_addresses lacking an active Auth user/profile.
INSERT INTO public.legacy_quarantined_deposit_addresses (
    legacy_deposit_address_id,
    legacy_user_id,
    asset_code,
    network_code,
    address,
    derivation_path,
    derivation_index,
    xpub_fingerprint,
    quarantine_reason,
    had_prior_ledger_activity
)
SELECT
    d.id,
    d.user_id,
    COALESCE(d.asset_code, d.asset_symbol, d.crypto, 'UNKNOWN'),
    COALESCE(d.network_code, d.network, d.chain, 'UNKNOWN'),
    d.address,
    d.derivation_path,
    d.derivation_index,
    d.xpub_fingerprint,
    'ORPHANED_NO_AUTH_PROFILE_NO_XPUB_FINGERPRINT',
    EXISTS (
        SELECT 1
        FROM public.ledger_entries le
        WHERE le.user_id::text = d.user_id::text
    )
FROM public.deposit_addresses d
WHERE d.is_active = false
  AND (
    LOWER(COALESCE(d.status, '')) = 'orphaned'
    OR d.xpub_fingerprint IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = d.user_id)
  )
ON CONFLICT (legacy_deposit_address_id) DO NOTHING;

-- Prevent any quarantined/orphaned row in deposit_addresses from ever being reactivated
-- or reassigned to another user_id.
CREATE OR REPLACE FUNCTION public.prevent_quarantined_deposit_address_reactivation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM public.legacy_quarantined_deposit_addresses q
        WHERE q.legacy_deposit_address_id = OLD.id
    ) THEN
        IF NEW.is_active IS DISTINCT FROM false
           OR LOWER(COALESCE(NEW.status, '')) IS DISTINCT FROM 'orphaned'
           OR NEW.user_id IS DISTINCT FROM OLD.user_id
           OR NEW.address IS DISTINCT FROM OLD.address THEN
            RAISE EXCEPTION 'Quarantined legacy deposit addresses cannot be reactivated, reassigned, or altered.'
                USING ERRCODE = '42501', DETAIL = 'QUARANTINED_LEGACY_DEPOSIT_ADDRESS_IMMUTABLE';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.prevent_quarantined_deposit_address_reactivation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_deposit_addresses_quarantine_lock ON public.deposit_addresses;
CREATE TRIGGER trg_deposit_addresses_quarantine_lock
BEFORE UPDATE ON public.deposit_addresses
FOR EACH ROW
EXECUTE FUNCTION public.prevent_quarantined_deposit_address_reactivation();

-- Service-role-only helper to log late deposits hitting a quarantined legacy address
-- without crediting any wallet balance.
CREATE OR REPLACE FUNCTION public.record_legacy_quarantined_deposit_event(
    p_network_code text,
    p_address text,
    p_tx_hash text,
    p_output_index integer,
    p_asset_code text,
    p_amount numeric,
    p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_quarantine_id uuid;
    v_event_id uuid;
BEGIN
    IF COALESCE(auth.role() = 'service_role', false) IS NOT TRUE
       AND COALESCE(current_setting('role', true) = 'service_role', false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Service role is required to record quarantined legacy deposit events.'
            USING ERRCODE = '42501';
    END IF;

    SELECT id INTO v_quarantine_id
    FROM public.legacy_quarantined_deposit_addresses
    WHERE UPPER(network_code) = UPPER(BTRIM(p_network_code))
      AND (
        address = BTRIM(p_address)
        OR (LOWER(address) = LOWER(BTRIM(p_address)) AND address ~* '^0x|^bc1|^ltc1')
      )
    LIMIT 1;

    IF v_quarantine_id IS NULL THEN
        RAISE EXCEPTION 'Address is not in the quarantined legacy registry.'
            USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.legacy_quarantined_deposit_events (
        quarantined_address_id,
        tx_hash,
        output_index,
        asset_code,
        network_code,
        amount,
        notes
    )
    VALUES (
        v_quarantine_id,
        BTRIM(p_tx_hash),
        COALESCE(p_output_index, 0),
        UPPER(BTRIM(p_asset_code)),
        UPPER(BTRIM(p_network_code)),
        p_amount,
        p_notes
    )
    ON CONFLICT (network_code, tx_hash, output_index) DO UPDATE
    SET notes = COALESCE(EXCLUDED.notes, public.legacy_quarantined_deposit_events.notes)
    RETURNING id INTO v_event_id;

    RETURN v_event_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_legacy_quarantined_deposit_event(text, text, text, integer, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_legacy_quarantined_deposit_event(text, text, text, integer, text, numeric, text) TO service_role;

COMMIT;
