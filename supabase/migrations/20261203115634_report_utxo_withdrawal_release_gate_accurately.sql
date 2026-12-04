BEGIN;

-- BTC/LTC UTXO withdrawal request, reservation, signed-intent, broadcast,
-- and recovery contracts are installed. Readiness must report their actual
-- release interlock state instead of claiming the implementation is absent.
DO $migration$
DECLARE
  v_definition text;
  v_old text := $old$
  -- BTC/LTC payout signing is not implemented in the active withdrawal worker.
  -- Keep custody readiness blocked until durable UTXO payout preparation,
  -- persistence-before-broadcast, broadcast recovery, and settlement exist.
  v_blockers := pg_catalog.array_append(v_blockers, 'BTC_LTC_ONCHAIN_WITHDRAWALS_NOT_IMPLEMENTED');
$old$;
  v_new text := $new$
  -- BTC/LTC UTXO payout code and database contracts are present, but the
  -- independent database release interlock remains OFF by default. Verify
  -- both request/claim RPCs and durable reservation/signing contracts before
  -- allowing readiness to pass this particular gate.
  IF NOT EXISTS (
    SELECT 1
    FROM public.platform_settings AS settings
    WHERE settings.id = 1
      AND settings.utxo_withdrawals_enabled IS TRUE
  ) THEN
    v_blockers := pg_catalog.array_append(
      v_blockers,
      'BTC_LTC_UTXO_WITHDRAWALS_RELEASE_INTERLOCK_DISABLED'
    );
  ELSIF
    pg_catalog.to_regprocedure('public.request_withdrawal(uuid,text,text,numeric,numeric,text,numeric)') IS NULL
    OR pg_catalog.to_regprocedure('public.claim_pending_withdrawals(integer,text)') IS NULL
    OR pg_catalog.to_regprocedure('public.reserve_utxos_for_withdrawal(uuid,text,text,jsonb,integer)') IS NULL
    OR pg_catalog.to_regprocedure('public.persist_signed_utxo_withdrawal(uuid,text,text,text,text,jsonb)') IS NULL
    OR pg_catalog.to_regclass('public.utxo_reservations') IS NULL
    OR pg_catalog.to_regclass('public.onchain_withdrawal_broadcasts') IS NULL
  THEN
    v_blockers := pg_catalog.array_append(
      v_blockers,
      'BTC_LTC_UTXO_WITHDRAWAL_CONTRACT_INCOMPLETE'
    );
  END IF;
$new$;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef(
    'public.get_wallet_custody_runtime_readiness()'::regprocedure
  );

  IF pg_catalog.strpos(v_definition, v_old) = 0 THEN
    RAISE EXCEPTION 'Wallet readiness UTXO blocker anchor changed; migration aborted';
  END IF;

  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  IF pg_catalog.strpos(v_definition, 'BTC_LTC_ONCHAIN_WITHDRAWALS_NOT_IMPLEMENTED') > 0
     OR pg_catalog.strpos(v_definition, 'BTC_LTC_UTXO_WITHDRAWALS_RELEASE_INTERLOCK_DISABLED') = 0
     OR pg_catalog.strpos(v_definition, 'BTC_LTC_UTXO_WITHDRAWAL_CONTRACT_INCOMPLETE') = 0 THEN
    RAISE EXCEPTION 'Wallet readiness UTXO blocker postcondition failed';
  END IF;

  EXECUTE v_definition;
END;
$migration$;

COMMIT;
