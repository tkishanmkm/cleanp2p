-- Preserve the production AAL2 helper policy contract in the local migration source.
-- This policy uses a SECURITY DEFINER helper so PostgreSQL evaluates the factor/AAL
-- check through one stable function call. The helper itself is hardened separately
-- by the 20261219180000 and 20261219210000 search_path migrations.
BEGIN;

DO $migration$
DECLARE
  v_table text;
  v_policy_insert constant text := 'Enforce AAL2 when TOTP enrolled (insert)';
  v_policy_update constant text := 'Enforce AAL2 when TOTP enrolled (update)';
  v_policy_delete constant text := 'Enforce AAL2 when TOTP enrolled (delete)';
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'public.withdrawal_requests',
    'public.internal_transfers',
    'public.trades'
  ]
  LOOP
    IF pg_catalog.to_regclass(v_table) IS NOT NULL THEN
      EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON %s', v_policy_insert, v_table);
      EXECUTE pg_catalog.format(
        'CREATE POLICY %I ON %s AS RESTRICTIVE FOR INSERT TO authenticated WITH CHECK ((SELECT public.assert_current_session_aal2(false)))',
        v_policy_insert,
        v_table
      );

      EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON %s', v_policy_update, v_table);
      EXECUTE pg_catalog.format(
        'CREATE POLICY %I ON %s AS RESTRICTIVE FOR UPDATE TO authenticated USING ((SELECT public.assert_current_session_aal2(false))) WITH CHECK ((SELECT public.assert_current_session_aal2(false)))',
        v_policy_update,
        v_table
      );

      EXECUTE pg_catalog.format('DROP POLICY IF EXISTS %I ON %s', v_policy_delete, v_table);
      EXECUTE pg_catalog.format(
        'CREATE POLICY %I ON %s AS RESTRICTIVE FOR DELETE TO authenticated USING ((SELECT public.assert_current_session_aal2(false)))',
        v_policy_delete,
        v_table
      );
    END IF;
  END LOOP;
END;
$migration$;

COMMIT;
