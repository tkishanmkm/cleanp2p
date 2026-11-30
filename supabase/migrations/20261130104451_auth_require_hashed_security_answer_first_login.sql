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
       AND p.security_answer_hash IS NOT NULL
       AND pg_catalog.length(pg_catalog.btrim(p.security_answer_hash)) BETWEEN 20 AND 2048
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
