-- Restore an atomic per-trade, per-sender, per-media-type quota across
-- trade_files and trade_messages. This supersedes the older historical
-- implementation and fixes its mirrored-row counting on the third upload.
BEGIN;

DO $dependencies$
BEGIN
  IF pg_catalog.to_regclass('public.trade_files') IS NULL
     OR pg_catalog.to_regclass('public.trade_messages') IS NULL THEN
    RAISE EXCEPTION 'Trade media quota requires public.trade_files and public.trade_messages';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'trade_files'
      AND column_name IN ('id','trade_id','uploaded_by','file_type','object_key','is_external_link')
    GROUP BY table_name
    HAVING COUNT(*) = 6
  ) THEN
    RAISE EXCEPTION 'Trade media quota trade_files schema does not match the reviewed contract';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'trade_messages'
      AND column_name IN ('id','trade_id','sender_id','media_type','media_url')
    GROUP BY table_name
    HAVING COUNT(*) = 5
  ) THEN
    RAISE EXCEPTION 'Trade media quota trade_messages schema does not match the reviewed contract';
  END IF;
END;
$dependencies$;

CREATE OR REPLACE FUNCTION public.enforce_trade_media_quota()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_trade_id text;
  v_sender_id text;
  v_media_type text;
  v_media_url text;
  v_new_attachment_identity text;
  v_count bigint := 0;
BEGIN
  IF TG_TABLE_NAME = 'trade_files' THEN
    v_trade_id := NEW.trade_id::text;
    v_sender_id := NEW.uploaded_by::text;
    v_media_type := pg_catalog.lower(COALESCE(NEW.file_type, ''));

    IF COALESCE(NEW.is_external_link, false)
       OR v_media_type NOT IN ('image', 'document', 'video') THEN
      RETURN NEW;
    END IF;

    v_new_attachment_identity := COALESCE(
      'object:' || NULLIF(pg_catalog.btrim(NEW.object_key), ''),
      'file-row:' || NEW.id::text
    );
  ELSIF TG_TABLE_NAME = 'trade_messages' THEN
    v_trade_id := NEW.trade_id::text;
    v_sender_id := NEW.sender_id::text;
    v_media_type := pg_catalog.lower(COALESCE(NEW.media_type, 'none'));
    v_media_url := NEW.media_url;

    -- Plain chat and external cloud links do not consume binary attachment quota.
    IF v_media_url IS NULL
       OR v_media_type NOT IN ('image', 'document', 'video')
       OR (
         v_media_url ~* '^https?://'
         AND pg_catalog.strpos(v_media_url, 'key=') = 0
       ) THEN
      RETURN NEW;
    END IF;

    v_new_attachment_identity := CASE
      WHEN pg_catalog.strpos(v_media_url, 'key=') > 0
           AND NULLIF(pg_catalog.split_part(pg_catalog.split_part(v_media_url, 'key=', 2), '&', 1), '') IS NOT NULL
        THEN 'object:' || pg_catalog.regexp_replace(
          pg_catalog.split_part(pg_catalog.split_part(v_media_url, 'key=', 2), '&', 1),
          '%2F', '/', 'gi'
        )
      WHEN v_media_url LIKE 'trades/%'
        THEN 'object:' || v_media_url
      ELSE 'message-row:' || NEW.id::text
    END;
  ELSE
    RETURN NEW;
  END IF;

  IF v_trade_id IS NULL OR v_sender_id IS NULL OR v_media_type = '' THEN
    RAISE EXCEPTION 'Trade attachment owner, trade, and media type are required.'
      USING ERRCODE = '23502';
  END IF;

  -- Both metadata and chat writes use this exact lock key, serializing
  -- concurrent uploads across both supported routes and direct chat inserts.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'paxones-trade-media:' || v_trade_id || ':' || v_sender_id || ':' || v_media_type,
      0
    )
  );

  -- Count distinct physical objects from both representations. When the
  -- second half of an upload is inserted, exclude its matching mirror row
  -- from the count so a third physical upload is allowed, not rejected as 4.
  SELECT COUNT(DISTINCT attachment_identity)
    INTO v_count
    FROM (
      SELECT
        CASE
          WHEN NULLIF(pg_catalog.btrim(f.object_key), '') IS NOT NULL
            THEN 'object:' || f.object_key
          ELSE 'file-row:' || f.id::text
        END AS attachment_identity
      FROM public.trade_files AS f
      WHERE f.trade_id::text = v_trade_id
        AND f.uploaded_by::text = v_sender_id
        AND pg_catalog.lower(COALESCE(f.file_type, '')) = v_media_type
        AND NOT COALESCE(f.is_external_link, false)
        AND NOT (
          TG_TABLE_NAME = 'trade_files'
          AND TG_OP = 'UPDATE'
          AND f.id::text = NEW.id::text
        )
        AND NOT (
          TG_TABLE_NAME = 'trade_messages'
          AND (
            CASE
              WHEN NULLIF(pg_catalog.btrim(f.object_key), '') IS NOT NULL
                THEN 'object:' || f.object_key
              ELSE 'file-row:' || f.id::text
            END
          ) = v_new_attachment_identity
        )

      UNION ALL

      SELECT
        CASE
          WHEN pg_catalog.strpos(m.media_url, 'key=') > 0
               AND NULLIF(pg_catalog.split_part(pg_catalog.split_part(m.media_url, 'key=', 2), '&', 1), '') IS NOT NULL
            THEN 'object:' || pg_catalog.regexp_replace(
              pg_catalog.split_part(pg_catalog.split_part(m.media_url, 'key=', 2), '&', 1),
              '%2F', '/', 'gi'
            )
          WHEN m.media_url LIKE 'trades/%'
            THEN 'object:' || m.media_url
          ELSE 'message-row:' || m.id::text
        END AS attachment_identity
      FROM public.trade_messages AS m
      WHERE m.trade_id::text = v_trade_id
        AND m.sender_id::text = v_sender_id
        AND pg_catalog.lower(COALESCE(m.media_type, '')) = v_media_type
        AND m.media_url IS NOT NULL
        AND NOT (m.media_url ~* '^https?://' AND pg_catalog.strpos(m.media_url, 'key=') = 0)
        AND NOT (
          TG_TABLE_NAME = 'trade_messages'
          AND TG_OP = 'UPDATE'
          AND m.id::text = NEW.id::text
        )
        AND NOT (
          TG_TABLE_NAME = 'trade_files'
          AND (
            CASE
              WHEN pg_catalog.strpos(m.media_url, 'key=') > 0
                   AND NULLIF(pg_catalog.split_part(pg_catalog.split_part(m.media_url, 'key=', 2), '&', 1), '') IS NOT NULL
                THEN 'object:' || pg_catalog.regexp_replace(
                  pg_catalog.split_part(pg_catalog.split_part(m.media_url, 'key=', 2), '&', 1),
                  '%2F', '/', 'gi'
                )
              WHEN m.media_url LIKE 'trades/%'
                THEN 'object:' || m.media_url
              ELSE 'message-row:' || m.id::text
            END
          ) = v_new_attachment_identity
        )
    ) AS attachment_rows;

  IF v_count >= 3 THEN
    RAISE EXCEPTION 'You have reached the limit of 3 % attachments for this trade. Share additional files through Google Drive or Dropbox.', v_media_type
      USING ERRCODE = 'P0001',
            DETAIL = 'TRADE_MEDIA_LIMIT_REACHED';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_trade_media_quota() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS c_enforce_trade_media_quota ON public.trade_files;
CREATE TRIGGER c_enforce_trade_media_quota
BEFORE INSERT OR UPDATE OF trade_id, uploaded_by, file_type, object_key, is_external_link
ON public.trade_files
FOR EACH ROW
EXECUTE FUNCTION public.enforce_trade_media_quota();

DROP TRIGGER IF EXISTS c_enforce_trade_media_quota ON public.trade_messages;
CREATE TRIGGER c_enforce_trade_media_quota
BEFORE INSERT OR UPDATE OF trade_id, sender_id, media_type, media_url
ON public.trade_messages
FOR EACH ROW
EXECUTE FUNCTION public.enforce_trade_media_quota();

DO $postconditions$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.trade_files'::regclass
      AND tgname = 'c_enforce_trade_media_quota'
      AND NOT tgisinternal
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.trade_messages'::regclass
      AND tgname = 'c_enforce_trade_media_quota'
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'Atomic trade media quota triggers were not installed on both attachment representations';
  END IF;
END;
$postconditions$;

COMMIT;
