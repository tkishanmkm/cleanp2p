-- Enforce the first-login legal and identity gate inside exposed user RPCs.
-- Middleware remains the UX gate; these checks prevent direct PostgREST RPC bypass.
BEGIN;

CREATE OR REPLACE FUNCTION public.is_first_login_ready(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.profiles AS p
     WHERE p.id = p_user_id
       AND p.onboarding_completed IS TRUE
       AND COALESCE(p.dob, p.date_of_birth) IS NOT NULL
       AND pg_catalog.length(pg_catalog.btrim(COALESCE(p.security_question, ''))) >= 5
       AND p.terms_accepted_at IS NOT NULL
       AND p.terms_accepted_version = '2026-09-09'
       AND p.privacy_policy_accepted_at IS NOT NULL
       AND p.privacy_policy_accepted_version = '2026-09-09'
  );
$function$;
ALTER FUNCTION public.is_first_login_ready(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.is_first_login_ready(uuid)
  FROM PUBLIC, anon, authenticated, service_role, supabase_auth_admin;
GRANT EXECUTE ON FUNCTION public.is_first_login_ready(uuid) TO postgres;

DO $migration$
DECLARE
  v_definition text;
  v_anchor text;
  v_replacement text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.create_buy_ad_atomic(text,text,text,numeric,numeric,numeric,text,numeric,text[],integer,text,text,text,text[],text[],text[],integer,boolean,boolean)'::regprocedure
  ) INTO v_definition;
  v_anchor := '    IF NOT FOUND' || E'\n' ||
              '       OR pg_catalog.lower(COALESCE(v_profile.status, ' || quote_literal('') || ')) IS DISTINCT FROM ' || quote_literal('active');
  v_replacement := '    IF NOT FOUND' || E'\n' ||
                   '       OR NOT public.is_first_login_ready(v_actor)' || E'\n' ||
                   '       OR pg_catalog.lower(COALESCE(v_profile.status, ' || quote_literal('') || ')) IS DISTINCT FROM ' || quote_literal('active');
  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot find the expected account eligibility guard in create_buy_ad_atomic.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_functiondef(
    'public.initiate_trade_with_escrow(text,numeric,numeric,text,numeric,text,text,text,uuid)'::regprocedure
  ) INTO v_definition;
  v_anchor := '        v_effective_caller := p_caller_id;' || E'\n' ||
              '    END IF;' || E'\n' || E'\n' ||
              '    -- 1.1 Strict Idempotency Key Validation';
  v_replacement := '        v_effective_caller := p_caller_id;' || E'\n' ||
                   '    END IF;' || E'\n' || E'\n' ||
                   '    IF v_auth_uid IS NOT NULL AND NOT public.is_first_login_ready(v_effective_caller) THEN' || E'\n' ||
                   '        RAISE EXCEPTION ' || quote_literal('Complete first-time identity setup and accept the current legal documents before trading.') ||
                   ' USING ERRCODE = ' || quote_literal('42501') || ', DETAIL = ' || quote_literal('FIRST_LOGIN_CONSENT_REQUIRED') || ';' || E'\n' ||
                   '    END IF;' || E'\n' || E'\n' ||
                   '    -- 1.1 Strict Idempotency Key Validation';
  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot find the expected caller-resolution guard in initiate_trade_with_escrow.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_functiondef(
    'public.raise_trade_dispute(uuid,uuid,text)'::regprocedure
  ) INTO v_definition;
  v_anchor := '    -- Lock trade';
  v_replacement :=
    '    IF v_auth_uid IS NOT NULL AND NOT public.is_first_login_ready(v_caller_id) THEN' || E'\n' ||
    '        RAISE EXCEPTION ' || quote_literal('Complete first-time identity setup and accept the current legal documents before opening a dispute.') ||
    ' USING ERRCODE = ' || quote_literal('42501') || ', DETAIL = ' || quote_literal('FIRST_LOGIN_CONSENT_REQUIRED') || ';' || E'\n' ||
    '    END IF;' || E'\n' || E'\n' || v_anchor;
  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot find the expected trade lock anchor in raise_trade_dispute.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  EXECUTE v_definition;

  SELECT pg_catalog.pg_get_functiondef(
    'public.record_ad_offline_open_attempt(text,text)'::regprocedure
  ) INTO v_definition;
  v_anchor := '  IF NOT FOUND' || E'\n' ||
              '     OR COALESCE(v_buyer_is_banned, false)';
  v_replacement := '  IF NOT FOUND' || E'\n' ||
                   '     OR NOT public.is_first_login_ready(v_buyer_id)' || E'\n' ||
                   '     OR COALESCE(v_buyer_is_banned, false)';
  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot find the expected buyer eligibility anchor in record_ad_offline_open_attempt.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);
  EXECUTE v_definition;
END;
$migration$;

COMMIT;
