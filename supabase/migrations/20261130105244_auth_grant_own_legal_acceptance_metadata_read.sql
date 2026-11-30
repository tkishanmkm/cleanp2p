GRANT SELECT (
  terms_accepted_version,
  privacy_policy_accepted_at,
  privacy_policy_accepted_version
) ON TABLE public.profiles TO authenticated;
