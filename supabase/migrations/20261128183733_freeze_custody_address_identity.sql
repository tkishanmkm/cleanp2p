-- Freeze wallet and deposit-address ownership/derivation identity after
-- provisioning. Balance, funding status, activity and timestamps remain mutable.
BEGIN;

DO $preflight$
DECLARE
  v_required text[];
  v_table text;
  v_column text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['wallets','deposit_addresses','user_deposit_addresses'] LOOP
    IF to_regclass(format('public.%I',v_table)) IS NULL THEN
      RAISE EXCEPTION 'Required custody address table public.% is missing.',v_table;
    END IF;
  END LOOP;

  v_required := ARRAY[
    'wallets.id','wallets.user_id','wallets.chain','wallets.address','wallets.derivation_index',
    'deposit_addresses.id','deposit_addresses.user_id','deposit_addresses.crypto',
    'deposit_addresses.network','deposit_addresses.address','deposit_addresses.derivation_index',
    'deposit_addresses.derivation_path','deposit_addresses.xpub_fingerprint',
    'deposit_addresses.asset','deposit_addresses.chain','deposit_addresses.asset_symbol',
    'deposit_addresses.network_code','deposit_addresses.asset_code','deposit_addresses.custody_provider',
    'user_deposit_addresses.id','user_deposit_addresses.user_id','user_deposit_addresses.network',
    'user_deposit_addresses.address','user_deposit_addresses.asset_symbol',
    'user_deposit_addresses.chain','user_deposit_addresses.asset_code',
    'user_deposit_addresses.network_code','user_deposit_addresses.derivation_path'
  ];

  FOREACH v_column IN ARRAY v_required LOOP
    v_table := split_part(v_column,'.',1);
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema='public'
        AND c.table_name=v_table
        AND c.column_name=split_part(v_column,'.',2)
    ) THEN
      RAISE EXCEPTION 'Expected custody identity column % is missing.',v_column;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname IN (
      'trg_wallets_identity_immutable',
      'trg_deposit_addresses_identity_immutable',
      'trg_user_deposit_addresses_identity_immutable'
    ) AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'A wallet identity immutability trigger name is already in use.';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.prevent_custody_address_identity_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_identity_columns text[];
  v_column text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'wallets' THEN
      v_identity_columns := ARRAY['id','user_id','chain','address','derivation_index'];
    WHEN 'deposit_addresses' THEN
      v_identity_columns := ARRAY[
        'id','user_id','crypto','network','address','derivation_index',
        'derivation_path','xpub_fingerprint','asset','chain','asset_symbol',
        'network_code','asset_code','custody_provider'
      ];
    WHEN 'user_deposit_addresses' THEN
      v_identity_columns := ARRAY[
        'id','user_id','network','address','asset_symbol','chain',
        'asset_code','network_code','derivation_path'
      ];
    ELSE
      RAISE EXCEPTION 'Unsupported custody address table: %',TG_TABLE_NAME
        USING ERRCODE='22023';
  END CASE;

  FOREACH v_column IN ARRAY v_identity_columns LOOP
    IF (pg_catalog.to_jsonb(OLD)->v_column)
       IS DISTINCT FROM (pg_catalog.to_jsonb(NEW)->v_column) THEN
      RAISE EXCEPTION 'Custody address identity is immutable: %.%',TG_TABLE_NAME,v_column
        USING ERRCODE='23514';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

ALTER FUNCTION public.prevent_custody_address_identity_mutation() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.prevent_custody_address_identity_mutation()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER trg_wallets_identity_immutable
BEFORE UPDATE OF id,user_id,chain,address,derivation_index
ON public.wallets
FOR EACH ROW
EXECUTE FUNCTION public.prevent_custody_address_identity_mutation();

CREATE TRIGGER trg_deposit_addresses_identity_immutable
BEFORE UPDATE OF id,user_id,crypto,network,address,derivation_index,
  derivation_path,xpub_fingerprint,asset,chain,asset_symbol,network_code,
  asset_code,custody_provider
ON public.deposit_addresses
FOR EACH ROW
EXECUTE FUNCTION public.prevent_custody_address_identity_mutation();

CREATE TRIGGER trg_user_deposit_addresses_identity_immutable
BEFORE UPDATE OF id,user_id,network,address,asset_symbol,chain,asset_code,
  network_code,derivation_path
ON public.user_deposit_addresses
FOR EACH ROW
EXECUTE FUNCTION public.prevent_custody_address_identity_mutation();

COMMENT ON FUNCTION public.prevent_custody_address_identity_mutation() IS
  'Rejects changes to wallet/address ownership and derivation identity; leaves balances and status fields mutable.';

COMMIT;
