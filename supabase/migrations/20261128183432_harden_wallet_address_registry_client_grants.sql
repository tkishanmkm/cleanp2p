-- Reduce direct client grants on custody address registries.
-- Client roles may read only their own wallet/address rows through RLS.
-- All custody writes remain server-side via service_role and restricted RPCs.
BEGIN;

DO $preflight$
DECLARE
  v_wallet_rls boolean;
  v_user_address_rls boolean;
  v_deposit_address_rls boolean;
BEGIN
  SELECT relrowsecurity INTO v_wallet_rls
    FROM pg_class WHERE oid='public.wallets'::regclass;
  SELECT relrowsecurity INTO v_user_address_rls
    FROM pg_class WHERE oid='public.user_deposit_addresses'::regclass;
  SELECT relrowsecurity INTO v_deposit_address_rls
    FROM pg_class WHERE oid='public.deposit_addresses'::regclass;

  IF v_wallet_rls IS DISTINCT FROM TRUE
     OR v_user_address_rls IS DISTINCT FROM TRUE
     OR v_deposit_address_rls IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'Custody address tables must all have RLS enabled.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='wallets'
      AND policyname='Service Role full access'
      AND roles @> ARRAY['service_role']::name[]
      AND cmd='ALL'
  ) THEN
    RAISE EXCEPTION 'Wallet service-role policy is missing; refusing to change grants.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='wallets'
      AND policyname='Users can view own wallets'
      AND cmd='SELECT'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='user_deposit_addresses'
      AND policyname='Users can view their own user deposit addresses'
      AND cmd='SELECT'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname='public' AND tablename='deposit_addresses'
      AND policyname='Users view their own deposit addresses'
      AND cmd='SELECT'
  ) THEN
    RAISE EXCEPTION 'Expected owner read policies are missing; refusing to change grants.';
  END IF;
END;
$preflight$;

-- Explicitly remove table-level and inherited PUBLIC client grants.
REVOKE ALL PRIVILEGES ON TABLE public.wallets
  FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.user_deposit_addresses
  FROM PUBLIC, anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.deposit_addresses
  FROM PUBLIC, anon, authenticated;

-- Preserve authenticated owner reads; never give browser roles direct writes.
GRANT SELECT ON TABLE public.wallets TO authenticated;
GRANT SELECT ON TABLE public.user_deposit_addresses TO authenticated;
GRANT SELECT ON TABLE public.deposit_addresses TO authenticated;

-- Service-side ingestion/provisioning keeps full table privileges.
GRANT ALL PRIVILEGES ON TABLE public.wallets TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.user_deposit_addresses TO service_role;
GRANT ALL PRIVILEGES ON TABLE public.deposit_addresses TO service_role;

-- Anonymous requests must not match an owner read policy.
DROP POLICY "Users can view own wallets" ON public.wallets;
CREATE POLICY "Users can view own wallets"
  ON public.wallets
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY "Users can view their own user deposit addresses" ON public.user_deposit_addresses;
CREATE POLICY "Users can view their own user deposit addresses"
  ON public.user_deposit_addresses
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

NOTIFY pgrst, 'reload schema';
COMMIT;
