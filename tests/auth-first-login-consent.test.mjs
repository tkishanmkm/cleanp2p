import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8');

test('first-login completion requires identity, security and both current legal versions', () => {
  const helper = read('src/lib/legal-versions.ts');
  assert.match(helper, /WAYONES_TERMS_VERSION\s*=\s*'2026-09-09'/);
  assert.match(helper, /WAYONES_PRIVACY_POLICY_VERSION\s*=\s*'2026-09-09'/);
  assert.match(helper, /onboarding_completed\s*!==\s*true/);
  assert.match(helper, /terms_accepted_version\s*===\s*WAYONES_TERMS_VERSION/);
  assert.match(helper, /privacy_policy_accepted_version\s*===\s*WAYONES_PRIVACY_POLICY_VERSION/);
  assert.match(helper, /security_question/);
  assert.doesNotMatch(helper, /security_answer_hash/);
  const hashedAnswerGate = read('supabase/migrations/20261130104451_auth_require_hashed_security_answer_first_login.sql');
  assert.match(hashedAnswerGate, /security_answer_hash/);
  assert.match(read('supabase/migrations/20261130104029_auth_gate_sensitive_rpc_until_first_login_setup.sql'), /is_first_login_ready/);
  assert.match(read('supabase/migrations/20261130104029_auth_gate_sensitive_rpc_until_first_login_setup.sql'), /initiate_trade_with_escrow/);
  assert.match(read('supabase/migrations/20261130104029_auth_gate_sensitive_rpc_until_first_login_setup.sql'), /create_buy_ad_atomic/);
  assert.match(read('supabase/migrations/20261130104029_auth_gate_sensitive_rpc_until_first_login_setup.sql'), /record_ad_offline_open_attempt/);
  assert.match(read('supabase/migrations/20261130104451_auth_require_hashed_security_answer_first_login.sql'), /security_answer_hash/);
});

test('email registration requires legal confirmation and OAuth uses a separate hCaptcha permit', () => {
  const authForm = read('src/components/auth/auth-form.tsx');
  const emailValidation = read('src/app/api/auth/validate-registration/route.ts');
  const oauthRoute = read('src/app/api/auth/authorize-oauth/route.ts');
  const migration = read('supabase/migrations/20261130102415_auth_first_login_legal_consent_oauth_permit.sql');

  assert.match(authForm, /termsAccepted:\s*acceptTerms/);
  assert.match(authForm, /privacyPolicyAccepted:\s*acceptTerms/);
  assert.match(authForm, /authorize-oauth/);
  assert.doesNotMatch(authForm, /Social sign-up is temporarily unavailable/);
  assert.match(emailValidation, /!termsAccepted || !privacyPolicyAccepted/);
  assert.match(emailValidation, /!termsAccepted \|\| !privacyPolicyAccepted/);
  assert.match(oauthRoute, /api\.hcaptcha\.com\/siteverify/);
  assert.match(oauthRoute, /issue_oauth_registration_permit/);
  assert.match(oauthRoute, /verifiedHostname !== requestHostname/);
  assert.match(migration, /OAUTH_REGISTRATION_CAPTCHA_REQUIRED/);
  assert.match(migration, /NEW\.email_confirmed_at IS NULL/);
  assert.match(read('supabase/migrations/20261130105244_auth_grant_own_legal_acceptance_metadata_read.sql'), /GRANT SELECT/);
});

test('both first-login forms show and require the Terms and Privacy checkbox', () => {
  const pageForm = read('src/components/onboarding-form.tsx');
  const modal = read('src/components/OnboardingModal.tsx');
  const completionRoute = read('src/app/api/auth/complete-profile/route.ts');

  for (const source of [pageForm, modal]) {
    assert.match(source, /acceptedLegalDocuments/);
    assert.match(source, /type="checkbox"/);
    assert.match(source, /href="\/terms"/);
    assert.match(source, /href="\/policy"/);
    assert.match(source, /termsAccepted:\s*true/);
    assert.match(source, /privacyPolicyAccepted:\s*true/);
  }
  assert.match(completionRoute, /termsAccepted !== true/);
  assert.match(completionRoute, /privacyPolicyAccepted !== true/);
  assert.match(completionRoute, /complete_first_login_profile/);
  assert.match(completionRoute, /First-login setup is already complete/);
  const replayMigration = read('supabase/migrations/20261130104954_auth_prevent_first_login_completion_replay.sql');
  assert.match(replayMigration, /FIRST_LOGIN_SETUP_ALREADY_COMPLETE/);
  assert.match(replayMigration, /DO NOTHING/);
  assert.doesNotMatch(completionRoute, /terms_accepted_at:\s*new Date/);
});

test('middleware and wallet provisioning fail closed until first-login legal acceptance is complete', () => {
  const middleware = read('src/middleware.ts');
  const provision = read('src/app/api/auth/provision-wallets/route.ts');
  const callback = read('src/app/auth/callback/route.ts');

  assert.match(middleware, /hasCompletedFirstLoginSetup\(accountState\)/);
  assert.match(middleware, /ONBOARDING_REQUIRED/);
  assert.match(middleware, /\/api\/auth\/complete-profile/);
  assert.match(provision, /hasCompletedFirstLoginSetup\(profile\)/);
  assert.match(provision, /ONBOARDING_REQUIRED/);
  assert.match(callback, /postAuthNext\s*=\s*isOnboardingComplete\s*\?\s*next\s*:\s*'\/onboarding'/);
  assert.match(callback, /if \(isOnboardingComplete\)\s*\{\s*try\s*\{/);
});
