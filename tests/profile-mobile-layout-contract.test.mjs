import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const publicProfile = read('../src/app/users/[username]/UserProfileClient.tsx');
const profileCard = read('../src/components/profile/user-profile-card.tsx');
const settings = read('../src/app/settings/page.tsx');
const trades = read('../src/app/(dashboard)/trades/page.tsx');
const button = read('../src/components/ui/button.tsx');
const sell = read('../src/app/(dashboard)/sell/page.tsx');
const guides = read('../src/components/guides/GuidesHubContent.tsx');

test('long public usernames remain one line and truncate safely on narrow screens', () => {
  assert.match(publicProfile, /min-w-0 max-w-full truncate whitespace-nowrap text-lg sm:text-2xl/);
  assert.match(profileCard, /truncate whitespace-nowrap text-base sm:text-lg/);
  assert.match(profileCard, /truncate whitespace-nowrap font-medium/);
});

test('profile settings username and regional identity headers remain mobile-safe', () => {
  assert.match(settings, /inline-flex w-fit max-w-full shrink-0 whitespace-nowrap/);
  assert.match(settings, /pb-3 border-b border-border flex flex-col gap-2 sm:flex-row/);
  assert.match(settings, /min-w-0/);
  assert.match(settings, /alt=\"Default Avatar\"/);
  assert.match(settings, /t\('settingsUi\.oneChangeAvailable'\)/);
  assert.match(settings, /inline-flex w-fit max-w-full shrink-0 whitespace-nowrap/);
});

test('trade history keeps a dedicated mobile card layout and a bounded desktop table', () => {
  assert.match(trades, /grid gap-3 lg:hidden/);
  assert.match(trades, /hidden w-full min-w-0 overflow-x-auto lg:block/);
  for (const label of ['columnTradeId', 'columnRole', 'columnPartner', 'columnAmount', 'columnStatus', 'columnDate', 'columnAction']) {
    assert.ok(trades.includes(label), `Missing trade-history field: ${label}`);
  }
});

test('shared buttons provide reduced-motion-aware tactile feedback', () => {
  assert.match(button, /motion-safe:active:scale-\[0\.98\]/);
  assert.match(button, /focus-visible:ring-2/);
});

test('sell buy/sell toggle labels remain centered, single-line and vertically aligned', () => {
  assert.match(sell, /flex-nowrap/);
  assert.match(sell, /items-center justify-center/);
  assert.match(sell, /inline-flex h-full shrink-0 items-center justify-center whitespace-nowrap align-middle !leading-none/);
});

test('customer guides do not expose internal vendor, hosting or infrastructure details', () => {
  assert.doesNotMatch(guides, /didit|blackblaze|backblaze|supabase|render|webhook|api key|secret|bucket|provider|endpoint|storage/i);
});
