-- Preserve trade_files compatibility with both canonical trades and legacy p2p_trades.
-- The previous FK only referenced p2p_trades, so canonical trades could not attach receipts/evidence.
BEGIN;

ALTER TABLE public.trade_files
  DROP CONSTRAINT IF EXISTS trade_files_trade_id_fkey;

CREATE OR REPLACE FUNCTION public.enforce_trade_files_parent_exists()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  PERFORM 1 FROM public.trades WHERE id = NEW.trade_id FOR KEY SHARE;
  IF NOT FOUND THEN
    PERFORM 1 FROM public.p2p_trades WHERE id = NEW.trade_id FOR KEY SHARE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Trade file parent must exist in trades or p2p_trades.'
      USING ERRCODE = '23503', DETAIL = 'TRADE_FILE_PARENT_NOT_FOUND';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cascade_trade_file_parent_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.trades WHERE id = OLD.id)
     AND NOT EXISTS (SELECT 1 FROM public.p2p_trades WHERE id = OLD.id) THEN
    DELETE FROM public.trade_files WHERE trade_id = OLD.id;
  END IF;
  RETURN OLD;
END;
$function$;

ALTER FUNCTION public.enforce_trade_files_parent_exists() OWNER TO postgres;
ALTER FUNCTION public.cascade_trade_file_parent_delete() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.enforce_trade_files_parent_exists() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.cascade_trade_file_parent_delete() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_trade_files_parent_exists ON public.trade_files;
CREATE TRIGGER trg_trade_files_parent_exists
BEFORE INSERT OR UPDATE OF trade_id ON public.trade_files
FOR EACH ROW EXECUTE FUNCTION public.enforce_trade_files_parent_exists();

DROP TRIGGER IF EXISTS trg_trade_files_cascade_from_trades ON public.trades;
CREATE TRIGGER trg_trade_files_cascade_from_trades
AFTER DELETE ON public.trades
FOR EACH ROW EXECUTE FUNCTION public.cascade_trade_file_parent_delete();

DROP TRIGGER IF EXISTS trg_trade_files_cascade_from_p2p_trades ON public.p2p_trades;
CREATE TRIGGER trg_trade_files_cascade_from_p2p_trades
AFTER DELETE ON public.p2p_trades
FOR EACH ROW EXECUTE FUNCTION public.cascade_trade_file_parent_delete();

CREATE INDEX IF NOT EXISTS idx_trade_files_trade_id
  ON public.trade_files (trade_id);

COMMIT;
