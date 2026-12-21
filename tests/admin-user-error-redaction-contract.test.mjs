import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const adminUserRoute = readFileSync('src/app/api/admin/users/[userId]/route.ts', 'utf8');
const balanceAdjustmentRoute = readFileSync('src/app/api/admin/users/[userId]/balance/route.ts', 'utf8');
const balanceAdjustmentService = readFileSync('src/lib/admin-balance-adjustment.ts', 'utf8');

test('admin user detail and action handlers log only safe exception labels', () => {
  assert.match(adminUserRoute, /safeErrorLabel/);
  assert.match(adminUserRoute, /USER_DETAILS\] Failed safely\./);
  assert.match(adminUserRoute, /USER_ACTION\] Failed safely\./);
  assert.doesNotMatch(adminUserRoute, /console\.error\([^\n]*,\s*err\s*\)/);
});

test('admin balance adjustment exposes only typed domain errors and the service masks database failures', () => {
  assert.match(balanceAdjustmentRoute, /error instanceof AdminBalanceAdjustmentError/);
  assert.match(balanceAdjustmentRoute, /error instanceof AdminBalanceAdjustmentError[\s\S]*error: error\.message, code: error\.code/);
  assert.doesNotMatch(balanceAdjustmentRoute, /error:\s*(?:rpcError|dbError)\.message/);
  assert.match(balanceAdjustmentService, /ADMIN_BALANCE_ADJUSTMENT_REJECTED/);
  assert.match(balanceAdjustmentService, /Balance adjustment was rejected\. Verify the wallet and ledger state before retrying\./);
  assert.doesNotMatch(balanceAdjustmentService, /throw new AdminBalanceAdjustmentError\(\s*error\.message/);
});
