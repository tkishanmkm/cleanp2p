-- WAYONES trade chat server-side integrity and abuse protections.
-- LOCAL DRAFT ONLY: validate on a schema-matched disposable database before deployment.
-- This migration is self-contained because the live production snapshot did not
-- contain the earlier sender/quota trigger functions or attached triggers.

BEGIN;

CREATE OR REPLACE FUNCTION public.guard_trade_messages_sender()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_username text;
    v_profile_status text;
    v_account_status text;
    v_is_banned boolean := false;
    v_is_restricted boolean := false;
    v_is_suspended boolean := false;
    v_is_on_hold boolean := false;
    v_is_emergency_frozen boolean := false;
    v_is_minor_restricted boolean := false;
    v_is_service_role boolean :=
        COALESCE(auth.role() = 'service_role', false)
        OR COALESCE(current_setting('role', true) = 'service_role', false);
    v_trade_status text;
    v_escrow_status text;
    v_is_disputed boolean := false;
    v_canonical_trade_id text;
    v_contact_normalized text;
    v_media_url text;
    v_media_key text;
BEGIN
    -- Trusted server-side workers may create lifecycle notices. User messages
    -- from the app must satisfy every rule below, even when inserted by REST.
    IF v_is_service_role THEN
        RETURN NEW;
    END IF;

    IF v_uid IS NULL OR NEW.sender_id::text IS DISTINCT FROM v_uid::text THEN
        RAISE EXCEPTION 'Chat sender identity does not match the authenticated user.'
            USING ERRCODE = '42501', DETAIL = 'CHAT_SENDER_IDENTITY_MISMATCH';
    END IF;

    SELECT
        p.username,
        p.status::text,
        p.account_status,
        COALESCE(p.is_banned, false),
        COALESCE(p.is_restricted, false),
        COALESCE(p.is_suspended, false),
        COALESCE(p.is_on_hold, false),
        COALESCE(p.is_emergency_frozen, false),
        COALESCE(p.is_minor_restricted, false)
    INTO
        v_username,
        v_profile_status,
        v_account_status,
        v_is_banned,
        v_is_restricted,
        v_is_suspended,
        v_is_on_hold,
        v_is_emergency_frozen,
        v_is_minor_restricted
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF COALESCE(v_is_banned, false)
       OR COALESCE(v_is_restricted, false)
       OR COALESCE(v_is_suspended, false)
       OR COALESCE(v_is_on_hold, false)
       OR COALESCE(v_is_emergency_frozen, false)
       OR COALESCE(v_is_minor_restricted, false)
       OR LOWER(COALESCE(v_profile_status, '')) IN ('banned', 'restricted', 'suspended', 'deleted', 'inactive', 'on_hold', 'hold')
       OR UPPER(COALESCE(v_account_status, '')) IN ('BANNED', 'RESTRICTED', 'SUSPENDED', 'ON_HOLD', 'HOLD', 'BLOCKED', 'DELETION_PENDING', 'DELETED', 'INACTIVE', 'FROZEN', 'EMERGENCY_FROZEN', 'MINOR_RESTRICTED') THEN
        RAISE EXCEPTION 'This account cannot send trade messages because access is disabled.'
            USING ERRCODE = '42501', DETAIL = 'ACCOUNT_ACCESS_BLOCKED';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.trades t
        WHERE (t.id::text = NEW.trade_id OR t.trade_id = NEW.trade_id)
          AND (t.buyer_id = v_uid::text OR t.seller_id = v_uid::text)
    ) THEN
        RAISE EXCEPTION 'Only trade participants may send messages to this trade.'
            USING ERRCODE = '42501', DETAIL = 'TRADE_PARTICIPANT_REQUIRED';
    END IF;

    SELECT
        t.id::text,
        LOWER(COALESCE(t.status::text, '')),
        LOWER(COALESCE(t.escrow_status::text, '')),
        COALESCE(t.is_disputed, false)
    INTO v_canonical_trade_id, v_trade_status, v_escrow_status, v_is_disputed
    FROM public.trades t
    WHERE t.id::text = NEW.trade_id OR t.trade_id = NEW.trade_id
    LIMIT 1;

    IF v_canonical_trade_id IS NULL THEN
        RAISE EXCEPTION 'Trade does not exist.'
            USING ERRCODE = '42501', DETAIL = 'TRADE_NOT_FOUND';
    END IF;

    IF v_trade_status IN ('completed', 'released', 'cancelled', 'canceled', 'expired')
       OR v_escrow_status IN ('completed', 'released', 'cancelled', 'canceled', 'expired') THEN
        RAISE EXCEPTION 'Trade chat is closed after the trade has completed or been cancelled.'
            USING ERRCODE = 'P0001', DETAIL = 'TRADE_CHAT_CLOSED';
    END IF;

    -- Match the UI/database length contract even if a future schema change
    -- removes the table-level check constraint.
    NEW.message := COALESCE(NEW.message, '');
    IF char_length(NEW.message) > 1000 THEN
        RAISE EXCEPTION 'Trade chat messages may contain at most 1000 characters.'
            USING ERRCODE = '22023', DETAIL = 'TRADE_MESSAGE_TOO_LONG';
    END IF;

    NEW.visibility := COALESCE(NULLIF(LOWER(BTRIM(NEW.visibility)), ''), 'all');
    IF NEW.visibility NOT IN ('all', 'participants', 'moderator_only') THEN
        RAISE EXCEPTION 'Invalid trade message visibility.'
            USING ERRCODE = '22023', DETAIL = 'TRADE_MESSAGE_VISIBILITY_INVALID';
    END IF;

    IF COALESCE(NEW.is_moderator, false) THEN
        RAISE EXCEPTION 'Only verified moderators may author moderator messages.'
            USING ERRCODE = '42501', DETAIL = 'MODERATOR_MESSAGE_FORBIDDEN';
    END IF;

    IF NEW.visibility = 'moderator_only'
       AND NOT COALESCE(v_is_disputed, false)
       AND v_trade_status NOT IN ('disputed', 'dispute')
       AND v_escrow_status NOT IN ('disputed', 'dispute') THEN
        RAISE EXCEPTION 'Moderator-only evidence is available only while a trade is in dispute.'
            USING ERRCODE = '42501', DETAIL = 'MODERATOR_ONLY_REQUIRES_DISPUTE';
    END IF;

    -- Off-platform contact detection must live at the database boundary:
    -- browser-only checks can be bypassed with direct authenticated REST inserts.
    v_contact_normalized := LOWER(REGEXP_REPLACE(NEW.message, '[^a-z0-9@+]+', ' ', 'g'));
    IF v_contact_normalized ~ '(^| )(whatsapp|what s app|whats app|telegram|tele gram|discord|instagram|insta|facebook|signal app|wechat|skype|viber|wickr|snapchat)( |$)'
       OR LOWER(NEW.message) ~ '(wa[.]me/|t[.]me/|chat[.]whatsapp[.]com|discord[.]gg)'
       OR v_contact_normalized ~ '(^| )@[a-z0-9_.]{4,32}( |$)'
       OR NEW.message ~* '(^|[^0-9])[+]?[0-9][0-9 .()/-]{8,16}[0-9]([^0-9]|$)'
       OR NEW.message ~* '[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}'
       OR v_contact_normalized ~ '(call|text|reach|msg|dm|ping|contact) +(me|us)? *(on|at|via)? *(whatsapp|wa|tg|telegram|insta|ig|discord|phone)'
       OR v_contact_normalized ~ 'my +(number|whatsapp|telegram|tg|phone|digits) +(is|)' THEN
        RAISE EXCEPTION 'Off-platform contact details are not allowed in trade chat. Keep communication on Wayones.'
            USING ERRCODE = '22023', DETAIL = 'OFF_PLATFORM_CONTACT_BLOCKED';
    END IF;

    NEW.media_type := COALESCE(NULLIF(LOWER(BTRIM(NEW.media_type)), ''), 'none');
    IF NEW.media_type NOT IN ('none', 'image', 'video', 'document') THEN
        RAISE EXCEPTION 'Unsupported trade attachment type.'
            USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_TYPE_INVALID';
    END IF;

    v_media_url := NULLIF(BTRIM(NEW.media_url), '');
    NEW.media_url := v_media_url;

    IF v_media_url IS NULL THEN
        IF NEW.media_type <> 'none' THEN
            RAISE EXCEPTION 'Attachment type requires a registered media URL.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_REFERENCE_MISSING';
        END IF;
    ELSE
        IF char_length(v_media_url) > 2048
           OR POSITION(CHR(10) IN v_media_url) > 0
           OR POSITION(CHR(13) IN v_media_url) > 0 THEN
            RAISE EXCEPTION 'Trade attachment URL is invalid.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_URL_INVALID';
        END IF;

        IF v_media_url ~ '^/api/trade/media[?]key=trades%2F' THEN
            v_media_key := REPLACE(v_media_url, '%2F', '/');
            IF v_media_key !~ ('^/api/trade/media[?]key=trades/' || v_canonical_trade_id || '/(images|videos|documents)/[A-Za-z0-9._-]{1,180}$')
               OR (NEW.media_type = 'image' AND v_media_key !~ '/images/')
               OR (NEW.media_type = 'video' AND v_media_key !~ '/videos/')
               OR (NEW.media_type = 'document' AND v_media_key !~ '/documents/') THEN
                RAISE EXCEPTION 'Trade attachment must reference an object of the correct type owned by this trade.'
                    USING ERRCODE = '42501', DETAIL = 'TRADE_MEDIA_OBJECT_SCOPE_INVALID';
            END IF;
        ELSIF v_media_url !~* '^https://(drive[.]google[.]com|docs[.]google[.]com|([a-z0-9-]+[.])*dropbox[.]com|1drv[.]ms|onedrive[.]live[.]com|([a-z0-9-]+[.])*sharepoint[.]com)/[^[:space:]]{1,1980}$' THEN
            RAISE EXCEPTION 'Trade attachments must use the secure Wayones media proxy or an approved HTTPS cloud share link.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_URL_NOT_ALLOWED';
        END IF;

        IF NEW.media_type = 'none' THEN
            RAISE EXCEPTION 'Attachment URL requires an attachment media type.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_TYPE_MISSING';
        END IF;
        IF NEW.file_size IS NOT NULL AND (NEW.file_size < 0 OR NEW.file_size > 33554432) THEN
            RAISE EXCEPTION 'Trade attachments may not exceed 32 MiB.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_SIZE_INVALID';
        END IF;
        IF NEW.file_name IS NOT NULL AND (
            char_length(NEW.file_name) > 180
            OR NEW.file_name ~ '[[:cntrl:]]'
        ) THEN
            RAISE EXCEPTION 'Trade attachment filename is invalid.'
                USING ERRCODE = '22023', DETAIL = 'TRADE_MEDIA_FILENAME_INVALID';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.guard_trade_messages_sender() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS a_guard_trade_messages_sender ON public.trade_messages;
CREATE TRIGGER a_guard_trade_messages_sender
BEFORE INSERT ON public.trade_messages
FOR EACH ROW
EXECUTE FUNCTION public.guard_trade_messages_sender();


CREATE OR REPLACE FUNCTION public.enforce_trade_chat_message_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    v_uid uuid := auth.uid();
    v_trade_id text := NEW.trade_id::text;
    v_canonical_trade_id text;
    v_public_trade_id text;
    v_sender_id text := NEW.sender_id::text;
    v_message_count bigint;
    v_is_service_role boolean :=
        COALESCE(auth.role() = 'service_role', false)
        OR COALESCE(current_setting('role', true) = 'service_role', false);
BEGIN
    IF NOT v_is_service_role THEN
        IF v_uid IS NULL OR v_sender_id IS DISTINCT FROM v_uid::text THEN
            RAISE EXCEPTION 'Chat sender identity does not match the authenticated user.'
                USING ERRCODE = '42501';
        END IF;
        IF NOT EXISTS (
            SELECT 1
            FROM public.trades t
            WHERE (t.id::text = v_trade_id OR t.trade_id = v_trade_id)
              AND (t.buyer_id = v_uid::text OR t.seller_id = v_uid::text)
        ) THEN
            RAISE EXCEPTION 'Only trade participants may send messages to this trade.'
                USING ERRCODE = '42501';
        END IF;
    END IF;

    -- Trusted lifecycle notices use a reserved sender identity and do not
    -- consume a participant's human-message allowance.
    IF v_sender_id = '00000000-0000-0000-0000-000000000000' THEN
        RETURN NEW;
    END IF;

    SELECT t.id::text, t.trade_id::text
    INTO v_canonical_trade_id, v_public_trade_id
    FROM public.trades t
    WHERE t.id::text = v_trade_id OR t.trade_id::text = v_trade_id
    LIMIT 1;
    v_canonical_trade_id := COALESCE(v_canonical_trade_id, v_trade_id);

    PERFORM pg_advisory_xact_lock(
        hashtextextended('wayones-trade-chat:' || v_canonical_trade_id || ':' || v_sender_id, 0)
    );

    IF to_regclass('public.trade_chat_messages') IS NOT NULL THEN
        EXECUTE $count_logical_messages$
            SELECT COUNT(*)
            FROM (
                SELECT m.sender_id::text AS sender_id, m.message::text AS message, m.created_at
                FROM public.trade_messages m
                WHERE m.trade_id::text = ANY (ARRAY[$1, $3, $4]) AND m.sender_id::text = $2
                UNION ALL
                SELECT c.sender_id::text AS sender_id, c.message::text AS message, c.created_at
                FROM public.trade_chat_messages c
                WHERE c.trade_id::text = ANY (ARRAY[$1, $3, $4]) AND c.sender_id::text = $2
            ) AS logical_messages
        $count_logical_messages$
        INTO v_message_count
        USING v_canonical_trade_id, v_sender_id, v_public_trade_id, v_trade_id;
    ELSE
        SELECT COUNT(*)
        INTO v_message_count
        FROM public.trade_messages m
        WHERE m.trade_id::text = ANY (ARRAY[v_canonical_trade_id, v_public_trade_id, v_trade_id])
          AND m.sender_id::text = v_sender_id;
    END IF;

    IF v_message_count >= 100 THEN
        RAISE EXCEPTION 'You have reached your 100-message limit for this trade. Contact support@wayones.com with Trade ID % and explain what moderators should review.', v_trade_id
            USING ERRCODE = 'P0001', DETAIL = 'TRADE_CHAT_LIMIT_REACHED';
    END IF;

    RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_trade_chat_message_limit() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS b_enforce_trade_chat_message_limit ON public.trade_messages;
CREATE TRIGGER b_enforce_trade_chat_message_limit
BEFORE INSERT ON public.trade_messages
FOR EACH ROW
EXECUTE FUNCTION public.enforce_trade_chat_message_limit();

DO $legacy_chat_trigger$
BEGIN
    IF to_regclass('public.trade_chat_messages') IS NOT NULL THEN
        EXECUTE 'DROP TRIGGER IF EXISTS b_enforce_trade_chat_message_limit ON public.trade_chat_messages';
        EXECUTE 'CREATE TRIGGER b_enforce_trade_chat_message_limit BEFORE INSERT ON public.trade_chat_messages FOR EACH ROW EXECUTE FUNCTION public.enforce_trade_chat_message_limit()';
    END IF;
END;
$legacy_chat_trigger$;

COMMIT;
