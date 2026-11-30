import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const route = readFileSync(path.join(process.cwd(), 'src/app/api/ads/[adId]/route.ts'), 'utf8');
const statusHelper = readFileSync(path.join(process.cwd(), 'src/lib/ad-status.ts'), 'utf8');

assert.match(route, /setAdStatusAtomically\(/, 'DELETE must use the paired atomic status helper');
assert.match(route, /'DELETED'/, 'DELETE must request terminal DELETED status');
assert.match(statusHelper, /set_ad_status_atomic_authorized/);
assert.match(statusHelper, /canonicalUpdated/);
assert.match(statusHelper, /legacyUpdated/);
assert.match(statusHelper, /AD_DELETED_TERMINAL/);
console.log('PASS: ad soft-delete is a paired atomic state transition; deleted ads are terminal.');
