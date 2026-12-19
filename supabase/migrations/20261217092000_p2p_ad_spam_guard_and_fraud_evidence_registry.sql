-- WAYONES P2P Phase: Per-pair active ad limits (max 3), duplicate ad spam guard,
-- advertiser completion floor enforcement, and payment reference / receipt hash
-- reuse tracking.

BEGIN;

CREATE TABLE IF NOT EXISTS public.p2p_payment_reference_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_id uuid NOT NULL REFERENCES public.trades(id) ON DELETE CASCADE,
  submitter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  normalized_utr_hash text,
  proof_file_sha256 text,
  claimed_payer_name text,
  verified_counterparty_name text,
  payer_name_match_status text NOT NULL DEFAULT 'unverified' CHECK (
    payer_name_match_status IN ('matched', 'mismatch_flagged', 'unverified')
  ),
  duplicate_reference_detected boolean NOT NULL DEFAULT false,
  duplicate_receipt_detected boolean NOT NULL DEFAULT false,
  escalate_money_mule boolean NOT NULL DEFAULT false,
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_p2p_utr_claims_hash
  ON public.p2p_payment_reference_claims (normalized_utr_hash)
  WHERE normalized_utr_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_p2p_receipt_sha256
  ON public.p2p_payment_reference_claims (proof_file_sha256)
  WHERE proof_file_sha256 IS NOT NULL;

ALTER TABLE public.p2p_payment_reference_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.p2p_payment_reference_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.p2p_payment_reference_claims TO service_role;
CREATE POLICY p2p_utr_service_select ON public.p2p_payment_reference_claims FOR SELECT TO service_role USING (true);
CREATE POLICY p2p_utr_service_insert ON public.p2p_payment_reference_claims FOR INSERT TO service_role WITH CHECK (true);
CREATE POLICY p2p_utr_service_update ON public.p2p_payment_reference_claims FOR UPDATE TO service_role USING (true) WITH CHECK (true);
CREATE POLICY p2p_utr_no_delete ON public.p2p_payment_reference_claims FOR DELETE TO authenticated, service_role USING (false);

CREATE OR REPLACE FUNCTION public.enforce_p2p_ad_spam_and_pair_limits()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_cfg public.p2p_policy_config%ROWTYPE;
  v_max_pair integer := 3;
  v_max_total integer := 10;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_active boolean := (
    NOT COALESCE(NEW.is_deleted, false)
    AND pg_catalog.upper(COALESCE(NEW.status::text, '')) <> 'DELETED'
    AND (
      COALESCE(NEW.active, false)
      OR COALESCE(NEW.is_active, false)
      OR pg_catalog.upper(COALESCE(NEW.status::text, '')) IN ('ACTIVE', 'PUBLISHED')
    )
  );
  v_direction text;
  v_asset text;
  v_fiat text;
  v_pair_count integer := 0;
  v_total_count integer := 0;
  v_dup_exists boolean := false;
  v_has_restriction boolean := false;
  v_active_trades integer := 0;
  v_rep jsonb;
BEGIN
  IF NOT v_active OR NEW.user_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Skip spam block for system-level capacity restoration only if already validated.
  IF pg_catalog.current_setting('wayones.internal_ad_restore', true) = 'true' THEN
    RETURN NEW;
  END IF;

  PERFORM 1 FROM public.profiles WHERE id = NEW.user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Advertiser profile not found.' USING ERRCODE = '42501';
  END IF;

  IF to_regclass('public.p2p_policy_config') IS NOT NULL THEN
    SELECT * INTO v_cfg FROM public.p2p_policy_config WHERE id = 1;
    v_max_pair := COALESCE(v_cfg.max_active_ads_per_pair, 3);
    v_max_total := COALESCE(v_cfg.max_total_active_ads, 10);
  END IF;

  IF to_regprocedure('public.count_user_active_trades(uuid)') IS NOT NULL THEN
    v_active_trades := public.count_user_active_trades(NEW.user_id);
    IF v_active_trades >= COALESCE(v_cfg.max_active_trades, 3) THEN
      RAISE EXCEPTION 'Active trade limit reached (% / 3 active trades); cannot publish or activate ads.', v_active_trades
        USING ERRCODE = 'P0001', DETAIL = 'ACTIVE_TRADE_LIMIT_REACHED';
    END IF;
  END IF;

  IF to_regclass('public.p2p_user_restrictions') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.p2p_user_restrictions r
      WHERE r.user_id = NEW.user_id
        AND r.status = 'active'
        AND (r.expires_at IS NULL OR r.expires_at > v_now)
        AND r.scope IN ('all_p2p', 'ads_only', 'sell_only')
    ) INTO v_has_restriction;

    IF v_has_restriction THEN
      RAISE EXCEPTION 'Account has an active P2P advertiser cooldown or restriction.'
        USING ERRCODE = '42501', DETAIL = 'P2P_ADVERTISER_RESTRICTED';
    END IF;
  END IF;

  IF to_regprocedure('public.compute_user_p2p_30d_reputation(uuid)') IS NOT NULL THEN
    v_rep := public.compute_user_p2p_30d_reputation(NEW.user_id);
    IF COALESCE((v_rep ->> 'meets_advertiser_floor')::boolean, true) = false THEN
      RAISE EXCEPTION '30-day completion rate (%) is below the 80%% minimum threshold after 5 valid orders.',
        v_rep ->> 'completion_rate'
        USING ERRCODE = '42501', DETAIL = 'ADVERTISER_COMPLETION_FLOOR_UNMET';
    END IF;
  END IF;

  v_direction := pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.ad_type::text, NEW.type::text, 'BUY')));
  v_asset := pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.asset_symbol::text, NEW.crypto_currency::text, NEW.coin::text, 'USDT')));
  v_fiat := pg_catalog.upper(pg_catalog.btrim(COALESCE(NEW.fiat_symbol::text, NEW.fiat_currency::text, 'USD')));

  SELECT COUNT(*)::integer INTO v_total_count
  FROM public.p2p_ads p
  WHERE p.user_id = NEW.user_id
    AND p.id IS DISTINCT FROM NEW.id
    AND NOT COALESCE(p.is_deleted, false)
    AND pg_catalog.upper(COALESCE(p.status::text, '')) <> 'DELETED'
    AND (COALESCE(p.active, false) OR COALESCE(p.is_active, false) OR pg_catalog.upper(COALESCE(p.status::text, '')) IN ('ACTIVE', 'PUBLISHED'));

  IF v_total_count >= v_max_total THEN
    RAISE EXCEPTION 'Maximum of % active advertisements reached.', v_max_total
      USING ERRCODE = 'P0001', DETAIL = 'USER_AD_LIMIT_REACHED';
  END IF;

  SELECT COUNT(*)::integer INTO v_pair_count
  FROM public.p2p_ads p
  WHERE p.user_id = NEW.user_id
    AND p.id IS DISTINCT FROM NEW.id
    AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.ad_type::text, p.type::text, 'BUY'))) = v_direction
    AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.asset_symbol::text, p.crypto_currency::text, p.coin::text, 'USDT'))) = v_asset
    AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.fiat_symbol::text, p.fiat_currency::text, 'USD'))) = v_fiat
    AND NOT COALESCE(p.is_deleted, false)
    AND pg_catalog.upper(COALESCE(p.status::text, '')) <> 'DELETED'
    AND (COALESCE(p.active, false) OR COALESCE(p.is_active, false) OR pg_catalog.upper(COALESCE(p.status::text, '')) IN ('ACTIVE', 'PUBLISHED'));

  IF v_pair_count >= v_max_pair THEN
    RAISE EXCEPTION 'Maximum of % active % %/% advertisements per user reached.', v_max_pair, v_direction, v_asset, v_fiat
      USING ERRCODE = 'P0001', DETAIL = 'USER_PAIR_AD_LIMIT_REACHED';
  END IF;

  -- Reject duplicate active advertisements with identical price/margin & limits for the same pair.
  SELECT EXISTS (
    SELECT 1
    FROM public.p2p_ads p
    WHERE p.user_id = NEW.user_id
      AND p.id IS DISTINCT FROM NEW.id
      AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.ad_type::text, p.type::text, 'BUY'))) = v_direction
      AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.asset_symbol::text, p.crypto_currency::text, p.coin::text, 'USDT'))) = v_asset
      AND pg_catalog.upper(pg_catalog.btrim(COALESCE(p.fiat_symbol::text, p.fiat_currency::text, 'USD'))) = v_fiat
      AND p.price IS NOT DISTINCT FROM NEW.price
      AND p.min_limit IS NOT DISTINCT FROM NEW.min_limit
      AND p.max_limit IS NOT DISTINCT FROM NEW.max_limit
      AND NOT COALESCE(p.is_deleted, false)
      AND pg_catalog.upper(COALESCE(p.status::text, '')) <> 'DELETED'
      AND (COALESCE(p.active, false) OR COALESCE(p.is_active, false) OR pg_catalog.upper(COALESCE(p.status::text, '')) IN ('ACTIVE', 'PUBLISHED'))
  ) INTO v_dup_exists;

  IF v_dup_exists THEN
    RAISE EXCEPTION 'Duplicate active advertisement with identical asset/fiat pair, price, and limits is prohibited.'
      USING ERRCODE = 'P0001', DETAIL = 'DUPLICATE_ADVERTISEMENT_DETECTED';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.enforce_p2p_ad_spam_and_pair_limits() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_enforce_p2p_ad_spam_and_pair_limits ON public.p2p_ads;
CREATE TRIGGER trg_enforce_p2p_ad_spam_and_pair_limits
BEFORE INSERT OR UPDATE ON public.p2p_ads
FOR EACH ROW
EXECUTE FUNCTION public.enforce_p2p_ad_spam_and_pair_limits();

COMMIT;


CREATE OR REPLACE FUNCTION public.record_p2p_payment_proof_claim(
  p_trade_id uuid,
  p_submitter_id uuid,
  p_normalized_utr_hash text,
  p_proof_file_sha256 text,
  p_claimed_payer_name text,
  p_verified_counterparty_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_role text := COALESCE(auth.role(), pg_catalog.current_setting('role', true), '');
  v_dup_utr boolean := false;
  v_dup_receipt boolean := false;
  v_mismatch boolean := false;
  v_claimed text := pg_catalog.lower(pg_catalog.regexp_replace(COALESCE(p_claimed_payer_name, ''), '\s+', ' ', 'g'));
  v_verified text := pg_catalog.lower(pg_catalog.regexp_replace(COALESCE(p_verified_counterparty_name, ''), '\s+', ' ', 'g'));
  v_match_status text := 'unverified';
  v_claim_id uuid;
BEGIN
  IF v_role <> 'service_role' THEN
    RAISE EXCEPTION 'Trusted service execution required.' USING ERRCODE = '42501';
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_normalized_utr_hash, '')), '') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.p2p_payment_reference_claims c
      WHERE c.normalized_utr_hash = p_normalized_utr_hash
        AND c.trade_id <> p_trade_id
    ) INTO v_dup_utr;
  END IF;

  IF NULLIF(pg_catalog.btrim(COALESCE(p_proof_file_sha256, '')), '') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.p2p_payment_reference_claims c
      WHERE c.proof_file_sha256 = p_proof_file_sha256
        AND c.trade_id <> p_trade_id
    ) INTO v_dup_receipt;
  END IF;

  IF pg_catalog.btrim(v_claimed) <> '' AND pg_catalog.btrim(v_verified) <> '' THEN
    IF pg_catalog.btrim(v_claimed) = pg_catalog.btrim(v_verified) THEN
      v_match_status := 'matched';
    ELSE
      v_match_status := 'mismatch_flagged';
      v_mismatch := true;
    END IF;
  END IF;

  INSERT INTO public.p2p_payment_reference_claims (
    trade_id, submitter_id, normalized_utr_hash, proof_file_sha256,
    claimed_payer_name, verified_counterparty_name, payer_name_match_status,
    duplicate_reference_detected, duplicate_receipt_detected, escalate_money_mule
  ) VALUES (
    p_trade_id, p_submitter_id, NULLIF(pg_catalog.btrim(COALESCE(p_normalized_utr_hash, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_proof_file_sha256, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_claimed_payer_name, '')), ''),
    NULLIF(pg_catalog.btrim(COALESCE(p_verified_counterparty_name, '')), ''),
    v_match_status, v_dup_utr, v_dup_receipt, (v_dup_utr OR v_dup_receipt OR v_mismatch)
  )
  RETURNING id INTO v_claim_id;

  RETURN pg_catalog.jsonb_build_object(
    'claim_id', v_claim_id,
    'duplicate_reference_detected', v_dup_utr,
    'duplicate_receipt_detected', v_dup_receipt,
    'payer_name_match_status', v_match_status,
    'escalate_manual_review', (v_dup_utr OR v_dup_receipt OR v_mismatch)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.record_p2p_payment_proof_claim(uuid, uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_p2p_payment_proof_claim(uuid, uuid, text, text, text, text) TO service_role;
