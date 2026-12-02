-- Enforce participant eligibility, mutual block state and enabled assets inside the canonical transfer RPC.
BEGIN;

CREATE OR REPLACE FUNCTION public.validate_internal_transfer_participants(
  p_sender_id UUID,
  p_recipient_identifier TEXT,
  p_asset TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sender public.profiles%ROWTYPE;
  v_recipient public.profiles%ROWTYPE;
  v_recipient_id UUID;
  v_asset_code TEXT := pg_catalog.upper(pg_catalog.btrim(coalesce(p_asset, '')));
  v_asset_enabled BOOLEAN;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Service role required for internal transfer eligibility checks'
      USING ERRCODE = '42501';
  END IF;

  IF p_sender_id IS NULL OR p_recipient_identifier IS NULL
     OR pg_catalog.btrim(p_recipient_identifier) = '' THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'TRANSFER_PARTICIPANT_REQUIRED',
      'error', 'Sender and recipient are required.'
    );
  END IF;

  IF v_asset_code NOT IN ('USDT', 'BTC', 'ETH', 'LTC') THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'UNSUPPORTED_TRANSFER_ASSET',
      'error', 'This asset is not supported for internal transfers.'
    );
  END IF;

  SELECT is_enabled INTO v_asset_enabled
  FROM public.assets
  WHERE code = v_asset_code;

  IF NOT FOUND OR v_asset_enabled IS DISTINCT FROM TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'TRANSFER_ASSET_DISABLED',
      'error', 'This asset is disabled or unavailable for internal transfers.'
    );
  END IF;

  SELECT id INTO v_recipient_id
  FROM public.profiles
  WHERE pg_catalog.lower(username) = pg_catalog.lower(pg_catalog.btrim(p_recipient_identifier))
  LIMIT 1;

  IF v_recipient_id IS NULL
     AND p_recipient_identifier ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT id INTO v_recipient_id
    FROM public.profiles
    WHERE id = p_recipient_identifier::UUID
    LIMIT 1;
  END IF;

  IF v_recipient_id IS NULL THEN
    SELECT user_id INTO v_recipient_id
    FROM public.deposit_addresses
    WHERE address = p_recipient_identifier
    LIMIT 1;
  END IF;

  IF v_recipient_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'RECIPIENT_NOT_FOUND',
      'error', 'Recipient profile could not be resolved.'
    );
  END IF;

  IF v_recipient_id = p_sender_id THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'SELF_TRANSFER_BLOCKED',
      'error', 'You cannot transfer funds to yourself.'
    );
  END IF;

  -- Lock both profiles in deterministic UUID order. The eligibility snapshot
  -- remains stable until the caller's atomic transfer transaction completes.
  IF p_sender_id < v_recipient_id THEN
    SELECT * INTO v_sender FROM public.profiles WHERE id = p_sender_id FOR UPDATE;
    SELECT * INTO v_recipient FROM public.profiles WHERE id = v_recipient_id FOR UPDATE;
  ELSE
    SELECT * INTO v_recipient FROM public.profiles WHERE id = v_recipient_id FOR UPDATE;
    SELECT * INTO v_sender FROM public.profiles WHERE id = p_sender_id FOR UPDATE;
  END IF;

  IF v_sender.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'SENDER_PROFILE_NOT_FOUND',
      'error', 'Sender profile could not be verified.'
    );
  END IF;
  IF v_recipient.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'RECIPIENT_PROFILE_NOT_FOUND',
      'error', 'Recipient profile could not be verified.'
    );
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.unnest(coalesce(v_sender.blocked_users, ARRAY[]::TEXT[])) AS blocked(user_id)
    WHERE pg_catalog.lower(pg_catalog.btrim(blocked.user_id)) = v_recipient.id::TEXT
  ) OR EXISTS (
    SELECT 1
    FROM pg_catalog.unnest(coalesce(v_recipient.blocked_users, ARRAY[]::TEXT[])) AS blocked(user_id)
    WHERE pg_catalog.lower(pg_catalog.btrim(blocked.user_id)) = v_sender.id::TEXT
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'USER_BLOCKED_TRANSFER',
      'error', 'This transfer is unavailable because one account has blocked the other.'
    );
  END IF;

  IF coalesce(v_sender.is_banned, FALSE)
     OR coalesce(v_sender.is_restricted, FALSE)
     OR coalesce(v_sender.is_suspended, FALSE)
     OR coalesce(v_sender.is_minor_restricted, FALSE)
     OR coalesce(v_sender.is_emergency_frozen, FALSE)
     OR coalesce(v_sender.is_on_hold, FALSE)
     OR pg_catalog.upper(coalesce(v_sender.account_status, 'ACTIVE')) NOT IN ('', 'ACTIVE')
     OR pg_catalog.lower(coalesce(v_sender.status::TEXT, 'active')) IN (
       'banned', 'restricted', 'suspended', 'deleted', 'inactive',
       'on_hold', 'hold', 'deletion_pending', 'closed', 'frozen'
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'SENDER_ACCOUNT_RESTRICTED',
      'error', 'Sender account is not eligible to transfer funds.'
    );
  END IF;

  IF coalesce(v_recipient.is_banned, FALSE)
     OR coalesce(v_recipient.is_restricted, FALSE)
     OR coalesce(v_recipient.is_suspended, FALSE)
     OR coalesce(v_recipient.is_minor_restricted, FALSE)
     OR coalesce(v_recipient.is_emergency_frozen, FALSE)
     OR coalesce(v_recipient.is_on_hold, FALSE)
     OR pg_catalog.upper(coalesce(v_recipient.account_status, 'ACTIVE')) NOT IN ('', 'ACTIVE')
     OR pg_catalog.lower(coalesce(v_recipient.status::TEXT, 'active')) IN (
       'banned', 'restricted', 'suspended', 'deleted', 'inactive',
       'on_hold', 'hold', 'deletion_pending', 'closed', 'frozen'
     ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'success', false, 'code', 'RECIPIENT_ACCOUNT_RESTRICTED',
      'error', 'Recipient account is not eligible to receive transfers.'
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'success', true,
    'sender_id', v_sender.id,
    'recipient_id', v_recipient.id,
    'asset', v_asset_code
  );
END;
$$;

REVOKE ALL ON FUNCTION public.validate_internal_transfer_participants(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.validate_internal_transfer_participants(UUID, TEXT, TEXT)
  TO service_role, postgres;

DO $patch_transfer_eligibility$
DECLARE
  v_definition TEXT;
  v_old TEXT;
  v_new TEXT;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.execute_internal_transfer(uuid,text,text,numeric,text)'::regprocedure
  ) INTO v_definition;

  v_old := '    v_existing_fee_rate NUMERIC;';
  IF pg_catalog.strpos(v_definition, v_old) = 0
     OR pg_catalog.strpos(
       pg_catalog.substr(v_definition, pg_catalog.strpos(v_definition, v_old) + pg_catalog.length(v_old)),
       v_old
     ) > 0 THEN
    RAISE EXCEPTION 'Could not uniquely locate internal transfer preflight declaration';
  END IF;
  v_definition := pg_catalog.replace(
    v_definition,
    v_old,
    v_old || E'\n    v_participant_preflight JSONB;'
  );

  v_old := '    -- 2. Resolve Recipient';
  v_new := E'    -- Recheck live participant eligibility after the idempotent replay branch.\n    -- This preserves successful replay receipts while blocking every new debit.\n    v_participant_preflight := public.validate_internal_transfer_participants(\n        p_sender_id, v_clean_username, v_asset_clean\n    );\n    IF coalesce((v_participant_preflight->>''success'')::BOOLEAN, FALSE) IS NOT TRUE THEN\n        RETURN v_participant_preflight;\n    END IF;\n\n' || v_old;
  IF pg_catalog.strpos(v_definition, v_old) = 0
     OR pg_catalog.strpos(
       pg_catalog.substr(v_definition, pg_catalog.strpos(v_definition, v_old) + pg_catalog.length(v_old)),
       v_old
     ) > 0 THEN
    RAISE EXCEPTION 'Could not uniquely locate internal transfer idempotency lock boundary';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_old, v_new);

  IF pg_catalog.strpos(v_definition, 'public.validate_internal_transfer_participants(') = 0
     OR pg_catalog.strpos(v_definition, 'v_participant_preflight') = 0
     OR pg_catalog.strpos(v_definition, 'SET search_path TO') = 0 THEN
    RAISE EXCEPTION 'Internal transfer eligibility patch verification failed';
  END IF;

  EXECUTE v_definition;
END;
$patch_transfer_eligibility$;

ALTER FUNCTION public.execute_internal_transfer(UUID, TEXT, TEXT, NUMERIC, TEXT)
  SET search_path = '';

COMMIT;
