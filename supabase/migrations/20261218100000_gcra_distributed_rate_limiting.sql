-- Upgrade distributed API rate limiting from fixed windows to concurrency-safe
-- PostgreSQL GCRA (Generic Cell Rate Algorithm / Continuous Leaky Token Bucket).
-- Eliminates 2x fixed-window boundary bursts, preserves the RPC contract, and
-- adds bounded non-blocking bucket cleanup + explicit maintenance purge RPC.
BEGIN;

ALTER TABLE public.api_rate_limit_buckets
    ADD COLUMN IF NOT EXISTS tat timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp();

UPDATE public.api_rate_limit_buckets
SET tat = GREATEST(expires_at, pg_catalog.clock_timestamp())
WHERE tat IS NULL;

CREATE INDEX IF NOT EXISTS idx_api_rate_limit_buckets_tat
ON public.api_rate_limit_buckets (tat);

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
    v_emission interval;
    v_emission_us numeric;
    v_window_us numeric;
    v_limit timestamptz;
    v_candidate_tat timestamptz;
    v_row public.api_rate_limit_buckets%ROWTYPE;
    v_found boolean := false;
    v_allowed boolean := false;
    v_remaining integer := 0;
    v_retry_after integer := 0;
    v_attempt integer := 0;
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

    v_window_us := (p_window_seconds::numeric * 1000000);
    v_emission_us := GREATEST(1::numeric, pg_catalog.floor(v_window_us / p_max_requests::numeric));
    v_window := (p_window_seconds::text || ' seconds')::interval;
    v_emission := v_emission_us * interval '1 microsecond';

    -- Acquire a row lock on this bucket in bounded retries in case a concurrent
    -- cleaner deleted an expired row between INSERT and SELECT FOR UPDATE.
    FOR v_attempt IN 1..2 LOOP
        v_now := pg_catalog.clock_timestamp();
        INSERT INTO public.api_rate_limit_buckets (
            bucket_key,
            window_started_at,
            request_count,
            expires_at,
            tat
        )
        VALUES (
            v_clean_key,
            v_now,
            0,
            v_now + v_window,
            v_now
        )
        ON CONFLICT (bucket_key) DO NOTHING;

        SELECT *
        INTO v_row
        FROM public.api_rate_limit_buckets
        WHERE bucket_key = v_clean_key
        FOR UPDATE;

        IF FOUND THEN
            v_found := true;
            EXIT;
        END IF;
    END LOOP;

    IF NOT v_found THEN
        RAISE EXCEPTION 'Unable to lock rate-limit bucket.'
            USING ERRCODE = '40001';
    END IF;

    v_now := pg_catalog.clock_timestamp();
    v_limit := v_now + v_window;
    v_candidate_tat := GREATEST(COALESCE(v_row.tat, v_now), v_now) + v_emission;
    v_allowed := v_candidate_tat <= v_limit;

    IF v_allowed THEN
        UPDATE public.api_rate_limit_buckets
        SET
            tat = v_candidate_tat,
            window_started_at = CASE
                WHEN COALESCE(v_row.tat, v_now) <= v_now THEN v_now
                ELSE v_row.window_started_at
            END,
            request_count = CASE
                WHEN COALESCE(v_row.tat, v_now) <= v_now THEN 1
                ELSE LEAST(v_row.request_count + 1, p_max_requests)
            END,
            expires_at = GREATEST(v_candidate_tat, v_now + v_window) + interval '5 minutes'
        WHERE bucket_key = v_clean_key;

        v_remaining := GREATEST(
            0,
            pg_catalog.floor(
                ((EXTRACT(EPOCH FROM (v_limit - v_candidate_tat))::numeric * 1000000) + 1::numeric)
                / v_emission_us
            )::integer
        );
        v_retry_after := 0;
    ELSE
        -- Denied calls do not advance tat; only extend retention slightly if needed.
        UPDATE public.api_rate_limit_buckets
        SET expires_at = GREATEST(v_row.expires_at, v_now + interval '5 minutes')
        WHERE bucket_key = v_clean_key;

        v_remaining := 0;
        v_retry_after := GREATEST(
            1,
            pg_catalog.ceil(EXTRACT(EPOCH FROM (v_candidate_tat - v_limit)))::integer
        );
    END IF;

    -- Bounded, lock-skipping opportunistic purge of stale buckets so storage remains bounded.
    DELETE FROM public.api_rate_limit_buckets
    WHERE ctid IN (
        SELECT ctid
        FROM public.api_rate_limit_buckets
        WHERE expires_at < (v_now - interval '1 hour')
        LIMIT 50
        FOR UPDATE SKIP LOCKED
    );

    RETURN pg_catalog.jsonb_build_object(
        'allowed', v_allowed,
        'remaining', v_remaining,
        'retry_after_seconds', v_retry_after
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.purge_expired_api_rate_limit_buckets(
    p_batch_size integer DEFAULT 500
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_now timestamptz := pg_catalog.clock_timestamp();
    v_limit integer := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 10000);
    v_deleted integer := 0;
BEGIN
    IF COALESCE(auth.role() = 'service_role', false) IS NOT TRUE
       AND COALESCE(current_setting('role', true) = 'service_role', false) IS NOT TRUE THEN
        RAISE EXCEPTION 'Service role is required to purge expired rate-limit buckets.'
            USING ERRCODE = '42501';
    END IF;

    DELETE FROM public.api_rate_limit_buckets
    WHERE ctid IN (
        SELECT ctid
        FROM public.api_rate_limit_buckets
        WHERE expires_at < (v_now - interval '1 hour')
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    );
    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$function$;

REVOKE ALL ON FUNCTION public.consume_distributed_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_distributed_rate_limit(text, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.purge_expired_api_rate_limit_buckets(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_api_rate_limit_buckets(integer) TO service_role;

COMMIT;
