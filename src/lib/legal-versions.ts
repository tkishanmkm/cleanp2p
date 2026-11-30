export const WAYONES_TERMS_VERSION = '2026-09-09';
export const WAYONES_PRIVACY_POLICY_VERSION = '2026-09-09';

type FirstLoginProfile = {
  onboarding_completed?: unknown;
  dob?: unknown;
  date_of_birth?: unknown;
  security_question?: unknown;
  terms_accepted_at?: unknown;
  terms_accepted_version?: unknown;
  privacy_policy_accepted_at?: unknown;
  privacy_policy_accepted_version?: unknown;
};

export function hasCompletedFirstLoginSetup(
  profile: FirstLoginProfile | null | undefined
): boolean {
  if (!profile || profile.onboarding_completed !== true) return false;

  const hasDateOfBirth = Boolean(profile.dob || profile.date_of_birth);
  const hasSecurityQuestion =
    typeof profile.security_question === 'string' &&
    profile.security_question.trim().length >= 5;
  return Boolean(
    hasDateOfBirth &&
    hasSecurityQuestion &&
    profile.terms_accepted_at &&
    profile.terms_accepted_version === WAYONES_TERMS_VERSION &&
    profile.privacy_policy_accepted_at &&
    profile.privacy_policy_accepted_version === WAYONES_PRIVACY_POLICY_VERSION
  );
}
