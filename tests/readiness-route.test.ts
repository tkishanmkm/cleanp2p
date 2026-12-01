import test from 'node:test';
import assert from 'node:assert/strict';
import { GET } from '../src/app/api/ready/route';
import { isRuntimeConfigurationReady, inspectRuntimeConfiguration } from '../src/lib/health/readiness';

const validEnvironment = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://example-project.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-anon-key-with-more-than-twenty-characters',
  SUPABASE_SERVICE_ROLE_KEY: 'private-service-role-key-with-more-than-twenty-characters',
};

test('configuration readiness requires an HTTPS Supabase URL and distinct anon/service keys', () => {
  assert.equal(isRuntimeConfigurationReady(validEnvironment), true);
  assert.equal(isRuntimeConfigurationReady({
    ...validEnvironment,
    SUPABASE_SERVICE_ROLE_KEY: validEnvironment.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  }), false);
  assert.equal(isRuntimeConfigurationReady({
    ...validEnvironment,
    NEXT_PUBLIC_SUPABASE_URL: 'http://example-project.supabase.co',
  }), false);
});

test('configuration readiness fails closed for missing and placeholder credentials', () => {
  assert.equal(isRuntimeConfigurationReady({
    ...validEnvironment,
    SUPABASE_SERVICE_ROLE_KEY: undefined,
  }), false);
  assert.equal(isRuntimeConfigurationReady({
    ...validEnvironment,
    SUPABASE_SERVICE_ROLE_KEY: 'placeholder-key',
  }), false);
  assert.equal(isRuntimeConfigurationReady({
    ...validEnvironment,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
  }), false);
});

test('readiness HTTP response never returns secret values', async () => {
  const names = [
    'NEXT_PUBLIC_SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'SUPABASE_ANON_KEY',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
  ] as const;
  const original = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of names) delete process.env[name];
    Object.assign(process.env, validEnvironment);
    const response = await GET();
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(body, { status: 'ready' });
    assert.doesNotMatch(JSON.stringify(body), /private-service-role-key|public-anon-key/);

    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const notReady = await GET();
    assert.equal(notReady.status, 503);
    assert.deepEqual(await notReady.json(), { status: 'not_ready' });
  } finally {
    for (const name of names) {
      const value = original.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('runtime diagnostics return only missing or invalid variable names', () => {
  const missing = inspectRuntimeConfiguration({});
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.missingVariables, [
    'NEXT_PUBLIC_SUPABASE_URL or SUPABASE_URL',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY or SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]);
  assert.deepEqual(missing.invalidVariables, []);

  const invalid = inspectRuntimeConfiguration({
    ...validEnvironment,
    SUPABASE_SERVICE_ROLE_KEY: validEnvironment.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  });
  assert.equal(invalid.ready, false);
  assert.deepEqual(invalid.invalidVariables, [
    'SUPABASE_SERVICE_ROLE_KEY (must differ from anon key)',
  ]);
  assert.doesNotMatch(JSON.stringify({ missing, invalid }), /public-anon-key|private-service-role-key/);
});
