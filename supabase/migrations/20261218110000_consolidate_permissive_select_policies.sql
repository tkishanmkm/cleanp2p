-- Consolidate redundant permissive RLS policies and narrow service_role/anon
-- roles across the 14 Supabase Performance Advisor tables without changing
-- authorized data access or weakening row-level isolation.
BEGIN;

-- 1 & 4. Move service_role policies off PUBLIC onto TO service_role directly.
DROP POLICY IF EXISTS "Enable all access for service role on admin_main_wallets" ON public.admin_main_wallets;
DROP POLICY IF EXISTS "Service role full access admin_main_wallets" ON public.admin_main_wallets;
CREATE POLICY "Service role full access admin_main_wallets"
ON public.admin_main_wallets
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

DROP POLICY IF EXISTS "Enable all access for service role on escrow_ledger" ON public.escrow_ledger;
DROP POLICY IF EXISTS "Service role full access escrow_ledger" ON public.escrow_ledger;
CREATE POLICY "Service role full access escrow_ledger"
ON public.escrow_ledger
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

-- 2. public.ads: anon sees active-only; authenticated sees own OR active.
DROP POLICY IF EXISTS ads_owner_read ON public.ads;
DROP POLICY IF EXISTS ads_public_active_read ON public.ads;
DROP POLICY IF EXISTS ads_authenticated_read ON public.ads;
CREATE POLICY ads_public_active_read
ON public.ads
FOR SELECT
TO anon
USING (
    COALESCE(active, false) IS TRUE
    AND COALESCE(is_active, false) IS TRUE
    AND COALESCE(is_deleted, false) IS FALSE
    AND lower(btrim(COALESCE(status, ''::character varying)::text)) = 'active'::text
);
CREATE POLICY ads_authenticated_read
ON public.ads
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (
        COALESCE(active, false) IS TRUE
        AND COALESCE(is_active, false) IS TRUE
        AND COALESCE(is_deleted, false) IS FALSE
        AND lower(btrim(COALESCE(status, ''::character varying)::text)) = 'active'::text
    )
);

-- 7. public.p2p_ads: anon sees active-only; authenticated sees own OR active.
DROP POLICY IF EXISTS p2p_ads_owner_read ON public.p2p_ads;
DROP POLICY IF EXISTS p2p_ads_public_active_read ON public.p2p_ads;
DROP POLICY IF EXISTS p2p_ads_authenticated_read ON public.p2p_ads;
CREATE POLICY p2p_ads_public_active_read
ON public.p2p_ads
FOR SELECT
TO anon
USING (
    COALESCE(active, false) IS TRUE
    AND COALESCE(is_active, false) IS TRUE
    AND COALESCE(is_deleted, false) IS FALSE
    AND upper(btrim(COALESCE(status, ''::text))) = 'ACTIVE'::text
);
CREATE POLICY p2p_ads_authenticated_read
ON public.p2p_ads
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (
        COALESCE(active, false) IS TRUE
        AND COALESCE(is_active, false) IS TRUE
        AND COALESCE(is_deleted, false) IS FALSE
        AND upper(btrim(COALESCE(status, ''::text))) = 'ACTIVE'::text
    )
);

-- 3. public.deposits
DROP POLICY IF EXISTS deposits_admin_select ON public.deposits;
DROP POLICY IF EXISTS deposits_owner_select ON public.deposits;
DROP POLICY IF EXISTS deposits_authenticated_select ON public.deposits;
CREATE POLICY deposits_authenticated_select
ON public.deposits
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 5. public.ledger_entries
DROP POLICY IF EXISTS "Users can view their own ledger history" ON public.ledger_entries;
DROP POLICY IF EXISTS ledger_entries_admin_select ON public.ledger_entries;
DROP POLICY IF EXISTS ledger_entries_authenticated_select ON public.ledger_entries;
CREATE POLICY ledger_entries_authenticated_select
ON public.ledger_entries
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 6. public.onchain_deposits
DROP POLICY IF EXISTS "Users can view their own onchain deposits" ON public.onchain_deposits;
DROP POLICY IF EXISTS onchain_deposits_admin_select ON public.onchain_deposits;
DROP POLICY IF EXISTS onchain_deposits_authenticated_select ON public.onchain_deposits;
CREATE POLICY onchain_deposits_authenticated_select
ON public.onchain_deposits
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 8. public.profiles
DROP POLICY IF EXISTS profiles_select_admin ON public.profiles;
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
DROP POLICY IF EXISTS profiles_authenticated_select ON public.profiles;
CREATE POLICY profiles_authenticated_select
ON public.profiles
FOR SELECT
TO authenticated
USING (
    (SELECT auth.uid()) = id
    OR (SELECT public.is_admin())
);

-- 9. public.user_wallets
DROP POLICY IF EXISTS "Users can view own wallets" ON public.user_wallets;
DROP POLICY IF EXISTS user_wallets_admin_select ON public.user_wallets;
DROP POLICY IF EXISTS user_wallets_authenticated_select ON public.user_wallets;
CREATE POLICY user_wallets_authenticated_select
ON public.user_wallets
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 10. public.wallet_assets
DROP POLICY IF EXISTS "Users can read own assets" ON public.wallet_assets;
DROP POLICY IF EXISTS wallet_assets_admin_select ON public.wallet_assets;
DROP POLICY IF EXISTS wallet_assets_authenticated_select ON public.wallet_assets;
CREATE POLICY wallet_assets_authenticated_select
ON public.wallet_assets
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 11. public.wallet_balances
DROP POLICY IF EXISTS "Users can view their own wallet balances" ON public.wallet_balances;
DROP POLICY IF EXISTS wallet_balances_admin_select ON public.wallet_balances;
DROP POLICY IF EXISTS wallet_balances_authenticated_select ON public.wallet_balances;
CREATE POLICY wallet_balances_authenticated_select
ON public.wallet_balances
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 12. public.wallet_transactions
DROP POLICY IF EXISTS "Users can view their wallet transactions" ON public.wallet_transactions;
DROP POLICY IF EXISTS wallet_transactions_admin_select ON public.wallet_transactions;
DROP POLICY IF EXISTS wallet_transactions_authenticated_select ON public.wallet_transactions;
CREATE POLICY wallet_transactions_authenticated_select
ON public.wallet_transactions
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 13. public.wallets
DROP POLICY IF EXISTS "Users can view own wallets" ON public.wallets;
DROP POLICY IF EXISTS wallets_admin_select ON public.wallets;
DROP POLICY IF EXISTS wallets_authenticated_select ON public.wallets;
CREATE POLICY wallets_authenticated_select
ON public.wallets
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

-- 14. public.withdrawals
DROP POLICY IF EXISTS "Users view their own withdrawals" ON public.withdrawals;
DROP POLICY IF EXISTS withdrawals_admin_select ON public.withdrawals;
DROP POLICY IF EXISTS withdrawals_authenticated_select ON public.withdrawals;
CREATE POLICY withdrawals_authenticated_select
ON public.withdrawals
FOR SELECT
TO authenticated
USING (
    user_id = (SELECT auth.uid())
    OR (SELECT public.is_admin())
);

COMMIT;
