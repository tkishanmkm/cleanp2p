import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/admin/users/[userId]/route.ts', 'utf8');
const roleActions = readFileSync('src/app/adminnarayan/users/actions.ts', 'utf8');
const migration = readFileSync('supabase/migrations/20261108041000_restore_admin_user_action_contracts.sql', 'utf8');

test('admin user role API calls the live actor-bound service-role-only RPC', () => {
  assert.match(route, /getSupabaseAdminClient/);
  assert.match(route, /rpc\("admin_update_user_role_authorized"/);
  assert.match(route, /p_admin_id: adminId,[\s\S]{0,140}p_admin_email: auth\.adminEmail \?\? null,[\s\S]{0,140}p_target_user_id: userId,[\s\S]{0,140}p_new_role: newRole/);
  assert.doesNotMatch(route, /rpc\("admin_update_user_role"/);
});

test('admin user server action calls the same authorized RPC using verified actor identity', () => {
  assert.match(roleActions, /createAdminClient/);
  assert.match(roleActions, /verifyServerAdmin/);
  assert.match(roleActions, /rpc\("admin_update_user_role_authorized"/);
  assert.match(roleActions, /p_admin_id: auth\.adminId,[\s\S]{0,140}p_admin_email: auth\.adminEmail \?\? null,[\s\S]{0,140}p_target_user_id: userId,[\s\S]{0,140}p_new_role: newRole/);
  assert.doesNotMatch(roleActions, /rpc\("admin_update_user_role"/);
});

test('authorized database RPC validates a full active actor, canonical email, target and final-admin invariant', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.admin_update_user_role_authorized\([\s\S]{0,180}p_admin_email TEXT[\s\S]{0,120}p_target_user_id UUID[\s\S]{0,100}p_new_role TEXT/);
  assert.match(migration, /COALESCE\(auth\.role\(\), ''\) <> 'service_role'/);
  assert.match(migration, /public\.is_active_full_admin_actor\(p_admin_id\)/);
  assert.match(migration, /LOWER\(v_actor_email\) <> LOWER\(v_supplied_email\)/);
  assert.match(migration, /v_other_active_admins<1/);
  assert.match(migration, /UPDATE_USER_ROLE/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.admin_update_user_role_authorized\(uuid,text,uuid,text\) TO service_role,postgres/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.admin_update_user_role\(uuid,uuid,text\) FROM PUBLIC,anon,authenticated,service_role,supabase_auth_admin/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.admin_update_user_role\(uuid,uuid,text\) TO postgres/);
});
