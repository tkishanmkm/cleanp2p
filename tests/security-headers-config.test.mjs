import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('next.config.js defines global security headers for all routes', async () => {
  const nextConfig = require('../next.config.js');
  assert.equal(typeof nextConfig.headers, 'function');

  const rules = await nextConfig.headers();
  assert.ok(Array.isArray(rules) && rules.length >= 1);
  const catchAll = rules.find((r) => r.source === '/(.*)');
  assert.ok(catchAll, 'Expected /(.*) security header rule');

  const headerMap = new Map(catchAll.headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(headerMap.get('x-frame-options'), 'DENY');
  assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMap.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(headerMap.get('x-dns-prefetch-control'), 'off');
  assert.ok(headerMap.get('permissions-policy')?.includes('microphone=()'));
  assert.ok(headerMap.get('permissions-policy')?.includes('geolocation=()'));
});
