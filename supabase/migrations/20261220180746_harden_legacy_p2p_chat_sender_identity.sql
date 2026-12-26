-- Lock down the obsolete p2p_chat_messages surface.
-- The canonical buyer/seller chat path is public.trade_messages. This legacy
-- Realtime table remains in the publication for compatibility, but browsers
-- must not be able to impersonate another participant or access it anonymously.

BEGIN;

DO $guard$
DECLARE
    v_rls_enabled boolean;
BEGIN
    IF to_regclass('public.p2p_chat_messages') IS NULL THEN
        RAISE EXCEPTION 'Required legacy chat table public.p2p_chat_messages is missing; refusing access-policy migration.';
    END IF;

    SELECT c.relrowsecurity
      INTO v_rls_enabled
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'p2p_chat_messages';

    IF v_rls_enabled IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'RLS must remain enabled on public.p2p_chat_messages; refusing unsafe access change.';
    END IF;

    IF NOT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'p2p_chat_messages'
           AND column_name = 'sender_id'
           AND data_type = 'uuid'
    ) OR NOT EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'p2p_chat_messages'
           AND column_name = 'order_id'
           AND data_type = 'uuid'
    ) THEN
        RAISE EXCEPTION 'Legacy chat sender/order identity columns do not match the expected UUID contract.';
    END IF;

    IF to_regclass('public.trades') IS NULL THEN
        RAISE EXCEPTION 'Required public.trades participant authority table is missing.';
    END IF;
END;
$guard$;

-- Remove all existing permissive policies before recreating the two narrowly
-- scoped operations. PostgreSQL ORs permissive policies, so retaining an
-- unknown INSERT/ALL policy could silently bypass the sender identity check.
DO $policies$
DECLARE
    v_policy record;
BEGIN
    FOR v_policy IN
        SELECT policyname
          FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename = 'p2p_chat_messages'
    LOOP
        EXECUTE format(
            'DROP POLICY %I ON public.p2p_chat_messages',
            v_policy.policyname
        );
    END LOOP;
END;
$policies$;

-- Remove inherited/default broad browser privileges. The table remains
-- available to authenticated users only for participant-scoped reads and
-- identity-bound message inserts. Service-role grants are intentionally
-- untouched for trusted server-side compatibility operations.
REVOKE ALL PRIVILEGES
    ON TABLE public.p2p_chat_messages
    FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT
    ON TABLE public.p2p_chat_messages
    TO authenticated;

CREATE POLICY p2p_chat_messages_select_trade_participants
    ON public.p2p_chat_messages
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1
              FROM public.trades t
             WHERE t.id = p2p_chat_messages.order_id
               AND (
                    t.buyer_id = (SELECT auth.uid())::text
                    OR t.seller_id = (SELECT auth.uid())::text
               )
        )
    );

CREATE POLICY p2p_chat_messages_insert_authenticated_sender
    ON public.p2p_chat_messages
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (SELECT auth.uid()) IS NOT NULL
        AND sender_id = (SELECT auth.uid())
        AND EXISTS (
            SELECT 1
              FROM public.trades t
             WHERE t.id = p2p_chat_messages.order_id
               AND (
                    t.buyer_id = (SELECT auth.uid())::text
                    OR t.seller_id = (SELECT auth.uid())::text
               )
        )
    );

COMMENT ON TABLE public.p2p_chat_messages IS
    'Legacy Realtime chat compatibility table. Browser access is restricted to authenticated trade participants; sender_id must equal auth.uid(). Canonical chat writes use public.trade_messages.';

DO $verify$
DECLARE
    v_rls_enabled boolean;
BEGIN
    SELECT c.relrowsecurity
      INTO v_rls_enabled
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'p2p_chat_messages';

    IF v_rls_enabled IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'RLS was unexpectedly disabled on public.p2p_chat_messages.';
    END IF;

    IF has_table_privilege('anon', 'public.p2p_chat_messages', 'SELECT')
       OR has_table_privilege('anon', 'public.p2p_chat_messages', 'INSERT')
       OR has_table_privilege('anon', 'public.p2p_chat_messages', 'UPDATE')
       OR has_table_privilege('anon', 'public.p2p_chat_messages', 'DELETE')
       OR has_table_privilege('authenticated', 'public.p2p_chat_messages', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.p2p_chat_messages', 'DELETE') THEN
        RAISE EXCEPTION 'Unexpected browser privilege remains on public.p2p_chat_messages.';
    END IF;

    IF NOT has_table_privilege('authenticated', 'public.p2p_chat_messages', 'SELECT')
       OR NOT has_table_privilege('authenticated', 'public.p2p_chat_messages', 'INSERT') THEN
        RAISE EXCEPTION 'Authenticated participant chat read/write privileges were not preserved.';
    END IF;

    IF (
        SELECT count(*)
          FROM pg_policies
         WHERE schemaname = 'public'
           AND tablename = 'p2p_chat_messages'
    ) <> 2
       OR NOT EXISTS (
            SELECT 1
              FROM pg_policies
             WHERE schemaname = 'public'
               AND tablename = 'p2p_chat_messages'
               AND policyname = 'p2p_chat_messages_insert_authenticated_sender'
               AND cmd = 'INSERT'
               AND roles = ARRAY['authenticated']::name[]
               AND position('sender_id' in with_check) > 0
       )
       OR NOT EXISTS (
            SELECT 1
              FROM pg_policies
             WHERE schemaname = 'public'
               AND tablename = 'p2p_chat_messages'
               AND policyname = 'p2p_chat_messages_select_trade_participants'
               AND cmd = 'SELECT'
               AND roles = ARRAY['authenticated']::name[]
       ) THEN
        RAISE EXCEPTION 'Legacy chat policies do not match the strict participant/sender contract.';
    END IF;
END;
$verify$;

COMMIT;
