import test from 'node:test';
import assert from 'node:assert/strict';
import { assessFinancialTestEnvironment } from '../scripts/financial-test-gate.mjs';

const complete = {
  PAXONES_TEST_SUPABASE_URL: 'https://disposable-project.supabase.co',
  PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY: 'test-only-service-key-do-not-use-in-production',
  PAXONES_TEST_DB_ALLOW_MUTATIONS: '1',
};

test('financial integration gate reports missing variable names only', () => {
  const result = assessFinancialTestEnvironment({});
  assert.equal(result.ready, false);
  assert.deepEqual(result.missing, [
    'PAXONES_TEST_SUPABASE_URL',
    'PAXONES_TEST_SUPABASE_SERVICE_ROLE_KEY',
    'PAXONES_TEST_DB_ALLOW_MUTATIONS',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /test-only-service-key/);
});

test('financial integration gate accepts a separate HTTPS disposable project', () => {
  assert.deepEqual(assessFinancialTestEnvironment(complete), { ready: true, missing: [] });
});

test('financial integration gate refuses production, HTTP, and missing mutation opt-in', () => {
  assert.equal(assessFinancialTestEnvironment({ ...complete, PAXONES_TEST_SUPABASE_URL: 'https://eaiwgfxoiwxepinvcykg.supabase.co' }).ready, false);
  assert.equal(assessFinancialTestEnvironment({ ...complete, PAXONES_TEST_SUPABASE_URL: 'http://disposable-project.supabase.co' }).ready, false);
  assert.equal(assessFinancialTestEnvironment({ ...complete, PAXONES_TEST_DB_ALLOW_MUTATIONS: 'true' }).ready, false);
});
