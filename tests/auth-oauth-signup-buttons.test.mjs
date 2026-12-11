import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const authForm = readFileSync(new URL("../src/components/auth/auth-form.tsx", import.meta.url), "utf8");

test("Google and Discord OAuth buttons render for signup and login", () => {
  assert.match(authForm, /t\('authPage\.continueGoogle'\)/);
  assert.match(authForm, /t\('authPage\.continueDiscord'\)/);
  assert.match(authForm, /handleOAuthSignIn\('google'\)/);
  assert.match(authForm, /handleOAuthSignIn\('discord'\)/);
  assert.doesNotMatch(authForm, /mode === 'login' && \(\s*<div className="space-y-2\.5 mb-5">/);
});

test("OAuth login and signup use the same provider redirect without pre-entered email or hCaptcha", () => {
  const start = authForm.indexOf("const handleOAuthSignIn = async");
  const end = authForm.indexOf("// Pure Supabase Email & Password Authentication", start);
  assert.ok(start >= 0 && end > start);
  const handler = authForm.slice(start, end);

  assert.match(handler, /signInWithOAuth\(\{\s*provider/);
  assert.doesNotMatch(handler, /captchaToken|authorize-oauth|cleanOAuthEmail|mode ===|acceptTerms/);
});

test("first-time OAuth users are gated by mandatory onboarding rather than signup-page CAPTCHA", () => {
  const callback = readFileSync(new URL("../src/app/auth/callback/route.ts", import.meta.url), "utf8");
  const onboarding = readFileSync(new URL("../src/components/onboarding-form.tsx", import.meta.url), "utf8");
  assert.match(callback, /postAuthNext\s*=\s*isOnboardingComplete\s*\?\s*next\s*:\s*'\/onboarding'/);
  assert.match(onboarding, /acceptedLegalDocuments/);
  assert.match(onboarding, /termsAccepted:\s*true/);
  assert.match(onboarding, /privacyPolicyAccepted:\s*true/);
});
