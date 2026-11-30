import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const route = readFileSync('src/app/api/auth/validate-registration/route.ts', 'utf8');
const form = readFileSync('src/components/auth/auth-form.tsx', 'utf8');
const recovery = readFileSync('src/app/api/auth/forgot-password/route.ts', 'utf8');

test('registration uses Supabase Auth CAPTCHA once and does not spend the token through siteverify first', () => {
  assert.match(route, /SUPABASE_AUTH_CAPTCHA_ENABLED/);
  assert.match(route, /captchaToken\.length < 10/);
  assert.match(route, /captchaToken\.length > 4096/);
  assert.doesNotMatch(route, /api\.hcaptcha\.com\/siteverify/);
  assert.match(form, /captchaToken:\s*captchaToken/);
  assert.match(form, /registration_proof:\s*registrationProof/);
});

test('password recovery passes its one-time CAPTCHA token to Supabase Auth exactly once', () => {
  assert.doesNotMatch(recovery, /api\.hcaptcha\.com\/siteverify/);
  assert.match(recovery, /resetPasswordForEmail\(targetEmail,\s*\{[\s\S]*captchaToken:\s*captchaToken\.trim\(\)/);
  assert.match(recovery, /SUPABASE_AUTH_CAPTCHA_ENABLED/);
});

test('unauthenticated registration validation never trusts a supplied userId or mutates another profile', () => {
  assert.doesNotMatch(route, /body\??\.userId|const \{[^}]*userId[^}]*\} = body/);
  assert.doesNotMatch(route, /\.from\('profiles'\)\s*\.update\(/);
  assert.doesNotMatch(route, /DUPLICATE_IDENTITY_SUSPENDED|suspension_reason|is_suspended:\s*true/);
});

test('registration identity lookup is narrow, exact-name and DOB scoped, and does not expose matched account data', () => {
  assert.match(route, /\.select\('id'\)[\s\S]*?\.ilike\('full_name', cleanName\)[\s\S]*?\.or\(.*dob\.eq\.[\s\S]*?\.limit\(1\)/);
  assert.match(route, /code: 'IDENTITY_CHECK_FAILED'/);
  assert.doesNotMatch(route, /matched_user_id|attempted_dob|attempted_name|duplicateUser\.id/);
});

test('registration validation rejects malformed dates of birth instead of skipping the age check', () => {
  assert.match(route, /!\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(dob\)/);
  assert.match(route, /birthDate\.toISOString\(\)\.slice\(0, 10\) !== dob/);
});

test('email login fails closed when profile or account-security state cannot be read', () => {
  assert.match(form, /error: profileError/);
  assert.match(form, /if \(profileError \|\| !profile\)[\s\S]*?auth\.signOut\(\)/);
  assert.match(form, /is_on_hold, is_emergency_frozen, is_minor_restricted/);
  assert.match(form, /two_factor_enabled/);
  assert.match(form, /if \(data\.session\)/);
  assert.doesNotMatch(form, /if \(data\.session \|\| data\.user\)/);
});

test('signup relies on the database-created profile instead of an RLS-blocked browser update', () => {
  assert.match(form, /public\.handle_new_user\(\) creates the canonical profile/);
  assert.doesNotMatch(form, /\.from\('profiles'\)\s*\.update\(\{\s*full_name: name\.trim\(\)/);
});
