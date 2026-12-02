-- Keep no more than three active Supabase Auth sessions per user.
-- The current session is identified from the verified JWT; callers cannot choose another user.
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
    WHERE id = v_current_session_id AND user_id = v_user_id
  ) THEN
    RAISE EXCEPTION 'Current session is no longer active' USING ERRCODE = '42501';
  END IF;

  WITH ranked_sessions AS (
    SELECT id,
           row_number() OVER (
             ORDER BY refreshed_at DESC NULLS LAST,
                      updated_at DESC NULLS LAST,
                      created_at DESC,
                      id DESC
           ) AS session_rank
    FROM auth.sessions
    WHERE user_id = v_user_id
  ), revoked AS (
    DELETE FROM auth.sessions AS s
    USING ranked_sessions AS ranked
    WHERE s.id = ranked.id AND ranked.session_rank > 3
    RETURNING s.id
  )
  SELECT count(*)::integer INTO v_revoked_count FROM revoked;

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
      ) ORDER BY session.refreshed_at DESC NULLS LAST,
                 session.updated_at DESC NULLS LAST,
                 session.created_at DESC,
                 session.id DESC
    ),
    '[]'::jsonb
  ) INTO v_sessions
  FROM (
    SELECT id, user_agent, ip, created_at, updated_at, refreshed_at
    FROM auth.sessions
    WHERE user_id = v_user_id
    ORDER BY refreshed_at DESC NULLS LAST,
             updated_at DESC NULLS LAST,
             created_at DESC,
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

CREATE OR REPLACE FUNCTION public.revoke_device_session(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_current_session_id uuid;
  v_deleted integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Session identifier is required' USING ERRCODE = '22023';
  END IF;

  v_current_session_id := NULLIF(auth.jwt() ->> 'session_id', '')::uuid;
  IF v_current_session_id IS NULL OR p_session_id = v_current_session_id THEN
    RAISE EXCEPTION 'The current session cannot be revoked from this action' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text, 0));

  DELETE FROM auth.sessions
  WHERE id = p_session_id
    AND user_id = v_user_id
    AND id <> v_current_session_id;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  RETURN jsonb_build_object('success', v_deleted = 1, 'revoked', v_deleted = 1);
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_and_list_device_sessions() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.revoke_device_session(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enforce_and_list_device_sessions() TO authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_device_session(uuid) TO authenticated;
