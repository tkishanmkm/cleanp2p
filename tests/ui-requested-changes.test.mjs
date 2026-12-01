import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(path, 'utf8');
const pricingFiles = [
  'src/app/api/ads/create/route.ts',
  'src/app/api/ads/[adId]/route.ts',
  'src/app/api/p2p/ads/route.ts',
  'src/app/api/p2p/ads/[id]/route.ts',
];
for (const path of pricingFiles) {
  const source = read(path);
  assert.match(source, /> 150/, `${path} must accept +150% margin`);
  assert.match(source, /\* 2\.5?0?/, `${path} must allow fixed prices up to 2.5x market`);
  assert.doesNotMatch(source, /margin(?:Value|Pct|Val)?\s*>\s*50/, `${path} must not retain the old +50% cap`);
}
for (const path of ['src/app/(dashboard)/ads/create/page.tsx', 'src/app/(dashboard)/ads/edit/[adId]/page.tsx']) {
  const source = read(path);
  assert.match(source, /min="-50"[\s\S]{0,40}max="150"/);
  assert.match(source, /\* 2\.50/);
}

const trades = read('src/app/(dashboard)/trades/page.tsx');
assert.match(trades, /useState<[^>]+>\('all'\)/);
for (const label of ["'All'", "'Active'", "'Completed'", "'Cancelled'", "'Disputed'"]) assert.ok(trades.includes(label));
assert.match(trades, /filteredTrades\.map/);

const transfer = read('src/app/(dashboard)/transfer/page.tsx');
assert.match(transfer, /<span className="font-bold text-xs">\{c\.name\}<\/span>/);
assert.doesNotMatch(transfer, /\(\{c\.name\}\)/);

const wallets = read('src/app/(dashboard)/wallets/page.tsx');
assert.match(wallets, /grid-cols-2 gap-3 sm:gap-4 md:grid-cols-2 xl:grid-cols-4/);
const constants = read('src/lib/constants.ts');
for (const coin of ["name: 'USDT'", "name: 'BTC'", "name: 'LTC'", "name: 'ETH'"]) assert.ok(constants.includes(coin));

const header = read('src/components/layout/header.tsx');
assert.match(header, /items-center gap-1 md:gap-2/);
const dashboardHeader = read('src/components/dashboard/header.tsx');
assert.match(dashboardHeader, /items-center gap-1 sm:gap-2\.5 lg:hidden/);
assert.match(dashboardHeader, /-ml-1 h-9 w-9/);
assert.doesNotMatch(dashboardHeader, /24\/7 help desk/);
assert.doesNotMatch(read('src/app/(dashboard)/support/page.tsx'), /24\/7 Platform Assistance/);
for (const path of ['src/app/academy/page.tsx', 'src/app/profile/page.tsx']) {
  const source = read(path);
  assert.match(source, /Back to Home/);
  assert.match(source, /bg-card/);
  assert.match(source, /text-foreground/);
}
console.log('PASS: requested coin UI, mobile layout, trade filters, and -50% to +150% ad pricing contracts');
