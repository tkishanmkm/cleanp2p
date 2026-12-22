-- Atomically lease account-deletion media cleanup work so concurrent invocations
-- cannot process the same queue item at the same time.
BEGIN;

ALTER TABLE public.account_deletion_cleanup_queue
  ADD COLUMN IF NOT EXISTS lease_token uuid,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.account_deletion_cleanup_queue'::regclass
       AND conname = 'account_deletion_cleanup_attempt_count_nonnegative'
  ) THEN
    ALTER TABLE public.account_deletion_cleanup_queue
      ADD CONSTRAINT account_deletion_cleanup_attempt_count_nonnegative
      CHECK (attempt_count >= 0) NOT VALID;
  END IF;
END;
$constraint$;

ALTER TABLE public.account_deletion_cleanup_queue
  VALIDATE CONSTRAINT account_deletion_cleanup_attempt_count_nonnegative;

CREATE INDEX IF NOT EXISTS account_deletion_cleanup_available_idx
  ON public.account_deletion_cleanup_queue (created_at, user_id)
  WHERE completed_at IS NULL;

CREATE INDEX IF NOT EXISTS account_deletion_cleanup_retry_due_idx
  ON public.account_deletion_cleanup_queue (next_attempt_at, created_at, user_id)
  WHERE completed_at IS NULL AND next_attempt_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.claim_account_deletion_cleanup_batch(
  p_limit integer DEFAULT 50,
  p_lease_seconds integer DEFAULT 240
)
RETURNS TABLE (
  user_id uuid,
  b2_cleanup_required boolean,
  avatar_url text,
  photo_url text,
  lease_token uuid,
  attempt_count integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'service role required to claim account-deletion cleanup work'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT q.user_id
      FROM public.account_deletion_cleanup_queue AS q
     WHERE q.completed_at IS NULL
       AND (q.next_attempt_at IS NULL OR q.next_attempt_at <= pg_catalog.clock_timestamp())
       AND (q.lease_expires_at IS NULL OR q.lease_expires_at <= pg_catalog.clock_timestamp())
     ORDER BY q.created_at ASC, q.user_id ASC
     FOR UPDATE SKIP LOCKED
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
  ),
  claimed AS (
    UPDATE public.account_deletion_cleanup_queue AS q
       SET lease_token = pg_catalog.gen_random_uuid(),
           lease_expires_at = pg_catalog.clock_timestamp()
             + pg_catalog.make_interval(secs => LEAST(GREATEST(COALESCE(p_lease_seconds, 240), 30), 900)),
           attempt_count = q.attempt_count + 1
      FROM candidates AS c
     WHERE q.user_id = c.user_id
    RETURNING q.user_id, q.b2_cleanup_required, q.avatar_url, q.photo_url,
              q.lease_token, q.attempt_count, q.created_at
  )
  SELECT c.user_id, c.b2_cleanup_required, c.avatar_url, c.photo_url,
         c.lease_token, c.attempt_count
    FROM claimed AS c
   ORDER BY c.created_at ASC, c.user_id ASC;
END;
$function$;

ALTER FUNCTION public.claim_account_deletion_cleanup_batch(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.claim_account_deletion_cleanup_batch(integer, integer)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.claim_account_deletion_cleanup_batch(integer, integer)
  TO service_role;

COMMIT;
