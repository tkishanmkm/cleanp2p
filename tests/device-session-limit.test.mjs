import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync('supabase/migrations/20261202083008_exclude_expired_device_sessions.sql', 'utf8');
const revocationMigration = readFileSync('supabase/migrations/20261202082520_limit_user_device_sessions_to_three.sql', 'utf8');
const route = readFileSync('src/app/api/user/sessions/route.ts', 'utf8');
const settings = readFileSync('src/app/settings/page.tsx', 'utf8');
const authProvider = readFileSync('src/components/providers/auth-provider.tsx', 'utf8');

test('device session cap is enforced server-side using the authenticated user and JWT session', () => {
  assert.match(migration, /v_user_id uuid := auth\.uid\(\)/);
  assert.match(migration, /auth\.jwt\(\)\s*->>\s*'session_id'/);
  assert.match(migration, /row_number\(\) OVER/i);
  assert.match(migration, /session_rank > 3/);
  assert.match(migration, /not_after IS NULL OR not_after > now\(\)/);
  assert.match(migration, /refreshed_at AT TIME ZONE 'UTC'/);
  assert.match(migration, /DELETE FROM auth\.sessions/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.enforce_and_list_device_sessions\(\) TO authenticated/);
});

test('individual device revocation is scoped to the signed-in user and cannot revoke the current session', () => {
  assert.match(revocationMigration, /DELETE FROM auth\.sessions[\s\S]*?WHERE id = p_session_id[\s\S]*?AND user_id = v_user_id[\s\S]*?AND id <> v_current_session_id/);
  assert.match(route, /revoke_device_session/);
  assert.match(route, /SESSION_ID_PATTERN\.test\(sessionId\)/);
  assert.match(route, /data\?\.revoked !== true/);
});

test('login and initial-session restoration automatically enforce the three-device cap', () => {
  assert.match(authProvider, /event === 'SIGNED_IN' \|\| event === 'INITIAL_SESSION'/);
  assert.match(authProvider, /fetch\('\/api\/user\/sessions'/);
});

test('settings displays at most three real sessions and revokes a selected device individually', () => {
  assert.match(settings, /payload\.sessions\.slice\(0, 3\)/);
  assert.match(settings, /fetch\('\/api\/user\/sessions'/);
  assert.match(settings, /sessionId: sess\.id/);
  assert.match(settings, /settings\.deviceLastLogin/);
  assert.match(settings, /settings\.deviceLimitDescription/);
  assert.match(settings, /signOut\(\{ scope: 'local' \}\)/);
});
