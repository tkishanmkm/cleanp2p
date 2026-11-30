import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const route = readFileSync(path.join(root, 'src/app/api/ads/[adId]/route.ts'), 'utf8');
const toggle = readFileSync(path.join(root, 'src/app/api/ads/[adId]/toggle/route.ts'), 'utf8');
const content = readFileSync(path.join(root, 'src/lib/ad-content.ts'), 'utf8');
const status = readFileSync(path.join(root, 'src/lib/ad-status.ts'), 'utf8');

assert.match(route, /updateAdContentAtomically\(/);
assert.match(route, /setAdStatusAtomically\(/);
assert.match(route, /normalizeAdPaymentMethods\(/);
assert.match(route, /revalidatePath\('\/buy'\)/);
assert.match(route, /revalidatePath\('\/sell'\)/);
assert.match(content, /update_ad_content_atomic_authorized/);
assert.match(content, /p_p2p_ad_id/);
assert.match(content, /p_legacy_ad_id/);
assert.match(content, /p_patch: patch/);
assert.match(status, /set_ad_status_atomic_authorized/);
assert.match(status, /p_status: status/);
assert.match(toggle, /set_ad_status_atomic_authorized/);
assert.match(toggle, /p_p2p_ad_id: p2pAdsRow\?\.id/);
assert.match(toggle, /p_legacy_ad_id: adsRow\?\.id/);
assert.match(route, /'DELETED'/);
assert.doesNotMatch(route, /\.from\('p2p_ads'\)\s*\.update\(/);

console.log('PASS: ad edits/status/delete use paired atomic database contracts and refresh Buy/Sell listings.');
