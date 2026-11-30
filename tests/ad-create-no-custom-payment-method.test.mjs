import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(file, 'utf8');
const create = read('src/app/(dashboard)/ads/create/page.tsx');
const edit = read('src/app/(dashboard)/ads/edit/[adId]/page.tsx');
const alternate = read('src/components/p2p/create-ad-form.tsx');
const apiRoutes = [
  read('src/app/api/ads/create/route.ts'),
  read('src/app/api/ads/[adId]/route.ts'),
  read('src/app/api/p2p/ads/route.ts'),
  read('src/app/api/p2p/ads/[id]/route.ts'),
];
const migration = read('supabase/migrations/20261130141745_enforce_supported_ad_payment_methods.sql');

for (const [name, source] of [['create ad', create], ['edit ad', edit], ['alternate ad form', alternate]]) {
  assert.doesNotMatch(source, /addCustomPaymentMethod|customMethod|customPaymentMethod|addCustom=|Type a custom method/);
}
for (const route of apiRoutes) assert.match(route, /normalizeAdPaymentMethods/);
assert.match(migration, /trg_guard_supported_ad_payment_methods/);
assert.match(migration, /trg_guard_supported_p2p_ad_payment_methods/);
assert.match(migration, /one and five supported payment methods/i);
console.log('PASS: custom ad payment input is removed and API/database enforce the supported catalogue.');
