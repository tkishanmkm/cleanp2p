-- Shared PostgreSQL-backed distributed rate limiting for horizontal app instances.
-- Avoids reliance on process-local memory while staying compatible with Supabase.
BEGIN;

CREATE TABLE IF NOT EXISTS public.api_rate_limit_buckets (
    bucket_key text PRIMARY KEY,
    window_started_at timestamptz NOT NULL DEFAULT now(),
    request_count integer NOT NULL DEFAULT 1 CHECK (request_count >= 0),
    expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limit_buckets_expires_at
ON public.api_rate_limit_buckets (expires_at);

ALTER TABLE public.api_rate_limit_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_rate_limit_buckets TO service_role;

DROP POLICY IF EXISTS "API rate limit buckets service_role only" ON public.api_rate_limit_buckets;
CREATE POLICY "API rate limit buckets service_role only"
ON public.api_rate_limit_buckets
FOR ALL
TO service_role
USING (true)
WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.consume_distributed_rate_limit(
    p_bucket_key text,
    p_max_requests integer,
    p_window_seconds integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now timestamptz := pg_catalog.clock_timestamp();
    v_clean_key text := NULLIF(pg_catalog.btrim(COALESCE(p_bucket_key, '')), '');
    v_window interval;
    v_row public.api_rate_limit_buckets%ROWTYPE;
    v_retry_after integer := 0;
BEGIN
    IF COALESCE(auth.role() = 'service_role', false) IS NOT TRUE
       AND COALESCE(current_setting('role', true) = 'service_role', false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Service role is required for distributed API rate limiting.'
            USING ERRCODE = '42501';
    END IF;

    IF v_clean_key IS NULL OR pg_catalog.char_length(v_clean_key) > 256 THEN
        RAISE EXCEPTION 'Invalid rate-limit bucket key.'
            USING ERRCODE = '22023';
    END IF;

    IF p_max_requests IS NULL OR p_max_requests < 1 OR p_max_requests > 100000 THEN
        RAISE EXCEPTION 'Invalid max_requests threshold.'
            USING ERRCODE = '22023';
    END IF;

    IF p_window_seconds IS NULL OR p_window_seconds < 1 OR p_window_seconds > 86400 THEN
        RAISE EXCEPTION 'Invalid window_seconds threshold.'
            USING ERRCODE = '22023';
    END IF;

    v_window := (p_window_seconds::text || ' seconds')::interval;

    INSERT INTO public.api_rate_limit_buckets (
        bucket_key,
        window_started_at,
        request_count,
        expires_at
    )
    VALUES (
        v_clean_key,
        v_now,
        1,
        v_now + v_window
    )
    ON CONFLICT (bucket_key) DO UPDATE
    SET
        window_started_at = CASE
            WHEN public.api_rate_limit_buckets.expires_at <= v_now THEN v_now
            ELSE public.api_rate_limit_buckets.window_started_at
        END,
        request_count = CASE
            WHEN public.api_rate_limit_buckets.expires_at <= v_now THEN 1
            ELSE LEAST(public.api_rate_limit_buckets.request_count + 1, p_max_requests + 1)
        END,
        expires_at = CASE
            WHEN public.api_rate_limit_buckets.expires_at <= v_now THEN v_now + v_window
            ELSE public.api_rate_limit_buckets.expires_at
        END
    RETURNING * INTO v_row;

    -- Opportunistic bounded cleanup so expired buckets never grow unboundedly.
    DELETE FROM public.api_rate_limit_buckets
    WHERE expires_at < (v_now - interval '1 day')
      AND ctid IN (
          SELECT ctid FROM public.api_rate_limit_buckets
          WHERE expires_at < (v_now - interval '1 day')
          LIMIT 25
      );

    IF v_row.expires_at > v_now THEN
        v_retry_after := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.expires_at - v_now)))::integer);
    END IF;

    RETURN pg_catalog.jsonb_build_object(
        'allowed', v_row.request_count <= p_max_requests,
        'remaining', GREATEST(0, p_max_requests - v_row.request_count),
        'retry_after_seconds', CASE WHEN v_row.request_count > p_max_requests THEN v_retry_after ELSE 0 END
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_distributed_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_distributed_rate_limit(text, integer, integer) TO service_role;

COMMIT;
