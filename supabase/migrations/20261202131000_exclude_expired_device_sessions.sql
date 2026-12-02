-- Exclude expired Auth sessions before applying the three-device cap.
CREATE OR REPLACE FUNCTION public.enforce_and_list_device_sessions()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_current_session_id uuid;
  v_revoked_count integer := 0;
  v_sessions jsonb := '[]'::jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_current_session_id := NULLIF(auth.jwt() ->> 'session_id', '')::uuid;
  IF v_current_session_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated session identifier is unavailable' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text, 0));

  IF NOT EXISTS (
    SELECT 1 FROM auth.sessions
    WHERE id = v_current_session_id
      AND user_id = v_user_id
      AND (not_after IS NULL OR not_after > now())
  ) THEN
    RAISE EXCEPTION 'Current session is no longer active' USING ERRCODE = '42501';
  END IF;

  WITH expired AS (
    DELETE FROM auth.sessions
    WHERE user_id = v_user_id
      AND not_after IS NOT NULL
      AND not_after <= now()
    RETURNING id
  ), ranked_sessions AS (
    SELECT id,
           row_number() OVER (
             ORDER BY COALESCE(refreshed_at AT TIME ZONE 'UTC', updated_at, created_at) DESC,
                      id DESC
           ) AS session_rank
    FROM auth.sessions
    WHERE user_id = v_user_id
      AND (not_after IS NULL OR not_after > now())
  ), excess AS (
    DELETE FROM auth.sessions AS s
    USING ranked_sessions AS ranked
    WHERE s.id = ranked.id AND ranked.session_rank > 3
    RETURNING s.id
  )
  SELECT ((SELECT count(*) FROM expired) + (SELECT count(*) FROM excess))::integer
    INTO v_revoked_count;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', session.id,
        'user_agent', session.user_agent,
        'ip', session.ip::text,
        'created_at', session.created_at,
        'updated_at', session.updated_at,
        'refreshed_at', session.refreshed_at,
        'is_current', session.id = v_current_session_id
      ) ORDER BY COALESCE(session.refreshed_at AT TIME ZONE 'UTC', session.updated_at, session.created_at) DESC,
                 session.id DESC
    ),
    '[]'::jsonb
  ) INTO v_sessions
  FROM (
    SELECT id, user_agent, ip, created_at, updated_at, refreshed_at
    FROM auth.sessions
    WHERE user_id = v_user_id
      AND (not_after IS NULL OR not_after > now())
    ORDER BY COALESCE(refreshed_at AT TIME ZONE 'UTC', updated_at, created_at) DESC,
             id DESC
    LIMIT 3
  ) AS session;

  RETURN jsonb_build_object(
    'sessions', v_sessions,
    'active_count', jsonb_array_length(v_sessions),
    'revoked_count', v_revoked_count,
    'limit', 3
  );
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_and_list_device_sessions() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enforce_and_list_device_sessions() TO authenticated;
