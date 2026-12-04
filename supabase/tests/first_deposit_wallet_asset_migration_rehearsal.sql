-- Disposable PostgreSQL 17 rehearsal only.
-- Create a fresh temporary cluster, connect as postgres, run this file,
-- then apply 20261203144955_initialize_wallet_asset_on_first_deposit.sql
-- and run first_deposit_wallet_asset_migration_assertions.sql.
-- Never run this setup file in production.
\set ON_ERROR_STOP on

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END;
$roles$;

CREATE TABLE public.wallet_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  asset_symbol text NOT NULL,
  balance numeric DEFAULT 0,
  locked_balance numeric DEFAULT 0,
  reserved_balance numeric NOT NULL DEFAULT 0,
  in_escrow numeric DEFAULT 0,
  in_withdrawal numeric DEFAULT 0,
  ad_reserved_balance numeric NOT NULL DEFAULT 0,
  UNIQUE(user_id,asset_symbol)
);
CREATE TABLE public.assets(code text PRIMARY KEY,is_enabled boolean NOT NULL DEFAULT true);
CREATE TABLE public.ledger_entries(user_id uuid NOT NULL,asset text,crypto text);

CREATE OR REPLACE FUNCTION public.process_deposit_atomic(
  p_destination_address text,p_asset_symbol text,p_network_code text,p_amount numeric,
  p_tx_hash text,p_output_index integer DEFAULT 0,p_block_number bigint DEFAULT NULL,
  p_from_address text DEFAULT NULL,p_token_contract text DEFAULT NULL,
  p_confirmations integer DEFAULT 0,p_provider text DEFAULT 'internal'
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog
AS $function$
DECLARE
  v_user_id uuid;
  v_asset text;
  v_asset_id uuid;
  v_previous_balance numeric;
BEGIN
    -- ================================================================
    -- LOCK AUTHORITATIVE wallet_assets ROW
    -- ================================================================

    PERFORM pg_advisory_xact_lock(
        hashtext(
            'wallet_asset:' ||
            v_user_id::TEXT || ':' ||
            v_asset
        )
    );

    SELECT id, balance
    INTO v_asset_id, v_previous_balance
    FROM public.wallet_assets
    WHERE user_id = v_user_id
      AND asset_symbol = v_asset
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'WALLET_ASSET_NOT_PROVISIONED',
            'asset', v_asset
        );
    END IF;

    -- Never turn a corrupted/null wallet balance into a silent null credit.
    -- Require manual reconciliation before any deposit balance mutation.
    IF v_previous_balance IS NULL
       OR v_previous_balance < 0
       OR v_previous_balance::TEXT IN ('NaN', 'Infinity', '-Infinity') THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'WALLET_ASSET_BALANCE_INVALID',
        'message', 'Wallet asset balance requires reconciliation; deposit credit was not applied',
        'asset', v_asset
      );
    END IF;

    RETURN jsonb_build_object('success',true);
END;
$function$;

ALTER FUNCTION public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.process_deposit_atomic(text,text,text,numeric,text,integer,bigint,text,text,integer,text) TO postgres;
