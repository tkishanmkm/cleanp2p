import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Module from 'node:module';
import test from 'node:test';

const originalLoad = (Module as any)._load;
(Module as any)._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'server-only') return {};
  return originalLoad.call(this, request, parent, isMain);
};

let helperPromise: Promise<{
  checkPasswordWithPwnedPasswords: typeof import('../src/lib/security/password-breach').checkPasswordWithPwnedPasswords;
  PasswordBreachLookupUnavailableError: typeof import('../src/lib/security/password-breach').PasswordBreachLookupUnavailableError;
}> | null = null;

async function loadHelper() {
  if (!helperPromise) {
    helperPromise = import('../src/lib/security/password-breach');
  }
  return helperPromise;
}

const password = 'correct horse battery staple';
const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
const prefix = digest.slice(0, 5);
const suffix = digest.slice(5);

test('HIBP range request sends only five SHA-1 prefix characters and requests padded results', async () => {
  const { checkPasswordWithPwnedPasswords } = await loadHelper();
  let capturedUrl = '';
  let capturedHeaders: Headers | null = null;

  const result = await checkPasswordWithPwnedPasswords(password, async (input, init) => {
    capturedUrl = String(input);
    capturedHeaders = new Headers(init?.headers);
    return new Response(
      `${'A'.repeat(35)}:0\r\n${suffix}:0\r\n`,
      { status: 200, headers: { 'Content-Type': 'text/plain' } },
    );
  });

  assert.equal(capturedUrl, `https://api.pwnedpasswords.com/range/${prefix}`);
  assert.equal(capturedUrl.includes(digest), false);
  assert.equal(capturedUrl.includes(password), false);
  assert.equal(capturedHeaders?.get('Add-Padding'), 'true');
  assert.equal(capturedHeaders?.get('User-Agent'), 'CleanP2P-WayOnes-Password-Security');
  assert.deepEqual(result, { compromised: false, occurrences: 0 });
});

test('HIBP positive match detects only non-zero breach counts and ignores synthetic padding rows', async () => {
  const { checkPasswordWithPwnedPasswords } = await loadHelper();
  const result = await checkPasswordWithPwnedPasswords(password, async () =>
    new Response(
      `${'B'.repeat(35)}:123\r\n${suffix}:42\r\n${'C'.repeat(35)}:0\r\n`,
      { status: 200 },
    ),
  );

  assert.deepEqual(result, { compromised: true, occurrences: 42 });
});

test('HIBP clean response returns safe when the exact suffix is absent', async () => {
  const { checkPasswordWithPwnedPasswords } = await loadHelper();
  const result = await checkPasswordWithPwnedPasswords(password, async () =>
    new Response(`${'D'.repeat(35)}:9\r\n${'E'.repeat(35)}:0\r\n`, { status: 200 }),
  );
  assert.deepEqual(result, { compromised: false, occurrences: 0 });
});

test('HIBP provider errors and malformed range bodies fail closed', async () => {
  const { checkPasswordWithPwnedPasswords, PasswordBreachLookupUnavailableError } = await loadHelper();
  await assert.rejects(
    checkPasswordWithPwnedPasswords(password, async () => new Response('unavailable', { status: 503 })),
    PasswordBreachLookupUnavailableError,
  );
  await assert.rejects(
    checkPasswordWithPwnedPasswords(password, async () => new Response('not-a-range-response', { status: 200 })),
    PasswordBreachLookupUnavailableError,
  );
  await assert.rejects(
    checkPasswordWithPwnedPasswords(password, async () =>
      new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(300 * 1024));
          controller.close();
        },
      }), { status: 200 }),
    ),
    PasswordBreachLookupUnavailableError,
    'an oversized chunked provider response must be rejected while streaming',
  );
  await assert.rejects(
    checkPasswordWithPwnedPasswords(password, async () => { throw new Error('network'); }),
    PasswordBreachLookupUnavailableError,
  );
});

test('password check endpoint is bounded, rate-limited, private and does not expose breach counts', () => {
  const route = readFileSync('src/app/api/auth/check-password/route.ts', 'utf8');
  assert.match(route, /enforceApiRateLimit/);
  assert.match(route, /scope: 'auth:password_breach_check'/);
  assert.match(route, /readBoundedBody/);
  assert.match(route, /MAX_BODY_BYTES/);
  assert.match(route, /checkPasswordWithPwnedPasswords\(password\)/);
  assert.match(route, /PASSWORD_COMPROMISED/);
  assert.match(route, /PASSWORD_SCREENING_UNAVAILABLE/);
  assert.match(route, /Cache-Control.*no-store/);
  assert.doesNotMatch(route, /occurrences:\s*result\.occurrences/);
});

test('password reset checks breach exposure before persisting security hold or changing Auth password', () => {
  const route = readFileSync('src/app/api/auth/reset-password/route.ts', 'utf8');
  const check = route.indexOf('checkPasswordWithPwnedPasswords(password)');
  const hold = route.indexOf('password_changed_at: now');
  const update = route.indexOf('admin.auth.admin.updateUserById');
  assert.ok(check >= 0 && hold > check && update > hold);
});

test('all active client password creation and update paths call the same breach-check endpoint', () => {
  const authForm = readFileSync('src/components/auth/auth-form.tsx', 'utf8');
  const authLib = readFileSync('src/lib/auth.ts', 'utf8');
  const settings = readFileSync('src/app/settings/page.tsx', 'utf8');
  const reusableForm = readFileSync('src/components/settings/change-password-form.tsx', 'utf8');
  const client = readFileSync('src/lib/security/password-breach-client.ts', 'utf8');

  assert.match(authForm, /assertPasswordNotCompromised\(password\)/);
  assert.match(authLib, /assertPasswordNotCompromised\(formData\.password\)/);
  assert.match(authLib, /assertPasswordNotCompromised\(password\)/);
  assert.match(authLib, /assertPasswordNotCompromised\(pass\)/);
  assert.match(settings, /assertPasswordNotCompromised\(newPassword\)/);
  assert.match(reusableForm, /assertPasswordNotCompromised\(values\.newPassword\)/);
  assert.match(client, /fetch\('\/api\/auth\/check-password'/);
  assert.match(client, /credentials: 'same-origin'/);
});
