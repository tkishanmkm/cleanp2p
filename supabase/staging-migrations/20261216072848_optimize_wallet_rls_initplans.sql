-- Keep wallet reads owner/admin scoped while evaluating session identity once
-- per statement and constraining the policies to authenticated callers.
BEGIN;

DO $wallet_rls$
DECLARE
  v_policy record;
BEGIN
  IF to_regclass('public.wallets') IS NULL OR to_regclass('public.wallet_assets') IS NULL THEN
    RAISE EXCEPTION 'Required wallet tables are missing; refusing wallet RLS rewrite.';
  END IF;

  -- Remove legacy permissive policy variants before reinstalling a minimal,
  -- explicit owner/admin read boundary and service-role write boundary.
  FOR v_policy IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname='public' AND tablename IN ('wallets','wallet_assets')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', v_policy.policyname, v_policy.tablename);
  END LOOP;

  ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.wallet_assets ENABLE ROW LEVEL SECURITY;

  REVOKE ALL ON TABLE public.wallets, public.wallet_assets FROM PUBLIC, anon, authenticated;
  GRANT SELECT ON TABLE public.wallets, public.wallet_assets TO authenticated;
  GRANT ALL ON TABLE public.wallets, public.wallet_assets TO service_role;

  CREATE POLICY wallets_authenticated_owner_or_admin
    ON public.wallets FOR SELECT TO authenticated
    USING (((SELECT auth.uid()) = user_id) OR (SELECT public.is_admin()));
  CREATE POLICY wallets_service_role_all
    ON public.wallets FOR ALL TO service_role
    USING (true) WITH CHECK (true);

  CREATE POLICY wallet_assets_authenticated_owner_or_admin
    ON public.wallet_assets FOR SELECT TO authenticated
    USING (
      (SELECT public.is_admin())
      OR EXISTS (
        SELECT 1
        FROM public.wallets AS w
        WHERE w.id = wallet_assets.wallet_id
          AND w.user_id = (SELECT auth.uid())
      )
    );
  CREATE POLICY wallet_assets_service_role_all
    ON public.wallet_assets FOR ALL TO service_role
    USING (true) WITH CHECK (true);
END;
$wallet_rls$;

NOTIFY pgrst, 'reload schema';
COMMIT;
