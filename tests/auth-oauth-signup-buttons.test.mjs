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

test("OAuth signup keeps the email, hCaptcha, and legal-consent gates", () => {
  assert.match(authForm, /if \(!cleanOAuthEmail\)/);
  assert.match(authForm, /if \(!captchaToken\)/);
  assert.match(authForm, /if \(mode === 'signup' && !acceptTerms\)/);
  assert.match(authForm, /signInWithOAuth\(\{\s*provider/);
});
