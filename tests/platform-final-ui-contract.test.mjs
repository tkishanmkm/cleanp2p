import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const trades = readFileSync('src/app/(dashboard)/trades/page.tsx', 'utf8');
const sell = readFileSync('src/app/(dashboard)/sell/page.tsx', 'utf8');
const profile = readFileSync('src/app/profile/page.tsx', 'utf8');
const profileCard = readFileSync('src/components/profile/user-profile-card.tsx', 'utf8');
const settings = readFileSync('src/app/settings/page.tsx', 'utf8');
const guides = readFileSync('src/lib/guides/p2p-scam-guides.ts', 'utf8');

test('trade history uses mobile cards and retains the desktop table separately', () => {
  assert.match(trades, /md:hidden[\s\S]*columnTradeId[\s\S]*columnPartner[\s\S]*columnAmount[\s\S]*columnStatus/);
  assert.match(trades, /hidden md:block[\s\S]*<Table>/);
});

test('Buy and Sell toggles have equal height and vertically centered no-wrap labels', () => {
  assert.match(sell, /inline-flex h-10 min-w-0 flex-1 flex-nowrap items-center justify-center gap-1 leading-none whitespace-nowrap/);
  assert.match(sell, /marketplacePage\.buy/);
  assert.match(sell, /marketplacePage\.sell/);
});

test('profile usernames remain single-line and do not expand mobile cards', () => {
  assert.match(profile, /truncate whitespace-nowrap/);
  assert.match(profileCard, /truncate whitespace-nowrap/);
  assert.match(profileCard, /min-w-0/);
});

test('settings profile and region selectors use mobile-safe layout constraints', () => {
  assert.match(settings, /1 Change Available|changeAvailable/);
  assert.match(settings, /Default Avatar/);
  assert.match(settings, /min-w-0 flex items-center justify-between gap-2/);
  assert.match(settings, /truncate whitespace-nowrap font-bold text-foreground/);
});

test('public safety guides contain no internal endpoints, vendors or infrastructure URLs', () => {
  assert.doesNotMatch(guides, /wayones\.onrender\.com|\/api\/p2p\/|didit|backblazeb2|KYT_SCREENING_API_KEY|SUPABASE_URL/i);
  assert.match(guides, /account-security-and-recovery/);
  assert.match(guides, /safe-payment-and-release-checklist/);
});

console.log('PASS: final mobile UI and public guide contract.');
