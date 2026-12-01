BEGIN;
DROP INDEX IF EXISTS public.support_admin_one_pending_dispute_recommendation;
CREATE UNIQUE INDEX support_admin_one_active_dispute_recommendation
  ON public.support_admin_dispute_recommendations(dispute_id)
  WHERE status IN ('pending','approved_pending_settlement','settled');
COMMIT;