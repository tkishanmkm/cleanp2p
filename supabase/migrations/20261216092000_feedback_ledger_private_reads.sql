-- Keep public reputation projections server-side; prevent direct enumeration
-- of reviewer/reviewee UUIDs and trade-linked feedback ledger rows.
-- LOCAL DRAFT ONLY: validate with disposable DB/RLS tests before deployment.

BEGIN;

-- Canonical review ledger: only a reviewer or reviewee may directly read their
-- own rows through an authenticated client. Service-role profile projections
-- remain available through the audited server adapters.
DROP POLICY IF EXISTS "Feedbacks are viewable by everyone" ON public.feedbacks;
DROP POLICY IF EXISTS "feedbacks_select_involved_users" ON public.feedbacks;
CREATE POLICY feedbacks_select_involved_users
ON public.feedbacks
FOR SELECT
TO authenticated
USING (
  auth.uid() IS NOT NULL
  AND (reviewer_id = auth.uid() OR reviewee_id = auth.uid())
);
REVOKE SELECT ON public.feedbacks FROM anon;

-- Legacy feedback store follows the same ownership rule for direct reads.
-- Public profile pages use the server-side public profile adapter, not anon
-- PostgREST access to this table.
DROP POLICY IF EXISTS "Public feedback is viewable by everyone" ON public.feedback;
DROP POLICY IF EXISTS "feedback_select_involved_users" ON public.feedback;
CREATE POLICY feedback_select_involved_users
ON public.feedback
FOR SELECT
TO authenticated
USING (
  auth.uid() IS NOT NULL
  AND (from_user = auth.uid() OR to_user = auth.uid())
);
REVOKE SELECT ON public.feedback FROM anon;

COMMIT;
