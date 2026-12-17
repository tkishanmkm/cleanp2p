BEGIN;

-- Litecoin is explicitly outside the selected PublicAML coverage. Disable it
-- in the canonical registry so no new WAYONES deposit/withdrawal flow is
-- advertised or accepted until a KYT provider with LTC coverage is approved.
UPDATE public.asset_networks
   SET is_enabled = FALSE,
       is_deposit_enabled = FALSE,
       is_withdrawal_enabled = FALSE,
       updated_at = pg_catalog.clock_timestamp()
 WHERE upper(network_code) = 'LTC';

UPDATE public.assets
   SET is_enabled = FALSE
 WHERE upper(code) = 'LTC';

-- Private service-to-service audit log for every on-chain KYT decision.
-- No customer-facing role can read or alter this table.
CREATE TABLE IF NOT EXISTS public.onchain_kyt_screenings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_type TEXT NOT NULL CHECK (operation_type IN ('deposit', 'withdrawal')),
  operation_id UUID,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK (direction IN ('deposit', 'withdrawal')),
  network_code TEXT NOT NULL CHECK (length(network_code) BETWEEN 2 AND 16),
  asset_code TEXT NOT NULL CHECK (length(asset_code) BETWEEN 2 AND 16),
  counterparty_addresses TEXT[] NOT NULL
    CHECK (cardinality(counterparty_addresses) BETWEEN 1 AND 100)
    CHECK (array_position(counterparty_addresses, '') IS NULL),
  tx_hash TEXT,
  provider_name TEXT NOT NULL CHECK (length(provider_name) BETWEEN 1 AND 64),
  decision TEXT NOT NULL CHECK (decision IN ('APPROVED', 'MANUAL_REVIEW', 'REJECTED', 'SCREENING_UNAVAILABLE')),
  risk_score NUMERIC(5,2) CHECK (risk_score IS NULL OR (risk_score >= 0 AND risk_score <= 100)),
  reason_codes TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  screening_reference TEXT CHECK (screening_reference IS NULL OR length(screening_reference) <= 128),
  transaction_screening_reference TEXT CHECK (transaction_screening_reference IS NULL OR length(pg_catalog.btrim(transaction_screening_reference)) BETWEEN 1 AND 128),
  transaction_risk_score NUMERIC(5,2) CHECK (transaction_risk_score IS NULL OR (transaction_risk_score >= 0 AND transaction_risk_score <= 100)),
  transaction_risk_level TEXT CHECK (transaction_risk_level IS NULL OR transaction_risk_level IN ('low', 'medium', 'high', 'critical', 'none')),
  transaction_decision TEXT CHECK (transaction_decision IS NULL OR transaction_decision IN ('allow', 'review', 'block')),
  transaction_block_number BIGINT CHECK (transaction_block_number IS NULL OR transaction_block_number > 0),
  transaction_focus_address TEXT CHECK (transaction_focus_address IS NULL OR length(pg_catalog.btrim(transaction_focus_address)) BETWEEN 1 AND 256),
  evaluated_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT onchain_kyt_screening_direction_matches_operation
    CHECK (direction = operation_type),
  CONSTRAINT onchain_kyt_deposit_has_identity
    CHECK (operation_type <> 'deposit' OR (operation_id IS NOT NULL AND tx_hash IS NOT NULL))
);

ALTER TABLE public.onchain_kyt_screenings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.onchain_kyt_screenings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.onchain_kyt_screenings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.onchain_kyt_screenings TO service_role;

CREATE INDEX IF NOT EXISTS idx_onchain_kyt_screenings_operation_latest
  ON public.onchain_kyt_screenings (operation_type, operation_id, evaluated_at DESC)
  WHERE operation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_onchain_kyt_screenings_tx_latest
  ON public.onchain_kyt_screenings (network_code, tx_hash, evaluated_at DESC)
  WHERE tx_hash IS NOT NULL;

COMMENT ON TABLE public.onchain_kyt_screenings IS
  'Append-only service-role KYT decision audit. Deposit credit requires address and transaction-level PublicAML approval; public/client roles have no access.';

-- The canonical deposit credit RPC updates onchain_deposits from PENDING to
-- CONFIRMED in the same transaction as the wallet/ledger credit. This trigger
-- makes a recent approved KYT audit row a database-level prerequisite, so a
-- missed application check cannot credit an on-chain deposit.
CREATE OR REPLACE FUNCTION public.guard_onchain_deposit_credit_requires_kyt()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_needs_kyt BOOLEAN := FALSE;
  v_has_approval BOOLEAN := FALSE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_needs_kyt := upper(pg_catalog.btrim(coalesce(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  ELSE
    v_needs_kyt :=
      upper(pg_catalog.btrim(coalesce(OLD.status, ''))) NOT IN ('CONFIRMED', 'CREDITED')
      AND upper(pg_catalog.btrim(coalesce(NEW.status, ''))) IN ('CONFIRMED', 'CREDITED');
  END IF;

  IF NOT v_needs_kyt THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.onchain_kyt_screenings AS screening
     WHERE screening.operation_type = 'deposit'
       AND screening.operation_id = NEW.id
       AND screening.user_id = NEW.user_id
       AND upper(screening.network_code) = upper(NEW.network)
       AND upper(screening.asset_code) = upper(NEW.asset_symbol)
       AND lower(screening.tx_hash) = lower(NEW.tx_hash)
       AND screening.provider_name = 'publicaml'
       AND screening.decision = 'APPROVED'
       AND screening.transaction_screening_reference IS NOT NULL
       AND pg_catalog.btrim(screening.transaction_screening_reference) <> ''
       AND screening.transaction_risk_score IS NOT NULL
       AND screening.transaction_decision = 'allow'
       AND screening.transaction_block_number = NEW.block_number
       AND lower(screening.transaction_focus_address) = lower(NEW.to_address)
       AND screening.evaluated_at >= pg_catalog.clock_timestamp() - INTERVAL '15 minutes'
       AND screening.evaluated_at <= pg_catalog.clock_timestamp() + INTERVAL '2 minutes'
       AND EXISTS (
         SELECT 1
           FROM public.deposits AS credited_deposit
          WHERE credited_deposit.user_id = NEW.user_id
            AND lower(credited_deposit.tx_hash) = lower(NEW.tx_hash)
            AND upper(credited_deposit.chain) = upper(NEW.network)
            AND upper(credited_deposit.token_symbol) = upper(NEW.asset_symbol)
            AND upper(credited_deposit.asset) = upper(NEW.asset)
            AND credited_deposit.amount = NEW.amount
            AND (CASE
                   WHEN upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                   THEN lower(pg_catalog.btrim(credited_deposit.to_address))
                   ELSE pg_catalog.btrim(credited_deposit.to_address)
                 END) = (CASE
                   WHEN upper(NEW.network) IN ('ETH', 'ERC20', 'BEP20')
                   THEN lower(pg_catalog.btrim(NEW.to_address))
                   ELSE pg_catalog.btrim(NEW.to_address)
                 END)
            AND credited_deposit.output_index = NEW.output_index
            AND credited_deposit.block_number = NEW.block_number
            -- UTXO inputs can have multiple source addresses; the legacy
            -- deposits.from_address column is intentionally empty for them.
            -- Their full independently verified sender set is retained in the
            -- append-only KYT audit row and must be non-empty by table constraint.
            AND (
              upper(NEW.network) IN ('BTC', 'LTC')
              OR EXISTS (
                SELECT 1
                  FROM pg_catalog.unnest(screening.counterparty_addresses) AS source(address)
                 WHERE lower(pg_catalog.btrim(source.address)) = lower(pg_catalog.btrim(credited_deposit.from_address))
              )
            )
       )
  )
  INTO v_has_approval;

  IF NOT v_has_approval THEN
    RAISE EXCEPTION 'ONCHAIN_KYT_APPROVAL_REQUIRED: deposit credit requires recent matching PublicAML address and transaction approvals.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.guard_onchain_deposit_credit_requires_kyt() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.guard_onchain_deposit_credit_requires_kyt() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_onchain_deposit_credit_requires_kyt ON public.onchain_deposits;
CREATE TRIGGER trg_onchain_deposit_credit_requires_kyt
  BEFORE INSERT OR UPDATE OF status
  ON public.onchain_deposits
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_onchain_deposit_credit_requires_kyt();

COMMIT;
