-- WAYONES P2P Phase: Enforce the 3-active-trade limit at the canonical
-- public.trades transaction boundary, track distinct ad pause reasons, and
-- automatically hide/restore public ads when user active-trade capacity
-- reaches or drops below 3. Replaces the earlier local 20-trade threshold
-- cleanly via forward-only migration without mutating historical migrations.

BEGIN;

-- Internal counters are stored outside PostgREST's exposed API schema. The
-- trade-insert trigger must count both participants while the JWT actor is
-- only allowed to inspect their own public capacity RPC.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.ads
  ADD COLUMN IF NOT EXISTS pause_reason text,
  ADD COLUMN IF NOT EXISTS paused_by_system boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS auto_restore_eligible boolean NOT NULL DEFAULT false;

ALTER TABLE public.p2p_ads
  ADD COLUMN IF NOT EXISTS pause_reason text,
  ADD COLUMN IF NOT EXISTS paused_by_system boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS paused_at timestamptz,
  ADD COLUMN IF NOT EXISTS auto_restore_eligible boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ads_pause_reason_check' AND conrelid = 'public.ads'::regclass
  ) THEN
    ALTER TABLE public.ads
      ADD CONSTRAINT ads_pause_reason_check CHECK (
        pause_reason IS NULL OR pause_reason IN (
          'manual_owner',
          'active_trade_cap',
          'offline_attempts',
          'non_response_cooldown',
          'admin_paused',
          'risk_restricted',
          'completion_rate_floor',
          'deleted'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'p2p_ads_pause_reason_check' AND conrelid = 'public.p2p_ads'::regclass
  ) THEN
    ALTER TABLE public.p2p_ads
      ADD CONSTRAINT p2p_ads_pause_reason_check CHECK (
        pause_reason IS NULL OR pause_reason IN (
          'manual_owner',
          'active_trade_cap',
          'offline_attempts',
          'non_response_cooldown',
          'admin_paused',
          'risk_restricted',
          'completion_rate_floor',
          'deleted'
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_trades_active_buyer_seller
  ON public.trades (buyer_id, seller_id, status, escrow_status);

CREATE INDEX IF NOT EXISTS idx_ads_user_pause_reason
  ON public.ads (user_id, pause_reason)
  WHERE COALESCE(is_deleted, false) = false;

CREATE INDEX IF NOT EXISTS idx_p2p_ads_user_pause_reason
  ON public.p2p_ads (user_id, pause_reason)
  WHERE COALESCE(is_deleted, false) = false;

CREATE OR REPLACE FUNCTION public.p2p_is_trade_consistently_terminal(
  p_status text,
  p_escrow_status text,
  p_is_disputed boolean DEFAULT false,
  p_trade_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_status text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_status, '')));
  v_escrow text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_escrow_status, '')));
  v_settled_set constant text[] := ARRAY['completed', 'released', 'resolved'];
  v_unsettled_terminal_set constant text[] := ARRAY['cancelled', 'canceled', 'expired', 'refunded'];
  v_has_open_dispute boolean := false;
BEGIN
  IF COALESCE(p_is_disputed, false) THEN
    RETURN false;
  END IF;

  IF p_trade_id IS NOT NULL AND to_regclass('public.disputes') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.disputes d
      WHERE d.trade_id = p_trade_id
        AND pg_catalog.lower(COALESCE(d.status::text, '')) = 'open'
    ) INTO v_has_open_dispute;

    IF v_has_open_dispute THEN
      RETURN false;
    END IF;
  END IF;

  -- Status and escrow_status must agree on the same terminal settlement family.
  IF (v_status = ANY(v_settled_set) AND v_escrow = ANY(v_settled_set)) THEN
    RETURN true;
  END IF;

  IF (v_status = ANY(v_unsettled_terminal_set) AND v_escrow = ANY(v_unsettled_terminal_set)) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION public.p2p_is_trade_consistently_terminal(text, text, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.p2p_is_trade_consistently_terminal(text, text, boolean, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.count_user_active_trades(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_role text := COALESCE(auth.role(), pg_catalog.current_setting('role', true), '');
  v_count integer := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'User identifier is required.'
      USING ERRCODE = '22023';
  END IF;

  IF v_caller IS NOT NULL AND v_role = 'authenticated' AND v_caller <> p_user_id THEN
    RAISE EXCEPTION 'Cannot query another user active trade count.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_count
  FROM public.trades AS t
  WHERE (t.buyer_id::text = p_user_id::text OR t.seller_id::text = p_user_id::text)
    AND NOT public.p2p_is_trade_consistently_terminal(
      t.status::text,
      t.escrow_status::text,
      COALESCE(t.is_disputed, false),
      t.id
    );

  RETURN COALESCE(v_count, 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.count_user_active_trades(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_user_active_trades(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_user_p2p_trade_capacity(p_user_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_uid uuid := auth.uid();
  v_role text := COALESCE(auth.role(), pg_catalog.current_setting('role', true), '');
  v_target uuid := COALESCE(p_user_id, v_auth_uid);
  v_max integer := 3;
  v_active_ids text[] := '{}'::text[];
  v_count integer := 0;
BEGIN
  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Authentication or target user identifier required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_auth_uid IS NOT NULL AND v_role = 'authenticated' AND v_target <> v_auth_uid THEN
    RAISE EXCEPTION 'Unauthorized: cannot inspect another user trade capacity.'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(array_agg(COALESCE(NULLIF(t.public_id, ''), t.id::text) ORDER BY t.created_at DESC), '{}'::text[])
    INTO v_active_ids
  FROM public.trades AS t
  WHERE (t.buyer_id::text = v_target::text OR t.seller_id::text = v_target::text)
    AND NOT public.p2p_is_trade_consistently_terminal(
      t.status::text,
      t.escrow_status::text,
      COALESCE(t.is_disputed, false),
      t.id
    );

  v_count := COALESCE(pg_catalog.cardinality(v_active_ids), 0);

  RETURN pg_catalog.jsonb_build_object(
    'user_id', v_target,
    'active_count', v_count,
    'max_active_trades', v_max,
    'remaining_slots', GREATEST(0, v_max - v_count),
    'capacity_reached', v_count >= v_max,
    'active_trade_ids', pg_catalog.to_jsonb(v_active_ids)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_p2p_trade_capacity(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_p2p_trade_capacity(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.enforce_user_active_trade_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user_id uuid;
  v_active_count integer;
  v_max_active integer := 3;
  v_role text;
  v_blocked boolean := false;
BEGIN
  IF NEW.buyer_id IS NULL OR NEW.seller_id IS NULL
     OR NEW.buyer_id::text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
     OR NEW.seller_id::text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Trade participants must be valid account UUIDs.'
      USING ERRCODE = 'P0001', DETAIL = 'INVALID_TRADE_PARTICIPANT';
  END IF;

  IF NEW.buyer_id::text = NEW.seller_id::text THEN
    RAISE EXCEPTION 'A user cannot be both participants in the same trade.'
      USING ERRCODE = 'P0001', DETAIL = 'SELF_TRADE_PROHIBITED';
  END IF;

  IF to_regclass('public.p2p_policy_config') IS NOT NULL THEN
    SELECT COALESCE(max_active_trades, 3)
      INTO v_max_active
    FROM public.p2p_policy_config
    WHERE id = 1;
    v_max_active := LEAST(3, GREATEST(1, COALESCE(v_max_active, 3)));
  END IF;

  -- Deterministic sorted UUID lock order across both participants eliminates deadlocks.
  FOR v_user_id IN
    SELECT DISTINCT participant_id
    FROM pg_catalog.unnest(ARRAY[NEW.buyer_id::uuid, NEW.seller_id::uuid]) AS p(participant_id)
    ORDER BY participant_id
  LOOP
    PERFORM 1
    FROM public.profiles
    WHERE id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Trade participant profile is unavailable.'
        USING ERRCODE = 'P0001', DETAIL = 'ACCOUNT_PROFILE_UNAVAILABLE';
    END IF;

    -- Enforce active P2P cooldown/restriction if installed.
    IF to_regclass('public.p2p_user_restrictions') IS NOT NULL THEN
      v_role := CASE WHEN v_user_id = NEW.buyer_id::uuid THEN 'buy_only' ELSE 'sell_only' END;
      SELECT EXISTS (
        SELECT 1
        FROM public.p2p_user_restrictions r
        WHERE r.user_id = v_user_id
          AND r.status = 'active'
          AND (r.expires_at IS NULL OR r.expires_at > pg_catalog.clock_timestamp())
          AND r.scope IN ('all_p2p', v_role)
      ) INTO v_blocked;

      IF v_blocked THEN
        RAISE EXCEPTION 'Participant % is currently under an active P2P new-trade cooldown or restriction.', v_user_id
          USING ERRCODE = 'P0001', DETAIL = 'P2P_RESTRICTION_ACTIVE';
      END IF;
    END IF;

    v_active_count := public.count_user_active_trades(v_user_id);

    IF v_active_count >= v_max_active THEN
      RAISE EXCEPTION 'Active trade limit reached (% / % active trades). Complete, release, cancel, or settle an existing trade first.', v_active_count, v_max_active
        USING ERRCODE = 'P0001', DETAIL = 'ACTIVE_TRADE_LIMIT_REACHED';
    END IF;
  END LOOP;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_user_active_trade_limit() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_user_active_trade_limit_before_insert ON public.trades;
CREATE TRIGGER enforce_user_active_trade_limit_before_insert
BEFORE INSERT ON public.trades
FOR EACH ROW
EXECUTE FUNCTION public.enforce_user_active_trade_limit();

CREATE OR REPLACE FUNCTION public.sync_user_ad_capacity_visibility_for_user(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_active_count integer := 0;
  v_max_active integer := 3;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_profile RECORD;
  v_has_restriction boolean := false;
  v_below_floor boolean := false;
  v_hidden_ads_count integer := 0;
  v_hidden_p2p_count integer := 0;
  v_rep jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  IF to_regclass('public.p2p_policy_config') IS NOT NULL THEN
    SELECT COALESCE(max_active_trades, 3)
      INTO v_max_active
    FROM public.p2p_policy_config
    WHERE id = 1;
    v_max_active := LEAST(3, GREATEST(1, COALESCE(v_max_active, 3)));
  END IF;

  v_active_count := public.count_user_active_trades(p_user_id);

  IF v_active_count >= v_max_active THEN
    UPDATE public.ads a
       SET active = false,
           is_active = false,
           status = 'paused',
           pause_reason = 'active_trade_cap',
           paused_by_system = true,
           paused_at = v_now,
           auto_restore_eligible = true,
           updated_at = v_now
     WHERE a.user_id = p_user_id
       AND COALESCE(a.is_deleted, false) = false
       AND pg_catalog.upper(COALESCE(a.status::text, '')) <> 'DELETED'
       AND (
         COALESCE(a.active, false)
         OR COALESCE(a.is_active, false)
         OR pg_catalog.lower(COALESCE(a.status::text, '')) IN ('active', 'published')
       );
    GET DIAGNOSTICS v_hidden_ads_count = ROW_COUNT;

    UPDATE public.p2p_ads p
       SET active = false,
           is_active = false,
           status = 'PAUSED',
           pause_reason = 'active_trade_cap',
           paused_by_system = true,
           paused_at = v_now,
           auto_restore_eligible = true
     WHERE p.user_id = p_user_id
       AND COALESCE(p.is_deleted, false) = false
       AND pg_catalog.upper(COALESCE(p.status::text, '')) <> 'DELETED'
       AND (
         COALESCE(p.active, false)
         OR COALESCE(p.is_active, false)
         OR pg_catalog.upper(COALESCE(p.status::text, '')) IN ('ACTIVE', 'PUBLISHED')
       );
    GET DIAGNOSTICS v_hidden_p2p_count = ROW_COUNT;

    IF (v_hidden_ads_count > 0 OR v_hidden_p2p_count > 0) AND to_regclass('public.notifications') IS NOT NULL THEN
      BEGIN
        INSERT INTO public.notifications (user_id, title, message, type, read, is_read, dedupe_key, metadata)
        VALUES (
          p_user_id,
          'Ads paused at active trade capacity (3/3)',
          pg_catalog.format(
            'Your advertisements were temporarily hidden because you have %s of %s active P2P trades. Once an active trade reaches a valid terminal state, capacity-paused ads restore automatically.',
            v_active_count,
            v_max_active
          ),
          'warning',
          false,
          false,
          pg_catalog.format('p2p:cap_hide:%s:%s', p_user_id::text, pg_catalog.to_char(v_now, 'YYYY-MM-DD"T"HH24:MI')),
          pg_catalog.jsonb_build_object(
            'code', 'ACTIVE_TRADE_LIMIT_REACHED',
            'active_count', v_active_count,
            'max_active_trades', v_max_active,
            'pause_reason', 'active_trade_cap'
          )
        )
        ON CONFLICT (user_id, dedupe_key) DO NOTHING;
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RETURN;
  END IF;

  -- Below cap: restore ONLY ads explicitly paused for active_trade_cap when account,
  -- restrictions, and advertiser completion floor permit.
  SELECT p.is_banned, p.is_suspended, p.is_restricted, p.is_on_hold, p.is_emergency_frozen, p.is_minor_restricted,
         p.status::text AS status, p.account_status
    INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_user_id;

  IF NOT FOUND
     OR COALESCE(v_profile.is_banned, false)
     OR COALESCE(v_profile.is_suspended, false)
     OR COALESCE(v_profile.is_restricted, false)
     OR COALESCE(v_profile.is_on_hold, false)
     OR COALESCE(v_profile.is_emergency_frozen, false)
     OR COALESCE(v_profile.is_minor_restricted, false)
     OR pg_catalog.lower(COALESCE(v_profile.status, '')) <> 'active'
     OR pg_catalog.upper(COALESCE(v_profile.account_status, '')) <> 'ACTIVE' THEN
    RETURN;
  END IF;

  IF to_regclass('public.p2p_user_restrictions') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.p2p_user_restrictions r
      WHERE r.user_id = p_user_id
        AND r.status = 'active'
        AND (r.expires_at IS NULL OR r.expires_at > v_now)
        AND r.scope IN ('all_p2p', 'ads_only', 'sell_only')
    ) INTO v_has_restriction;

    IF v_has_restriction THEN
      RETURN;
    END IF;
  END IF;

  IF to_regprocedure('public.compute_user_p2p_30d_reputation(uuid)') IS NOT NULL THEN
    v_rep := public.compute_user_p2p_30d_reputation(p_user_id);
    IF COALESCE((v_rep ->> 'meets_advertiser_floor')::boolean, true) = false THEN
      v_below_floor := true;
    END IF;
  END IF;

  IF v_below_floor THEN
    RETURN;
  END IF;

  PERFORM pg_catalog.set_config('wayones.internal_ad_restore', 'true', true);

  UPDATE public.ads a
     SET active = true,
         is_active = true,
         status = 'active',
         pause_reason = NULL,
         paused_by_system = false,
         paused_at = NULL,
         auto_restore_eligible = false,
         updated_at = v_now
   WHERE a.user_id = p_user_id
     AND a.paused_by_system = true
     AND a.auto_restore_eligible = true
     AND a.pause_reason = 'active_trade_cap'
     AND COALESCE(a.is_deleted, false) = false
     AND pg_catalog.upper(COALESCE(a.status::text, '')) <> 'DELETED';

  UPDATE public.p2p_ads p
     SET active = true,
         is_active = true,
         status = 'ACTIVE',
         pause_reason = NULL,
         paused_by_system = false,
         paused_at = NULL,
         auto_restore_eligible = false
   WHERE p.user_id = p_user_id
     AND p.paused_by_system = true
     AND p.auto_restore_eligible = true
     AND p.pause_reason = 'active_trade_cap'
     AND COALESCE(p.is_deleted, false) = false
     AND pg_catalog.upper(COALESCE(p.status::text, '')) <> 'DELETED';

  PERFORM pg_catalog.set_config('wayones.internal_ad_restore', 'false', true);
END;
$function$;

REVOKE ALL ON FUNCTION public.sync_user_ad_capacity_visibility_for_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_user_ad_capacity_visibility_for_user(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_fn_sync_user_ad_capacity_visibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid text;
  v_ids text[] := '{}'::text[];
BEGIN
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_ids := v_ids || ARRAY[NEW.buyer_id::text, NEW.seller_id::text];
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_ids := v_ids || ARRAY[OLD.buyer_id::text, OLD.seller_id::text];
  END IF;

  FOR v_uid IN
    SELECT DISTINCT id_val
    FROM pg_catalog.unnest(v_ids) AS t(id_val)
    WHERE id_val ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    ORDER BY id_val
  LOOP
    PERFORM public.sync_user_ad_capacity_visibility_for_user(v_uid::uuid);
  END LOOP;

  RETURN COALESCE(NEW, OLD);
END;
$function$;

REVOKE ALL ON FUNCTION public.trg_fn_sync_user_ad_capacity_visibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_user_ad_capacity_visibility ON public.trades;
CREATE TRIGGER trg_sync_user_ad_capacity_visibility
AFTER INSERT OR UPDATE OF status, escrow_status, is_disputed OR DELETE ON public.trades
FOR EACH ROW
EXECUTE FUNCTION public.trg_fn_sync_user_ad_capacity_visibility();

COMMIT;
