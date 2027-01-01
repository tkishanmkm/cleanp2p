import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('Next.js remains on the patched 15.5.31 security release line', () => {
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  assert.equal(pkg.dependencies.next, '15.5.31');
  assert.equal(pkg.devDependencies['eslint-config-next'], '15.5.31');
  assert.equal(lock.packages['node_modules/next'].version, '15.5.31');
  assert.equal(lock.packages['node_modules/eslint-config-next'].version, '15.5.31');
});

test('production security headers disable framework fingerprinting and unsafe legacy policies', () => {
  const config = read('next.config.js');
  assert.match(config, /poweredByHeader:\s*false/);
  assert.match(config, /X-Frame-Options/);
  assert.match(config, /X-Content-Type-Options/);
  assert.match(config, /X-Permitted-Cross-Domain-Policies/);
  assert.match(config, /Strict-Transport-Security/);
  assert.match(config, /Referrer-Policy/);
});

test('P2P assistant requires an authenticated session and bounded JSON before generating a response', () => {
  const route = read('src/app/api/p2p/assistant/route.ts');
  assert.match(route, /supabase\.auth\.getUser\(\)/);
  assert.match(route, /readBoundedJsonObject\(req, MAX_ASSISTANT_BODY_BYTES\)/);
  assert.match(route, /MAX_ASSISTANT_BODY_BYTES = 8 \* 1024/);
  assert.ok(route.indexOf('if (authError || !user)') < route.indexOf('const parsed = await readBoundedJsonObject'));
  assert.ok(route.indexOf('readBoundedJsonObject') < route.indexOf('generateP2PCompliancePayload'));
  assert.match(route, /SYSTEM_MESSAGE_TYPES/);
  assert.match(route, /PAYMENT_CATEGORIES/);
  assert.match(route, /Object\.keys\(body\)\.some/);
  assert.doesNotMatch(route, /req\.json\(\)/);
  assert.doesNotMatch(route, /error\.message \|\|/);
});

test('payment-method lookup never returns inherited Object prototype properties', () => {
  const source = read('src/lib/trade-system-messages.ts');
  assert.match(source, /Object\.hasOwn\(PAYMENT_METHODS, methodName\)/);
});

test('remaining raw-text administrative and session requests enforce streamed byte limits before JSON parsing', () => {
  const alerts = read('src/app/api/admin/alerts/route.ts');
  const sessions = read('src/app/api/user/sessions/route.ts');
  assert.match(alerts, /readBoundedRequestBody\(req, 4 \* 1024\)/);
  assert.match(sessions, /readBoundedRequestBody\(req, 2 \* 1024\)/);
  assert.ok(sessions.indexOf('const client = await getAuthenticatedClient(req)') < sessions.indexOf('await readBoundedRequestBody'));
  assert.doesNotMatch(alerts, /await req\.text\(\)/);
  assert.doesNotMatch(sessions, /await req\.text\(\)/);
});

test('legacy API routes use streamed, 16 KiB bounded JSON parsing', () => {
  const routes = [
    'src/app/api/admin/withdrawals/review/route.ts',
    'src/app/api/admin/merchant/route.ts',
    'src/app/api/admin/withdrawals/approve/route.ts',
    'src/app/api/p2p/trades/[tradeId]/release/route.ts',
    'src/app/api/admin/disputes/resolve/route.ts',
    'src/app/api/p2p/trades/[tradeId]/pay/route.ts',
    'src/app/api/admin/branding/route.ts',
    'src/app/api/p2p/trades/[tradeId]/cancel/route.ts',
    'src/app/api/admin/users/[userId]/route.ts',
    'src/app/api/admin/platform-settings/route.ts',
    'src/app/api/admin/users/[userId]/balance/route.ts',
    'src/app/api/p2p/trade/release/route.ts',
    'src/app/api/workers/confirmations/route.ts',
    'src/app/api/p2p/trade/pay/route.ts',
    'src/app/api/admin/user-blocks/route.ts',
    'src/app/api/p2p/trade/cancel/route.ts',
    'src/app/api/admin/trades/[tradeId]/route.ts',
    'src/app/api/admin/support-admins/grant-kyc-retries/route.ts',
    'src/app/api/p2p/orders/create/route.ts',
    'src/app/api/admin/security/theme/route.ts',
    'src/app/api/trades/route.ts',
    'src/app/api/trades/initiate/route.ts',
    'src/app/api/wallets/provision-address/route.ts',
    'src/app/api/wallets/deposit-address/route.ts',
    'src/app/api/trades/create/route.ts',
    'src/app/api/user/username/route.ts',
    'src/app/api/user/update-username/route.ts',
    'src/app/api/user/check-username/route.ts',
    'src/app/api/user/banned-withdrawal/route.ts',
    'src/app/api/wallet/resolve-deposit-recipient/route.ts',
    'src/app/api/notifications/route.ts',
  ];
  for (const file of routes) {
    const source = read(file);
    assert.match(source, /readBoundedJsonObject\(/, file);
    assert.doesNotMatch(source, /await\s+(?:req|request)\.json\(\)/, file);
  }
});
test('public responsible-disclosure contact file is present and non-secret', () => {
  const policy = read('public/.well-known/security.txt');
  assert.ok(policy.includes('Contact: mailto:support@wayones.com'));
  assert.ok(policy.includes('Expires: 2027-12-16T12:00:00.000Z'));
  assert.ok(policy.includes('Canonical: https://wayones.onrender.com/.well-known/security.txt'));
  assert.doesNotMatch(policy, /BEGIN (?:PRIVATE KEY|OPENSSH PRIVATE KEY)|api[_-]?key=|password=/i);
});
