-- Publish user-owned deposit history rows to Supabase Realtime.
-- The existing owner RLS policies remain the authorization boundary.
BEGIN;

DO $deposit_realtime_preflight$
DECLARE
  v_table text;
  v_oid oid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE EXCEPTION 'supabase_realtime publication is required before publishing deposit history';
  END IF;

  FOREACH v_table IN ARRAY ARRAY['onchain_deposits', 'deposits'] LOOP
    v_oid := pg_catalog.to_regclass('public.' || v_table);
    IF v_oid IS NULL THEN
      RAISE EXCEPTION 'Required public.% table is missing', v_table;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE oid = v_oid AND relrowsecurity IS TRUE) THEN
      RAISE EXCEPTION 'RLS must remain enabled on public.%', v_table;
    END IF;

    IF NOT pg_catalog.has_table_privilege('authenticated', v_oid, 'SELECT')
       OR pg_catalog.has_table_privilege('anon', v_oid, 'SELECT') THEN
      RAISE EXCEPTION 'public.% must be readable by authenticated users and not anon', v_table;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_policy p
      WHERE p.polrelid = v_oid
        AND p.polcmd IN ('r', '*')
        -- PUBLIC (OID 0) policies also apply to authenticated users; the
        -- expression must still bind each visible row to the caller's auth.uid().
        AND (
          p.polroles @> ARRAY[0::oid]
          OR p.polroles @> ARRAY[(SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'authenticated')]::oid[]
        )
        AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) ILIKE '%user_id%'
        AND pg_catalog.pg_get_expr(p.polqual, p.polrelid) ILIKE '%auth.uid%'
    ) THEN
      RAISE EXCEPTION 'public.% requires an authenticated owner-scoped SELECT RLS policy before Realtime publication', v_table;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'onchain_deposits'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.onchain_deposits';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'deposits'
  ) THEN
    EXECUTE 'ALTER PUBLICATION supabase_realtime ADD TABLE public.deposits';
  END IF;
END;
$deposit_realtime_preflight$;

COMMIT;
