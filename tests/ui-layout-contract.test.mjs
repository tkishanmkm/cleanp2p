import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(file, 'utf8');

test('Buy/Sell switchers keep both labels in a single flex row', () => {
  for (const file of ['src/app/(dashboard)/buy/page.tsx', 'src/app/(dashboard)/sell/page.tsx']) {
    const source = read(file);
    assert.match(source, /grid w-full grid-cols-2 items-center/);
    assert.match(source, /flex-nowrap/);
    assert.match(source, /whitespace-nowrap/);
    assert.match(source, /marketplacePage\.buy/);
    assert.match(source, /marketplacePage\.sell/);
  }
});

test('dashboard uses a wide desktop grid and overflow-safe desktop tables', () => {
  const source = read('src/app/(dashboard)/dashboard/page.tsx');
  assert.match(source, /xl:grid-cols-12/);
  assert.match(source, /xl:col-span-9/);
  assert.match(source, /xl:col-span-3/);
  assert.equal((source.match(/overflow-x-auto xl:block/g) || []).length, 2);
  assert.equal((source.match(/xl:hidden/g) || []).length, 2);
  assert.match(source, /min-w-\[560px\]/);
  assert.match(source, /min-w-\[920px\]/);
});

test('Privacy, Terms and FAQ use the long-document wrapping contract', () => {
  for (const file of ['src/app/policy/page.tsx', 'src/app/terms/page.tsx', 'src/app/faq/page.tsx']) {
    assert.match(read(file), /legal-document-content/);
  }
  const css = read('src/app/globals.css');
  assert.match(css, /Legal-document responsive wrapping/);
  assert.match(css, /\.legal-document-content[\s\S]*overflow-wrap:\s*anywhere/);
  assert.match(css, /padding-inline-start/);
});

test('FAQ questions and answers use the shared translation resolver', () => {
  const source = read('src/app/faq/page.tsx');
  assert.match(source, /<AccordionTrigger><LocalizedText value=\{faq\.question\} \/><\/AccordionTrigger>/);
  assert.match(source, /<AccordionContent><LocalizedText value=\{faq\.answer\} \/><\/AccordionContent>/);
});

test('all 569 legal/FAQ entries exist in every selectable locale with placeholders intact', () => {
  const codes = ['ar', 'es', 'fr', 'hi', 'ko', 'pt-BR', 'ru', 'vi', 'zh-CN', 'zh-TW'];
  const english = JSON.parse(read('src/locales/en.json')).legalDocuments;
  assert.equal(Object.keys(english).length, 569);
  const placeholders = (value) => [...String(value).matchAll(/\{[A-Za-z0-9_]+\}|%[0-9]*\$?[sdif]/g)].map((m) => m[0]).sort();
  for (const code of codes) {
    const entries = JSON.parse(read('src/locales/' + code + '.json')).legalDocuments;
    assert.deepEqual(Object.keys(entries).sort(), Object.keys(english).sort(), code + ' legal dictionary key parity');
    for (const [key, value] of Object.entries(english)) {
      assert.equal(typeof entries[key], 'string', code + '.' + key + ' must be a string');
      assert.ok(entries[key].trim(), code + '.' + key + ' must not be empty');
      assert.deepEqual(placeholders(entries[key]), placeholders(value), code + '.' + key + ' placeholders');
      assert.doesNotMatch(entries[key], /\uFFFD|\?{2,}/u, code + '.' + key + ' must not contain obvious encoding damage');
    }
  }
});

test('presence client heartbeat and stale expiry use a consistent 30s/120s contract', () => {
  const provider = read('src/components/providers/UserPresenceProvider.tsx');
  const core = read('src/lib/presence-core.ts');
  const migration = read('supabase/migrations/20261202111839_wayones_public_presence_freshness_and_expiry.sql');
  assert.match(provider, /setInterval\(syncPresence, 30_000\)|setInterval\(\(\) => void syncPresence\(\), 30_000\)/);
  assert.match(provider, /onAuthStateChange/);
  assert.match(provider, /visibilitychange/);
  assert.doesNotMatch(provider, /pagehide/);
  assert.match(core, /diffInSeconds < 120/);
  assert.match(migration, /interval '120 seconds'/);
  assert.match(migration, /cron\.schedule/);
  assert.match(migration, /wayones-presence-expiry/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.sync_public_profile_presence_freshness/);
});
test('public ad listings read only the allowlisted public presence projection', () => {
  const source = read('src/app/ads/page.tsx');
  assert.match(source, /from\('public_profiles'\)/);
  assert.match(source, /select\('id, username, is_online'\)/);
  assert.doesNotMatch(source, /profiles:user_id/);
  assert.doesNotMatch(source, /last_seen/);
  const offerCard = read('src/components/OfferCard.tsx');
  assert.match(offerCard, /id\?: string/);
  assert.match(offerCard, /id: offer\.profiles\?\.id \|\| offer\.user_id/);
});

test('public legal routes are exempt from account and emergency redirects', () => {
  const middleware = read('src/middleware.ts');
  for (const route of ['/faq', '/terms', '/policy', '/privacy']) assert.ok(middleware.includes(route), route + ' must be public');
  assert.ok(middleware.includes("!['/faq', '/terms', '/policy', '/privacy'].includes(url.pathname)"));
});
