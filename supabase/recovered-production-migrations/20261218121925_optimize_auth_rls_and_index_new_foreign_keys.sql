-- Optimise the 11 remaining auth.* RLS initialization-plan warnings and
-- index every FK introduced by the December 2026 Gate 1 object repairs.
-- Policy semantics, role scope, and service-only access remain unchanged.

BEGIN;

-- RLS predicates: turn auth calls into statement-level initplans.
ALTER POLICY feedback_select_involved_users ON public.feedback
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      from_user = (SELECT auth.uid())
      OR to_user = (SELECT auth.uid())
    )
  );

ALTER POLICY feedbacks_select_involved_users ON public.feedbacks
  USING (
    (SELECT auth.uid()) IS NOT NULL
    AND (
      reviewer_id = (SELECT auth.uid())
      OR reviewee_id = (SELECT auth.uid())
    )
  );

ALTER POLICY p2p_appeals_select_own ON public.p2p_appeals
  USING (user_id = (SELECT auth.uid()));

ALTER POLICY p2p_resp_events_select_own ON public.p2p_responsibility_events
  USING (subject_user_id = (SELECT auth.uid()));

ALTER POLICY p2p_restrictions_select_own ON public.p2p_user_restrictions
  USING (user_id = (SELECT auth.uid()));

-- The function call itself must also be wrapped; wrapping only auth.uid()
-- still makes the SECURITY DEFINER helper execute once per candidate row.
ALTER POLICY "Enforce AAL2 when TOTP enrolled (delete)" ON public.internal_transfers
  USING (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

ALTER POLICY "Enforce AAL2 when TOTP enrolled (insert)" ON public.internal_transfers
  WITH CHECK (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

ALTER POLICY "Enforce AAL2 when TOTP enrolled (update)" ON public.internal_transfers
  USING (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  )
  WITH CHECK (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

ALTER POLICY "Enforce AAL2 when TOTP enrolled (delete)" ON public.trades
  USING (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

ALTER POLICY "Enforce AAL2 when TOTP enrolled (insert)" ON public.trades
  WITH CHECK (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

ALTER POLICY "Enforce AAL2 when TOTP enrolled (update)" ON public.trades
  USING (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  )
  WITH CHECK (
    NOT (SELECT public.user_has_verified_supabase_totp((SELECT auth.uid())))
    OR (SELECT auth.jwt() ->> 'aal') = 'aal2'
  );

-- Cover every FK reported unindexed by the post-migration advisor.
CREATE INDEX IF NOT EXISTS idx_custody_signer_operations_user_id
  ON public.custody_signer_operations (user_id);

CREATE INDEX IF NOT EXISTS idx_legacy_quarantined_deposit_events_address_id
  ON public.legacy_quarantined_deposit_events (quarantined_address_id);

CREATE INDEX IF NOT EXISTS idx_onchain_kyt_screenings_user_id
  ON public.onchain_kyt_screenings (user_id);

CREATE INDEX IF NOT EXISTS idx_p2p_appeals_event_id
  ON public.p2p_appeals (event_id);

CREATE INDEX IF NOT EXISTS idx_p2p_appeals_restriction_id
  ON public.p2p_appeals (restriction_id);

CREATE INDEX IF NOT EXISTS idx_p2p_appeals_trade_id
  ON public.p2p_appeals (trade_id);

CREATE INDEX IF NOT EXISTS idx_p2p_payment_reference_claims_submitter_id
  ON public.p2p_payment_reference_claims (submitter_id);

CREATE INDEX IF NOT EXISTS idx_p2p_payment_reference_claims_trade_id
  ON public.p2p_payment_reference_claims (trade_id);

CREATE INDEX IF NOT EXISTS idx_p2p_responsibility_events_trade_id
  ON public.p2p_responsibility_events (trade_id);

CREATE INDEX IF NOT EXISTS idx_trade_chat_limit_requests_user_id
  ON public.trade_chat_limit_requests (user_id);

COMMIT;