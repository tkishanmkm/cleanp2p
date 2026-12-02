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
assert.match(wallets, /grid-cols-1 gap-3 min-\[380px\]:grid-cols-2 sm:gap-4 xl:grid-cols-4/);
assert.match(wallets, /flex min-w-0 flex-col items-start gap-3 sm:flex-row/);
assert.match(wallets, /grid h-auto min-h-10 w-full grid-cols-3/);
assert.match(wallets, /max-h-\[90dvh\] max-w-md overflow-y-auto/);
const constants = read('src/lib/constants.ts');
for (const coin of ["name: 'USDT'", "name: 'BTC'", "name: 'LTC'", "name: 'ETH'"]) assert.ok(constants.includes(coin));

const dashboard = read('src/app/(dashboard)/dashboard/page.tsx');
assert.match(dashboard, /flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center/);
assert.match(dashboard, /flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto/);
assert.match(dashboard, /min-w-0 flex-wrap items-start justify-between gap-2/);
const button = read('src/components/ui/button.tsx');
assert.match(button, /whitespace-normal break-words/);
assert.match(button, /overflow-wrap:anywhere/);
const globalCss = read('src/app/globals.css');
assert.match(globalCss, /main \{[\s\S]*?min-width: 0;[\s\S]*?overflow-wrap: anywhere;/);
assert.match(globalCss, /body \{[\s\S]*?overflow-x: clip;/);
const header = read('src/components/layout/header.tsx');
assert.match(header, /items-center gap-0 md:gap-2/);
assert.match(wallets, /\{t\('wallet\.deposit'\)\} \{data\.coin\}/);
assert.match(wallets, /\{t\('walletPage\.transferAction'\)\} \{data\.coin\}/);
assert.match(wallets, /\{t\('wallet\.withdraw'\)\} \{data\.coin\}/);
for (const locale of ['en', 'ar', 'es', 'fr', 'hi', 'ko', 'pt-BR', 'ru', 'vi', 'zh-CN', 'zh-TW']) {
  const dictionary = JSON.parse(read('src/locales/' + locale + '.json'));
  assert.ok(dictionary.wallet.deposit && !/\bcoin\b/i.test(dictionary.wallet.deposit), locale + ' deposit label must not say coin');
  assert.ok(dictionary.wallet.withdraw && !/\bcoin\b/i.test(dictionary.wallet.withdraw), locale + ' withdrawal label must not say coin');
  const englishWallet = JSON.parse(read('src/locales/en.json')).wallet;
  if (locale !== 'en') {
    const englishSettings = JSON.parse(read('src/locales/en.json')).settings;
    for (const key of ['sessionsTab', 'activeSessions', 'categorySecurity', 'categorySecurityDescription', 'categorySecurityBadge', 'deviceLastLogin', 'loadingDevices', 'deviceLimitDescription']) {
      assert.notEqual(dictionary.settings[key], englishSettings[key], locale + ' settings.' + key + ' must be translated');
    }
  }
  if (locale !== 'en') {
    for (const key of ['inEscrow', 'transfer', 'depositAddress', 'network', 'destinationAddress', 'networkFee', 'withdrawHistory', 'depositHistory', 'txHash', 'confirmations', 'insufficientBalance', 'addressRequired']) {
      assert.notEqual(dictionary.wallet[key], englishWallet[key], locale + ' wallet.' + key + ' must not silently fall back to English');
    }
  }
}
const footer = read('src/components/layout/footer.tsx');
assert.doesNotMatch(footer, /Market data attribution|Cryptocurrency reference quotes|ExchangeRate-API|coingecko\.com\/en\/api/);
const buyPage = read('src/app/(dashboard)/buy/page.tsx');
assert.match(buyPage, /grid w-full grid-cols-2[\s\S]{0,180}sm:flex sm:w-auto/);
assert.match(buyPage, /whitespace-nowrap/);
assert.match(dashboard, /CardTitle className=\"min-w-0 text-left text-lg\"/);
assert.match(dashboard, /text-right font-mono font-semibold tabular-nums/);
assert.match(dashboard, /wallet\.availableBalance/);
assert.match(wallets, /grid-cols-1 gap-1\.5[\s\S]{0,80}sm:grid-cols-3/);
const dashboardHeader = read('src/components/dashboard/header.tsx');
assert.match(dashboardHeader, /items-center gap-1 sm:gap-2\.5 lg:hidden/);
assert.match(dashboardHeader, /-ml-1 h-9 w-9/);
assert.doesNotMatch(dashboardHeader, /24\/7 help desk/);
assert.doesNotMatch(read('src/app/(dashboard)/support/page.tsx'), /24\/7 Platform Assistance/);
for (const path of ['src/app/academy/page.tsx', 'src/app/profile/page.tsx']) {
  const source = read(path);
  assert.match(source, /(?:academyPage|profilePage)\.backHome/);
  assert.match(source, /bg-card/);
  assert.match(source, /text-foreground/);
}
console.log('PASS: requested coin UI, mobile layout, trade filters, and -50% to +150% ad pricing contracts');
