-- Per-wallet available-balance snapshot versus signed user-ledger reconciliation.
-- Uses the live canonical wallet_assets and ledger_entries schema only.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_wallet_ledger_reconciliation(
    p_asset_symbol text DEFAULT NULL
)
RETURNS TABLE (
    user_id uuid,
    asset_symbol text,
    wallet_balance text,
    ledger_delta_sum text,
    discrepancy text,
    ledger_entry_count bigint,
    asset_alias_mismatch_count bigint,
    anomaly_code text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_asset text := nullif(pg_catalog.upper(pg_catalog.btrim(coalesce(p_asset_symbol, ''))), '');
BEGIN
    IF auth.role() IS DISTINCT FROM 'service_role'
       AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
        RAISE EXCEPTION 'Service role required for wallet ledger reconciliation'
            USING ERRCODE = '42501';
    END IF;

    IF v_asset IS NOT NULL AND v_asset !~ '^[A-Z0-9]{2,20}$' THEN
        RAISE EXCEPTION 'Invalid reconciliation asset symbol'
            USING ERRCODE = '22023';
    END IF;

    RETURN QUERY
    WITH wallet_snapshot AS (
        SELECT
            wa.user_id,
            pg_catalog.upper(pg_catalog.btrim(wa.asset_symbol)) AS asset_symbol,
            wa.balance AS wallet_balance
        FROM public.wallet_assets wa
        WHERE v_asset IS NULL
           OR pg_catalog.upper(pg_catalog.btrim(wa.asset_symbol)) = v_asset
    ),
    ledger_aggregate AS (
        SELECT
            le.user_id,
            pg_catalog.upper(
                pg_catalog.btrim(
                    coalesce(nullif(le.asset, ''), nullif(le.crypto, ''))
                )
            ) AS asset_symbol,
            pg_catalog.sum(
                CASE
                    -- Completion records confirm an already-reserved withdrawal;
                    -- they do not mutate available balance a second time.
                    WHEN pg_catalog.lower(le.type) = 'withdrawal'
                     AND le.metadata->>'event' = 'withdrawal_completed'
                    THEN 0::numeric
                    ELSE le.amount
                END
            ) AS ledger_delta_sum,
            pg_catalog.count(*)::bigint AS ledger_entry_count,
            pg_catalog.count(*) FILTER (
                WHERE nullif(le.asset, '') IS NOT NULL
                  AND nullif(le.crypto, '') IS NOT NULL
                  AND pg_catalog.upper(pg_catalog.btrim(le.asset))
                      IS DISTINCT FROM pg_catalog.upper(pg_catalog.btrim(le.crypto))
            )::bigint AS asset_alias_mismatch_count
        FROM public.ledger_entries le
        WHERE (
              v_asset IS NULL
              OR pg_catalog.upper(
                  pg_catalog.btrim(
                      coalesce(nullif(le.asset, ''), nullif(le.crypto, ''))
                  )
              ) = v_asset
          )
        GROUP BY
            le.user_id,
            pg_catalog.upper(
                pg_catalog.btrim(
                    coalesce(nullif(le.asset, ''), nullif(le.crypto, ''))
                )
            )
    ),
    combined AS (
        SELECT
            coalesce(w.user_id, l.user_id) AS user_id,
            coalesce(w.asset_symbol, l.asset_symbol) AS asset_symbol,
            w.wallet_balance,
            l.ledger_delta_sum,
            coalesce(l.ledger_entry_count, 0)::bigint AS ledger_entry_count,
            coalesce(l.asset_alias_mismatch_count, 0)::bigint AS asset_alias_mismatch_count,
            (w.user_id IS NOT NULL) AS has_wallet_snapshot,
            (l.user_id IS NOT NULL) AS has_ledger
        FROM wallet_snapshot w
        FULL OUTER JOIN ledger_aggregate l
          ON l.user_id = w.user_id
         AND l.asset_symbol = w.asset_symbol
    )
    SELECT
        c.user_id,
        c.asset_symbol,
        c.wallet_balance::text,
        coalesce(c.ledger_delta_sum, 0)::text,
        CASE
            WHEN NOT c.has_wallet_snapshot OR c.wallet_balance IS NULL THEN NULL
            ELSE (c.wallet_balance - coalesce(c.ledger_delta_sum, 0))::text
        END,
        c.ledger_entry_count,
        c.asset_alias_mismatch_count,
        CASE
            WHEN c.asset_symbol IS NULL THEN 'LEDGER_ASSET_MISSING'
            WHEN NOT c.has_wallet_snapshot THEN 'LEDGER_WITHOUT_WALLET'
            WHEN c.wallet_balance IS NULL THEN 'NULL_WALLET_BALANCE'
            WHEN c.wallet_balance < 0 THEN 'NEGATIVE_WALLET_BALANCE'
            WHEN c.asset_alias_mismatch_count > 0 THEN 'LEDGER_ASSET_ALIAS_MISMATCH'
            WHEN NOT c.has_ledger AND c.wallet_balance <> 0 THEN 'WALLET_WITHOUT_LEDGER'
            WHEN c.wallet_balance IS DISTINCT FROM coalesce(c.ledger_delta_sum, 0)
                THEN 'BALANCE_LEDGER_DRIFT'
            ELSE NULL
        END
    FROM combined c
    ORDER BY c.user_id, c.asset_symbol;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_wallet_ledger_reconciliation(text)
    FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.get_wallet_ledger_reconciliation(text)
    TO service_role, postgres;

COMMENT ON FUNCTION public.get_wallet_ledger_reconciliation(text) IS
    'Read-only service-role reconciliation of wallet_assets.balance snapshots against signed ledger_entries deltas. Informational withdrawal_completed entries are excluded because the debit was posted at request time. Returns NUMERIC values as exact decimal text and anomaly codes; does not freeze or mutate wallets.';

NOTIFY pgrst, 'reload schema';

COMMIT;
