import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const migration = read('../supabase/migrations/20261201153515_allow_oauth_verified_claim_before_auth_confirmation.sql');

test('OAuth registration accepts provider-verified email claims before email_confirmed_at is set', () => {
  assert.match(migration, /NEW\.raw_user_meta_data\s*->>\s*'email_verified'/);
  assert.match(migration, /NEW\.raw_user_meta_data\s*->>\s*'verified'/);
  assert.match(migration, /NEW\.email_confirmed_at IS NULL/);
  assert.match(migration, /NOT IN \('true', '1'\)/);
  assert.match(migration, /v_email = ''/);
});

test('migration refuses source drift and replaces only the existing OAuth email guard', () => {
  assert.match(migration, /pg_get_functiondef/);
  assert.match(migration, /expected exactly one original email-confirmation check/);
  assert.ok(migration.includes('EXECUTE pg_catalog.replace(v_definition, v_old_condition, v_new_condition)'));
});

test('the auth form no longer contains the removed hCaptcha explanation and uses matching blue account links', () => {
  const auth = read('../src/components/auth/auth-form.tsx');
  assert.ok(auth.includes("t('authPage.securityVerification')"));
  assert.doesNotMatch(auth, /Security Verification \(Email Authentication Only\)/);
  assert.doesNotMatch(auth, /Google and Discord sign-in do not require this challenge\./);
  const footer = auth.slice(auth.indexOf('{/* Footer Mode Switch */}'));
  assert.equal((footer.match(/text-blue-600 dark:text-blue-400 hover:underline font-medium/g) || []).length, 2);
  assert.doesNotMatch(footer, /text-primary|text-amber-/);
});
