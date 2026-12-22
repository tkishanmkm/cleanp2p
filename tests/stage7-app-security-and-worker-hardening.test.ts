import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { sanitizePostLoginRedirect } from '@/lib/security/safe-redirect';
import { validateApiCsrfRequest } from '@/lib/security/csrf';
import {
  escapePostgresLikePattern,
  normalizeMarketplaceTradeType,
  sanitizeCsvCell,
  validatePublicHttpsUrl,
} from '@/lib/security/safe-url';
import {
  createScheduledJobRunner,
  createWorkerHealthServer,
  drainWorkerForShutdown,
  type WorkerRuntimeState,
} from '@/jobs/worker-runtime';
import { screenTransactionWithEvidenceAggregator } from '@/lib/compliance/publicaml-evidence-aggregator';
import { clearKytScreeningCacheForTests, screenOnchainOperation } from '@/lib/compliance/onchain-kyt-screening';

const ROOT = process.cwd();
const readRepoFile = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

test('Stage 7 Security: post-login redirect sanitizer blocks open redirects across 2FA page', () => {
  assert.equal(sanitizePostLoginRedirect('/dashboard'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('/trades/abc?tab=chat#top'), '/trades/abc?tab=chat#top');
  assert.equal(sanitizePostLoginRedirect('//evil.example/steal'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('https://evil.example/steal'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('/\\evil.example/steal'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('javascript:alert(1)'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('/%2f/evil.example'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('/%5cevil.example'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect('/dashboard\r\nLocation: https://evil.example'), '/dashboard');
  assert.equal(sanitizePostLoginRedirect(''), '/dashboard');
  assert.equal(sanitizePostLoginRedirect(null), '/dashboard');

  const page2fa = readRepoFile('src/app/auth/2fa/page.tsx');
  assert.match(page2fa, /sanitizePostLoginRedirect/);
});

test('Stage 7 Security: middleware SameSite=None API CSRF validator enforces same-origin & Sec-Fetch-Site', () => {
  const mkReq = (init: {
    method?: string;
    pathname?: string;
    host?: string;
    headers?: Record<string, string>;
  }) => {
    const h = new Headers(init.headers || {});
    if (init.host && !h.has('host')) h.set('host', init.host);
    return {
      method: init.method ?? 'POST',
      headers: h,
      nextUrl: {
        pathname: init.pathname ?? '/api/user/settings',
        host: init.host ?? 'wayones.onrender.com',
        protocol: 'https:',
      },
    };
  };

  // Safe methods always pass
  assert.equal(
    validateApiCsrfRequest(
      mkReq({
        method: 'GET',
        headers: { cookie: 'sb-auth=1', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
      }),
    ).allowed,
    true,
  );

  // Webhook/cron endpoints exempt for third-party signed delivery
  assert.equal(
    validateApiCsrfRequest(
      mkReq({
        pathname: '/api/webhooks/didit',
        headers: { cookie: 'unrelated=1', origin: 'https://didit.me', 'sec-fetch-site': 'cross-site' },
      }),
    ).allowed,
    true,
  );

  // Explicit Bearer token exempt even if cookies are absent/present
  assert.equal(
    validateApiCsrfRequest(
      mkReq({
        headers: { cookie: 'sb=1', authorization: 'Bearer test-jwt-token' },
      }),
    ).allowed,
    true,
  );

  // Unauthenticated cookie-free API calls exempt
  assert.equal(
    validateApiCsrfRequest(
      mkReq({
        headers: { host: 'wayones.onrender.com' },
      }),
    ).allowed,
    true,
  );

  // Same-origin browser mutation allowed
  assert.equal(
    validateApiCsrfRequest(
      mkReq({
        host: 'wayones.onrender.com',
        headers: {
          host: 'wayones.onrender.com',
          cookie: 'sb-access-token=abc',
          origin: 'https://wayones.onrender.com',
          'sec-fetch-site': 'same-origin',
          'x-forwarded-proto': 'https',
        },
      }),
    ).allowed,
    true,
  );

  // Cross-origin attacker POST with SameSite=None cookie MUST fail closed
  const crossOrigin = validateApiCsrfRequest(
    mkReq({
      host: 'wayones.onrender.com',
      headers: {
        host: 'wayones.onrender.com',
        cookie: 'sb-access-token=abc',
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        'x-forwarded-proto': 'https',
      },
    }),
  );
  assert.equal(crossOrigin.allowed, false);

  // Null Origin blocked
  const nullOrigin = validateApiCsrfRequest(
    mkReq({
      host: 'wayones.onrender.com',
      headers: {
        host: 'wayones.onrender.com',
        cookie: 'sb-access-token=abc',
        origin: 'null',
        'x-forwarded-proto': 'https',
      },
    }),
  );
  assert.equal(nullOrigin.allowed, false);
  assert.equal(nullOrigin.code, 'CSRF_NULL_ORIGIN');

  // Header spoofing X-Forwarded-Host cannot bypass Host
  const spoofedForwardedHost = validateApiCsrfRequest(
    mkReq({
      host: 'wayones.onrender.com',
      headers: {
        host: 'wayones.onrender.com',
        'x-forwarded-host': 'evil.example',
        cookie: 'sb-access-token=abc',
        origin: 'https://evil.example',
        'x-forwarded-proto': 'https',
      },
    }),
  );
  assert.equal(spoofedForwardedHost.allowed, false);

  // Headerless cookie mutation rejected
  const headerless = validateApiCsrfRequest(
    mkReq({
      host: 'wayones.onrender.com',
      headers: {
        host: 'wayones.onrender.com',
        cookie: 'sb-access-token=abc',
      },
    }),
  );
  assert.equal(headerless.allowed, false);
  assert.equal(headerless.code, 'CSRF_ORIGIN_REQUIRED');

  const middlewareSrc = readRepoFile('src/middleware.ts');
  assert.match(middlewareSrc, /validateApiCsrfRequest\(/);
});

test('Stage 7 Security: moderator bypass removed from trade detail, trade media proxy, and attachment download', () => {
  for (const relPath of [
    'src/app/api/trades/[tradeId]/route.ts',
    'src/app/api/trade/media/route.ts',
    'src/app/api/trades/[tradeId]/files/[fileId]/route.ts',
  ]) {
    const src = readRepoFile(relPath);
    assert.doesNotMatch(src, /profile\.role === 'moderator'/, `${relPath} must not trust raw profile.role === 'moderator'`);
    assert.doesNotMatch(src, /currentProfile\.role === 'moderator'/, `${relPath} must not trust raw currentProfile.role === 'moderator'`);
    assert.match(src, /verify_admin_login/);
  }
});

test('Stage 7 Security: PostgREST filter runtime check, SSRF URL check, LIKE escape, CSV escape, and error scrubbing', async () => {
  assert.equal(normalizeMarketplaceTradeType('buy'), 'BUY');
  assert.equal(normalizeMarketplaceTradeType('SELL'), 'SELL');
  assert.equal(normalizeMarketplaceTradeType('BUY,id.neq.0'), null);
  const adActionsSrc = readRepoFile('src/app/ad/actions.ts');
  assert.match(adActionsSrc, /normalizeMarketplaceTradeType\(/);
  assert.doesNotMatch(adActionsSrc, /message:\s*err\?\.message/);
  assert.doesNotMatch(adActionsSrc, /details:\s*error\.details/);

  // SSRF URL validator
  assert.equal(validatePublicHttpsUrl('https://cdn.wayones.example/avatar.png').ok, true);
  assert.equal(validatePublicHttpsUrl('/logo-desktop.webp', { allowRelativeAssetPath: true }).ok, true);
  assert.equal(validatePublicHttpsUrl('/logo-desktop.webp').ok, false);
  assert.equal(validatePublicHttpsUrl('http://cdn.wayones.example/a.png').ok, false);
  assert.equal(validatePublicHttpsUrl('https://127.0.0.1/secret').ok, false);
  assert.equal(validatePublicHttpsUrl('https://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validatePublicHttpsUrl('https://10.0.0.5/internal').ok, false);
  assert.equal(validatePublicHttpsUrl('https://192.168.1.1/admin').ok, false);
  assert.equal(validatePublicHttpsUrl('https://[::1]/loopback').ok, false);
  assert.equal(validatePublicHttpsUrl('https://internal/metadata').ok, false);
  assert.equal(validatePublicHttpsUrl('javascript:alert(1)').ok, false);
  assert.equal(validatePublicHttpsUrl('data:image/svg+xml,<svg/>').ok, false);

  // Postgres LIKE metacharacter escape
  assert.equal(escapePostgresLikePattern('alice_100%\\test'), 'alice\\_100\\%\\\\test');

  // CSV formula neutralization
  assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(sanitizeCsvCell(' +SUM(A1)'), `"' +SUM(A1)"`);
  assert.equal(sanitizeCsvCell('-1+1'), `"'-1+1"`);
  assert.equal(sanitizeCsvCell('@IMPORTXML()'), `"'@IMPORTXML()"`);
  assert.equal(sanitizeCsvCell('\t=2+2'), `"'\t=2+2"`);
  assert.equal(sanitizeCsvCell('NORMAL_ACTION'), `"NORMAL_ACTION"`);

  // File upload regex & client media URL sanitization
  const uploadSrc = readRepoFile('src/app/api/trades/[tradeId]/files/upload/route.ts');
  assert.match(uploadSrc, /file\.name\.replace\(\/\[\\r\\n\\0\]\/g/);
  const chatSrc = readRepoFile('src/components/trade/trade-chat.tsx');
  assert.doesNotMatch(chatSrc, /url\.startsWith\('data:'\)/);
  assert.match(chatSrc, /\^data:image\\\/\(\?:png\|jpeg\|jpg\|gif\|webp\);base64,/);

  // Error scrubbing + rate-limit wiring checks on hardened routes
  for (const rel of [
    'src/app/api/auth/provision-wallets/route.ts',
    'src/app/api/auth/complete-profile/route.ts',
    'src/app/api/user/settings/route.ts',
    'src/app/api/admin/branding/route.ts',
    'src/app/api/admin/search/route.ts',
    'src/app/api/admin/user-blocks/route.ts',
    'src/app/api/trades/[tradeId]/feedback/route.ts',
    'src/app/api/trade/feedback/route.ts',
    'src/app/api/admin/withdrawals/approve/route.ts',
    'src/app/api/admin/withdrawals/review/route.ts',
    'src/app/api/admin/trades/[tradeId]/route.ts',
    'src/app/api/admin/users/[userId]/route.ts',
  ]) {
    const content = readRepoFile(rel);
    assert.match(content, /enforceApiRateLimit\(/, `${rel} must enforce API rate limit`);
    assert.doesNotMatch(content, /error:\s*err\?\.message/, `${rel} must not leak raw err?.message in JSON response`);
  }

  const verifyCaptchaSrc = readRepoFile('src/app/api/admin/auth/verify-captcha/route.ts');
  assert.match(verifyCaptchaSrc, /returnedHostname/);
  assert.match(verifyCaptchaSrc, /allowedHostnames\.has\(returnedHostname\)/);
});

test('Stage 7 Worker Hardening: cron overlap lock, graceful shutdown draining, /healthz & /readyz, and timeouts', async () => {
  // 1. Overlap lock test
  const inFlightJobs = new Set<string>();
  const activePromises = new Set<Promise<void>>();
  let shuttingDown = false;
  let releaseFirst!: () => void;
  let runCount = 0;

  const runner = createScheduledJobRunner(
    'test-job',
    async () => {
      runCount += 1;
      if (runCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
    },
    {
      inFlightJobs,
      activePromises,
      isShuttingDown: () => shuttingDown,
    },
  );

  const firstRun = runner();
  const overlappedRun = await runner();
  assert.equal(overlappedRun, false);
  assert.equal(inFlightJobs.has('test-job'), true);
  releaseFirst();
  assert.equal(await firstRun, true);
  assert.equal(inFlightJobs.has('test-job'), false);
  assert.equal(await runner(), true);
  assert.equal(runCount, 2);

  // Shutting down skips new ticks
  shuttingDown = true;
  assert.equal(await runner(), false);

  // 2. Graceful drain waits for finishing work and bounds hung work
  let done = false;
  const finishSoon = new Promise<void>((resolve) => {
    setTimeout(() => {
      done = true;
      resolve();
    }, 30);
  });
  const drainedOk = await drainWorkerForShutdown({
    activePromises: new Set([finishSoon]),
    stopLoops: () => undefined,
    timeoutMs: 1000,
  });
  assert.equal(drainedOk.drained, true);
  assert.equal(done, true);

  const neverFinishes = new Promise<void>(() => undefined);
  const drainedTimeout = await drainWorkerForShutdown({
    activePromises: new Set([neverFinishes]),
    stopLoops: () => undefined,
    timeoutMs: 60,
  });
  assert.equal(drainedTimeout.drained, false);

  // 3. Health/readiness HTTP server probes
  const mockState: WorkerRuntimeState = {
    isDatabaseConnected: false,
    activeEVMListeners: [],
    depositWorkerRunning: true,
    confirmationsWorkerRunning: false,
    withdrawalWorkerRunning: false,
    startedAt: new Date().toISOString(),
    shuttingDown: false,
    inFlightScheduledJobs: [],
  };
  const server = createWorkerHealthServer(() => ({ ...mockState }));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${baseUrl}/healthz`);
    assert.equal(healthRes.status, 200);

    const notReadyRes = await fetch(`${baseUrl}/readyz`);
    assert.equal(notReadyRes.status, 503);

    mockState.isDatabaseConnected = true;
    const readyRes = await fetch(`${baseUrl}/readyz`);
    assert.equal(readyRes.status, 200);

    mockState.shuttingDown = true;
    const shuttingDownReady = await fetch(`${baseUrl}/readyz`);
    assert.equal(shuttingDownReady.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 4. Static checks on depositIngestion & sweeperWorker
  const ingestSrc = readRepoFile('src/jobs/depositIngestion.ts');
  assert.match(ingestSrc, /MAX_MONITORED_WALLET_ROWS/);
  assert.match(ingestSrc, /AbortSignal\.timeout\(/);
  assert.match(ingestSrc, /WAYONES_ENABLE_LTC_CUSTODY/);

  const sweeperSrc = readRepoFile('src/jobs/sweeperWorker.ts');
  assert.match(sweeperSrc, /finally\s*\{\s*stopHeartbeat\(\);/);
  assert.match(sweeperSrc, /provider\.destroy\(\)/);
});

test('Stage 7 KYT: deprecated /v1/tx-enrich fails closed to REVIEW by default without explicit test opt-out', async () => {
  clearKytScreeningCacheForTests();
  const mockFetch: typeof fetch = async (url) => {
    const u = String(url);
    if (u.endsWith('/v2/enrich')) {
      return new Response(
        JSON.stringify({
          request_id: 'req-stage7-enrich',
          entities: [
            {
              wallet_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              chain: 'ETH',
              risk: { score: 1, level: 'LOW', scored: true },
              axes: { legal_status: null, asset_control: null },
            },
          ],
          not_found: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(
      JSON.stringify({
        found: true,
        request_id: 'req-stage7-tx',
        tx_hash: '0x' + 'cd'.repeat(32),
        chain: 'ethereum',
        block_number: 777,
        transfers: [
          {
            from_address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            to_address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            block_number: 777,
          },
        ],
        risk: {
          decision: 'allow',
          risk_level: 'low',
          tx_risk_score: 2,
          focus: {
            address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            risky_inbound: [],
            risky_outbound: [],
          },
        },
        participants: [
          { address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', aml_score: 1, risk_level: 'low', sanctioned: false },
          { address: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', aml_score: 0, risk_level: 'none', sanctioned: false },
        ],
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          Deprecation: 'true',
          'X-API-Recommended-Version': 'v2',
        },
      },
    );
  };

  const aggRes = await screenTransactionWithEvidenceAggregator(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'ERC20',
      addresses: ['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
      txHash: '0x' + 'cd'.repeat(32),
      blockNumber: 777,
      focusAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      counterpartyAddresses: ['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
    },
    { NODE_ENV: 'test', ALLOW_NON_PRODUCTION_SIGNER_GATES: 'true' },
    mockFetch,
  );
  assert.equal(aggRes.deprecatedEndpointDetected, true);
  assert.equal(aggRes.outcome, 'REVIEW');
  assert.ok(aggRes.reasonCodes.includes('KYT_TRANSACTION_EVIDENCE_DEPRECATED_STRICT_GATE'));

  const opRes = await screenOnchainOperation(
    {
      direction: 'deposit',
      asset: 'USDT',
      networkCode: 'ERC20',
      address: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      txHash: '0x' + 'cd'.repeat(32),
      blockNumber: 777,
      amountUsd: 100,
      userId: 'user-stage7-test',
      transactionFocusAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    },
    { NODE_ENV: 'test', ALLOW_NON_PRODUCTION_SIGNER_GATES: 'true' },
    mockFetch,
  );
  assert.equal(opRes.deprecatedEndpointDetected, true);
  assert.equal(opRes.outcome, 'REVIEW');
  assert.equal(opRes.decision, 'MANUAL_REVIEW');
});
