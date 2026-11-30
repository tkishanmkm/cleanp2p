import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const authForm = readFileSync(new URL("../src/components/auth/auth-form.tsx", import.meta.url), "utf8");

test("Google and Discord OAuth buttons render for signup and login", () => {
  assert.match(authForm, /Continue with Google/);
  assert.match(authForm, /Continue with Discord/);
  assert.match(authForm, /handleOAuthSignIn\('google'\)/);
  assert.match(authForm, /handleOAuthSignIn\('discord'\)/);
  assert.doesNotMatch(authForm, /mode === 'login' && \(\s*<div className="space-y-2\.5 mb-5">/);
});

test("existing-account OAuth login does not require pre-entering the provider email", () => {
  assert.match(authForm, /if \(mode === 'signup' && !cleanOAuthEmail\)/);
  assert.match(authForm, /if \(!captchaToken\)/);
  assert.match(authForm, /if \(mode === 'signup'\) \{\s*const authorizeResponse = await fetch\('\/api\/auth\/authorize-oauth'/);
  assert.match(authForm, /signInWithOAuth\(\{\s*provider/);
});

test("OAuth signup keeps its email-bound hCaptcha permit and legal-consent gates", () => {
  assert.match(authForm, /if \(mode === 'signup' && !acceptTerms\)/);
  assert.match(authForm, /body: JSON\.stringify\(\{ email: cleanOAuthEmail, captchaToken \}\)/);
});
