-- Recheck a Support Admin's emergency session at the trade-chat mutation boundary.
-- Chat message + moderator participation + internal audit records commit or roll back together.
CREATE OR REPLACE FUNCTION public.support_admin_trade_chat_write(
  p_support_admin_id uuid,
  p_emergency_session_id uuid,
  p_trade_id uuid,
  p_action text,
  p_message text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_grant public.support_admin_grants%ROWTYPE;
  v_session public.support_admin_emergency_sessions%ROWTYPE;
  v_trade public.trades%ROWTYPE;
  v_message_id uuid;
  v_email text;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_message text := pg_catalog.btrim(COALESCE(p_message, ''));
  v_already_joined boolean := false;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Trusted backend required.' USING ERRCODE = '42501';
  END IF;

  IF p_support_admin_id IS NULL OR p_emergency_session_id IS NULL OR p_trade_id IS NULL
     OR p_action NOT IN ('join', 'message') THEN
    RAISE EXCEPTION 'A valid Support Admin, emergency session, trade, and chat action are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_action = 'message'
     AND (pg_catalog.length(v_message) < 1 OR pg_catalog.length(v_message) > 1000) THEN
    RAISE EXCEPTION 'Trade-chat guidance must contain between 1 and 1000 characters.'
      USING ERRCODE = '22023';
  END IF;

  PERFORM public.acquire_support_admin_actor_lock(p_support_admin_id);

  SELECT * INTO v_actor
    FROM public.profiles
   WHERE id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND
     OR pg_catalog.lower(COALESCE(v_actor.status::text, '')) <> 'active'
     OR pg_catalog.lower(COALESCE(v_actor.account_status, 'active')) NOT IN ('active', 'verified')
     OR COALESCE(v_actor.is_banned, false)
     OR COALESCE(v_actor.is_suspended, false)
     OR COALESCE(v_actor.is_restricted, false)
     OR COALESCE(v_actor.is_on_hold, false)
     OR COALESCE(v_actor.is_emergency_frozen, false)
     OR COALESCE(v_actor.is_minor_restricted, false)
     OR NOT (
       COALESCE(v_actor.admin_2fa_enabled, false)
       OR COALESCE(v_actor.is_2fa_enabled, false)
       OR COALESCE(v_actor.is_mfa_enabled, false)
       OR COALESCE(v_actor.two_factor_enabled, false)
     )
     OR public.is_active_full_admin_actor(p_support_admin_id) THEN
    RAISE EXCEPTION 'An active, 2FA-enrolled Support Admin identity is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_grant
    FROM public.support_admin_grants
   WHERE user_id = p_support_admin_id
   FOR UPDATE;
  IF NOT FOUND OR v_grant.is_enabled IS NOT TRUE THEN
    RAISE EXCEPTION 'Support Admin access is disabled.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session
    FROM public.support_admin_emergency_sessions
   WHERE id = p_emergency_session_id
     AND support_admin_id = p_support_admin_id
     AND revoked_at IS NULL
     AND expires_at > v_now
     AND two_factor_verified_at IS NOT NULL
     AND two_factor_verified_at >= activated_at - interval '90 seconds'
     AND two_factor_verified_at <= activated_at + interval '10 seconds'
   FOR UPDATE;
  IF NOT FOUND OR v_session.expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'An active, unrevoked, 2FA-verified emergency session belonging to this Support Admin is required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_trade
    FROM public.trades
   WHERE id = p_trade_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_trade.buyer_id::text = v_trade.seller_id::text THEN
    RAISE EXCEPTION 'Trade participant identity is inconsistent.' USING ERRCODE = '23514';
  END IF;

  SELECT u.email
    INTO v_email
    FROM auth.users u
   WHERE u.id = p_support_admin_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Support Admin Auth identity was not found.' USING ERRCODE = '42501';
  END IF;

  IF p_action = 'join' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('support-trade-join:' || p_trade_id::text, 20261201)
    );

    SELECT EXISTS (
      SELECT 1
        FROM public.trade_moderator_participations mp
       WHERE mp.trade_id = p_trade_id
    ) INTO v_already_joined;

    IF v_already_joined THEN
      RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'alreadyJoined', true,
        'message', 'Wayones Moderator has already joined this trade chat.'
      );
    END IF;

    INSERT INTO public.trade_moderator_participations (
      trade_id, moderator_id, joined_at
    ) VALUES (
      p_trade_id, p_support_admin_id, v_now
    );

    INSERT INTO public.trade_messages (
      trade_id, sender_id, sender_username, message,
      is_moderator, visibility, created_at
    ) VALUES (
      p_trade_id::text,
      '00000000-0000-0000-0000-000000000000',
      'Wayones Moderator',
      'Wayones Moderator joined the trade chat.',
      true,
      'all',
      v_now
    ) RETURNING id INTO v_message_id;

    INSERT INTO public.admin_audit_logs (
      admin_id, admin_email, action, target_user_id, target_id, details, created_at
    ) VALUES (
      p_support_admin_id, v_email, 'TRADE_MODERATOR_JOINED',
      v_trade.buyer_id::uuid, p_trade_id::text,
      pg_catalog.jsonb_build_object(
        'trade_id', p_trade_id,
        'admin_id', p_support_admin_id,
        'emergency_session_id', p_emergency_session_id,
        'visibility', 'all',
        'timestamp', v_now
      ),
      v_now
    );

    INSERT INTO public.support_admin_activity (
      support_admin_id, emergency_session_id, action,
      target_type, target_id, outcome, details, created_at
    ) VALUES (
      p_support_admin_id, p_emergency_session_id, 'TRADE_MODERATOR_JOINED',
      'trade', p_trade_id::text, 'succeeded',
      pg_catalog.jsonb_build_object('message_id', v_message_id, 'visibility', 'all'),
      v_now
    );

    RETURN pg_catalog.jsonb_build_object(
      'success', true,
      'alreadyJoined', false,
      'message_id', v_message_id,
      'message', 'Wayones Moderator joined the trade chat.'
    );
  END IF;

  INSERT INTO public.trade_messages (
    trade_id, sender_id, sender_username, message,
    is_moderator, visibility, created_at
  ) VALUES (
    p_trade_id::text,
    p_support_admin_id::text,
    'Wayones Moderator',
    v_message,
    true,
    'all',
    v_now
  ) RETURNING id INTO v_message_id;

  INSERT INTO public.trade_chat_messages (
    trade_id, sender_id, message, created_at
  ) VALUES (
    p_trade_id, p_support_admin_id, v_message, v_now
  );

  INSERT INTO public.admin_audit_logs (
    admin_id, admin_email, action, target_user_id, target_id, details, created_at
  ) VALUES (
    p_support_admin_id, v_email, 'TRADE_MODERATOR_MESSAGE_SENT',
    v_trade.buyer_id::uuid, p_trade_id::text,
    pg_catalog.jsonb_build_object(
      'trade_id', p_trade_id,
      'message_length', pg_catalog.length(v_message),
      'emergency_session_id', p_emergency_session_id,
      'visibility', 'all'
    ),
    v_now
  );

  INSERT INTO public.support_admin_activity (
    support_admin_id, emergency_session_id, action,
    target_type, target_id, outcome, details, created_at
  ) VALUES (
    p_support_admin_id, p_emergency_session_id, 'TRADE_MODERATOR_MESSAGE_SENT',
    'trade', p_trade_id::text, 'succeeded',
    pg_catalog.jsonb_build_object(
      'message_id', v_message_id,
      'message_length', pg_catalog.length(v_message),
      'visibility', 'all'
    ),
    v_now
  );

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'alreadyJoined', false,
    'message_id', v_message_id,
    'message', 'Moderator message sent'
  );
END;
$function$;

ALTER FUNCTION public.support_admin_trade_chat_write(uuid, uuid, uuid, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.support_admin_trade_chat_write(uuid, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_admin_trade_chat_write(uuid, uuid, uuid, text, text)
  TO service_role, postgres;
