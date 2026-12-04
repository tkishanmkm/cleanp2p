import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const route = readFileSync('src/app/api/workers/confirmations/route.ts', 'utf8');
test('confirmation worker GET is non-executing and explicitly POST-only', () => {
  const getHandler = routeBlock(route, 'GET');
  assert.match(getHandler, /status:\s*405/);
  assert.match(getHandler, /Allow:\s*'POST'/);
  assert.match(getHandler, /Cache-Control.*no-store/);
  assert.doesNotMatch(getHandler, /runConfirmationsWorker|isAuthorized/);
});
test('confirmation worker POST verifies HMAC authorization before approval and execution', () => {
  const postHandler = routeBlock(route, 'POST');
  const auth = postHandler.indexOf('await isAuthorized(req)');
  const approval = postHandler.indexOf('resolveWorkerFeatureFlags(process.env).depositConfirmations');
  const execution = postHandler.indexOf('await runConfirmationsWorker()');
  assert.ok(auth >= 0 && approval > auth && execution > approval);
  assert.doesNotMatch(postHandler, /req\.url|searchParams|query/);
  assert.match(route, /x-wayones-deposit-confirmation-timestamp/);
  assert.match(route, /x-wayones-deposit-confirmation-request-id/);
  assert.match(route, /x-wayones-deposit-confirmation-signature/);
  assert.match(route, /verify_deposit_confirmation_worker_signature/);
});
function routeBlock(source, method) {
  const start = source.indexOf(`export async function ${method}(`);
  assert.ok(start >= 0, `${method} handler must exist`);
  const next = source.indexOf('export async function ', start + 1);
  return source.slice(start, next < 0 ? source.length : next);
}