-- Prevent authenticated moderators from spoofing another participant in canonical trade chat.
BEGIN;
DROP POLICY IF EXISTS trade_messages_insert_policy ON public.trade_messages;
CREATE POLICY trade_messages_insert_policy ON public.trade_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = ((SELECT auth.uid()))::text
    AND (
      public.is_admin()
      OR (
        COALESCE(is_moderator, false) = false
        AND EXISTS (
          SELECT 1 FROM public.trades t
          WHERE t.id::text = trade_messages.trade_id
            AND (
              t.buyer_id = ((SELECT auth.uid()))::text
              OR t.seller_id = ((SELECT auth.uid()))::text
            )
        )
      )
    )
  );
COMMIT;
