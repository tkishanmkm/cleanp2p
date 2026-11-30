DO $migration$
DECLARE
  v_definition text;
  v_anchor text;
  v_replacement text;
BEGIN
  SELECT pg_catalog.pg_get_functiondef(
    'public.complete_first_login_profile(uuid,text,date,text,text,text,text,text,text)'::regprocedure
  ) INTO v_definition;

  v_anchor := '  IF NOT FOUND THEN' || E'\n' ||
              '    RAISE EXCEPTION ' || quote_literal('The authenticated user profile is unavailable.') || E'\n' ||
              '      USING ERRCODE = ' || quote_literal('P0002') || ';' || E'\n' ||
              '  END IF;';

  v_replacement := v_anchor || E'\n\n' ||
    '  IF v_profile.onboarding_completed IS TRUE' || E'\n' ||
    '     AND v_profile.security_answer_hash IS NOT NULL' || E'\n' ||
    '     AND pg_catalog.length(pg_catalog.btrim(v_profile.security_answer_hash)) BETWEEN 20 AND 2048' || E'\n' ||
    '     AND v_profile.terms_accepted_at IS NOT NULL' || E'\n' ||
    '     AND v_profile.terms_accepted_version = ' || quote_literal('2026-09-09') || E'\n' ||
    '     AND v_profile.privacy_policy_accepted_at IS NOT NULL' || E'\n' ||
    '     AND v_profile.privacy_policy_accepted_version = ' || quote_literal('2026-09-09') || ' THEN' || E'\n' ||
    '    RAISE EXCEPTION ' || quote_literal('First-login setup is already complete for the current Terms and Privacy Notice.') ||
    E'\n' || '      USING ERRCODE = ' || quote_literal('42501') || ', DETAIL = ' || quote_literal('FIRST_LOGIN_SETUP_ALREADY_COMPLETE') || ';' || E'\n' ||
    '  END IF;';

  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot locate the locked-profile existence check in complete_first_login_profile.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);

  v_anchor := '  ON CONFLICT (user_id, terms_version, privacy_policy_version)' || E'\n' ||
              '  DO UPDATE SET' || E'\n' ||
              '    auth_provider = EXCLUDED.auth_provider,' || E'\n' ||
              '    accepted_at = EXCLUDED.accepted_at;';
  v_replacement := '  ON CONFLICT (user_id, terms_version, privacy_policy_version) DO NOTHING;';

  IF pg_catalog.strpos(v_definition, v_anchor) = 0 THEN
    RAISE EXCEPTION 'Cannot locate legal acceptance conflict handling in complete_first_login_profile.';
  END IF;
  v_definition := pg_catalog.replace(v_definition, v_anchor, v_replacement);

  EXECUTE v_definition;
END;
$migration$;
