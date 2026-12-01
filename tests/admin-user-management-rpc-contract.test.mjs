import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const route = readFileSync('src/app/api/admin/users/[userId]/route.ts', 'utf8');

test('user status and role actions call the live authorized RPC contracts', () => {
  assert.match(route, /rpc\("admin_update_user_status_secure"/);
  assert.match(route, /p_admin_id: adminId,[\s\S]{0,180}p_target_user_id: userId,[\s\S]{0,180}p_status: targetStatus/);
  assert.match(route, /rpc\("admin_update_user_role"/);
  assert.doesNotMatch(route, /admin_update_user_status_authorized|admin_update_user_role_authorized/);
});

test('KYC and withdrawal controls share the audited live user-control RPC contract', () => {
  assert.equal((route.match(/rpc\(\s*"admin_update_user_control"/g) || []).length, 2);
  assert.match(route, /p_action: action,[\s\S]{0,260}p_reason:/);
  assert.match(route, /p_action: "toggle_withdrawal",[\s\S]{0,220}p_locked: lock/);
  assert.match(route, /kycResult\.action !== action/);
  assert.match(route, /lockResult\.action !== "toggle_withdrawal" \|\| lockResult\.locked !== lock/);
  assert.doesNotMatch(route, /admin_update_user_kyc_authorized|admin_set_user_withdrawal_lock_authorized/);
});
