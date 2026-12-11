import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const logo = read('../src/components/logo.tsx');
const auth = read('../src/components/auth/auth-form.tsx');
const header = read('../src/components/layout/header.tsx');
const footer = read('../src/components/layout/footer.tsx');
const loginPage = read('../src/app/login/page.tsx');
const signupPage = read('../src/app/signup/page.tsx');
const buyPage = read('../src/app/(dashboard)/buy/page.tsx');
const sellPage = read('../src/app/(dashboard)/sell/page.tsx');

test('home header logo uses the responsive mark and a correctly proportioned desktop wordmark', () => {
  assert.ok(header.includes('<Logo />'));
  assert.ok(logo.includes('h-9 w-11 md:hidden'));
  assert.ok(logo.includes('h-12 md:h-14 w-[110px] md:w-[128px]'));
  assert.ok(logo.includes('sizes="128px"'));
  assert.ok(footer.includes('<Logo variant="desktop" className="h-12 md:h-14" />'));
});

test('login and signup use a centered full-width brand lockup at all breakpoints', () => {
  assert.ok(loginPage.includes('<AuthForm mode="login" />'));
  assert.ok(signupPage.includes('<AuthForm mode="signup" />'));
  assert.ok(auth.includes('<Logo variant="auth" />'));
  assert.ok(logo.includes("variant === 'auth'"));
  assert.ok(logo.includes('h-[72px] w-[166px] sm:h-[80px] sm:w-[184px]'));
  assert.ok(logo.includes('object-contain object-center'));
});

test('login and signup mode-switch links use the same blue color as auth policy links', () => {
  const modeLinks = auth.slice(auth.indexOf('{/* Footer Mode Switch */}'));
  assert.ok(modeLinks.includes("t('authPage.noAccount')"));
  assert.ok(modeLinks.includes("t('authPage.alreadyHaveAccount')"));
  assert.equal((modeLinks.match(/text-blue-600 dark:text-blue-400 hover:underline font-medium/g) || []).length, 2);
  assert.doesNotMatch(modeLinks, /text-primary|text-amber-/);
});

test('hCaptcha label no longer contains the removed provider explanation', () => {
  assert.ok(auth.includes("t('authPage.securityVerification')"));
  assert.doesNotMatch(auth, /Security Verification \(Email Authentication Only\)/);
  assert.doesNotMatch(auth, /Google and Discord sign-in do not require this challenge\./);
});

test('buy and sell marketplace filters reject unsupported stale-price assets', () => {
  for (const page of [buyPage, sellPage]) {
    assert.ok(page.includes("const SUPPORTED_P2P_COINS = ['BTC', 'USDT', 'ETH', 'LTC'] as const"));
    assert.ok(page.includes("normalizeCoinOption(searchParams.get('coin')) ?? 'ALL'"));
    assert.ok(page.includes("setSelectedCoin(normalizeCoinOption(urlCoin) ?? 'ALL')"));
    assert.ok(page.includes("setSelectedCoin(normalizeCoinOption(parsedSaved.coin) ?? 'ALL')"));
    const config = page.slice(page.indexOf('const COIN_CONFIG:'), page.indexOf('const getCountryCodeForCurrency'));
    assert.doesNotMatch(config, /\bBNB\b|\bTRX\b/);
  }
});
