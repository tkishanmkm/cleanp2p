import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeSafePostgrestIdentifier, sanitizePostgrestSearchTerm } from '../src/lib/security/postgrest-filter.ts';

function read(path) {
  return readFileSync(path, 'utf8');
}

test('postgrest-filter helpers reject delimiter injection and sanitize search terms', () => {
  assert.equal(normalizeSafePostgrestIdentifier('AD-12345_ab'), 'AD-12345_ab');
  assert.equal(normalizeSafePostgrestIdentifier('  AD-99  '), 'AD-99');
  assert.equal(normalizeSafePostgrestIdentifier('x,id.neq.0'), null);
  assert.equal(normalizeSafePostgrestIdentifier('x(id.eq.1)'), null);
  assert.equal(normalizeSafePostgrestIdentifier('ad:1.2'), null);

  assert.equal(sanitizePostgrestSearchTerm('  foo,bar(baz)*%\\"\'\r\n  '), 'foo bar baz');
  assert.equal(sanitizePostgrestSearchTerm('TRX_123-abc@mail.com'), 'TRX_123-abc@mail.com');
});

test('PostgREST .or() filters validate identifiers and escape admin searches', () => {
  const withdrawalsHistory = read('src/app/api/wallet/history/withdrawals/route.ts');
  const transfersHistory = read('src/app/api/wallet/history/transfers/route.ts');
  const ordersCreate = read('src/app/api/p2p/orders/create/route.ts');
  const adActions = read('src/app/ad/actions.ts');
  const adminAuditLogs = read('src/app/adminnarayan/audit-logs/page.tsx');
  const adminSearch = read('src/app/adminnarayan/search/page.tsx');

  assert.match(withdrawalsHistory, /\^\[A-Za-z0-9_-\]\{1,24\}\$/);
  assert.doesNotMatch(withdrawalsHistory, /error\.message/);
  assert.match(transfersHistory, /\^\[A-Za-z0-9_-\]\{1,24\}\$/);
  assert.doesNotMatch(transfersHistory, /error\.message|err\?\.message/);
  assert.match(ordersCreate, /\^\[A-Za-z0-9_-\]\{1,128\}\$/);
  assert.doesNotMatch(ordersCreate, /err\.message/);
  assert.match(adActions, /normalizeSafePostgrestIdentifier/);
  assert.match(adminAuditLogs, /sanitizePostgrestSearchTerm/);
  assert.doesNotMatch(adminAuditLogs, /\{error\.message\}/);
  assert.match(adminSearch, /sanitizePostgrestSearchTerm/);
});

test('auth, middleware, trade actions, and settings XSS hardening', () => {
  const middleware = read('src/middleware.ts');
  assert.doesNotMatch(middleware, /user\?\.app_metadata\?\.role\s*===\s*'admin'/);
  assert.ok(middleware.includes("pathname === '/api/health'"));
  assert.ok(middleware.includes("pathname === '/api/ready'"));

  const tradeActions = read('src/app/api/trades/[tradeId]/actions/route.ts');
  assert.match(tradeActions, /verifyServerAdmin/);
  assert.doesNotMatch(tradeActions, /const isAdmin = user\.app_metadata\?\.role === 'admin'/);
  assert.doesNotMatch(tradeActions, /NextResponse\.json\(\{\s*error:\s*errorMsg/);

  const verify2fa = read('src/app/api/auth/2fa/verify/route.ts');
  assert.match(verify2fa, /accountProfile\.is_restricted/);
  assert.match(verify2fa, /accountProfile\.is_emergency_frozen/);
  assert.match(verify2fa, /accountProfile\.is_minor_restricted/);
  assert.doesNotMatch(verify2fa, /err\.message/);

  const oauthCallback = read('src/app/api/auth/callback/route.ts');
  assert.match(oauthCallback, /typeof req2FA !== 'undefined' && req2FA/);

  const settingsPage = read('src/app/settings/page.tsx');
  assert.doesNotMatch(settingsPage, /dangerouslySetInnerHTML=\{\{\s*__html:\s*qrCodeSvg\s*\}\}/);
});

test('audited API routes do not return raw error.message or err.message in 500 JSON responses', () => {
  const auditedRoutes = [
    'src/app/api/wallet/deposit-addresses/route.ts',
    'src/app/api/wallets/deposit-address/route.ts',
    'src/app/api/wallets/provision-address/route.ts',
    'src/app/api/wallet/deposit/route.ts',
    'src/app/api/wallet/transfer/route.ts',
    'src/app/api/auth/2fa/login-verify/route.ts',
    'src/app/api/trades/[tradeId]/files/upload/route.ts',
    'src/app/api/trades/[tradeId]/files/[fileId]/route.ts',
    'src/app/api/trades/[tradeId]/feedback/route.ts',
    'src/app/api/upload/trade-media/route.ts',
    'src/app/api/user/profile/avatar/route.ts',
    'src/app/api/user/banned-withdrawal/route.ts',
    'src/app/api/p2p/my-ads/route.ts',
    'src/app/api/admin/user-blocks/route.ts',
    'src/app/api/admin/dashboard/overview/route.ts',
    'src/app/api/admin/merchant/route.ts',
    'src/app/api/admin/platform-settings/route.ts',
    'src/app/api/admin/platform-controls/bulk/route.ts',
    'src/app/api/admin/security/2fa/enroll/route.ts',
    'src/app/api/admin/security/2fa/recover/route.ts',
    'src/app/api/admin/security/2fa/verify-enable/route.ts',
  ];

  for (const file of auditedRoutes) {
    const src = read(file);
    assert.doesNotMatch(
      src,
      /NextResponse\.json\([\s\S]{0,120}\b(err|error|rpcError)\??\.message/,
      `${file} should not leak raw internal error messages to clients`,
    );
  }
});
