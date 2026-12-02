import test from 'node:test';
import assert from 'node:assert/strict';

test('legacy presence helpers use a strict 120-second window and reject future timestamps', async () => {
  const privacy = await import('../src/utils/userPrivacy.ts');
  const formatters = await import('../src/lib/utils/formatters.ts');
  const time = await import('../src/lib/utils/timeFormatter.ts');

  const fresh = new Date(Date.now() - 119_000).toISOString();
  const stale = new Date(Date.now() - 121_000).toISOString();
  const future = new Date(Date.now() + 1_000).toISOString();

  assert.equal(privacy.isUserOnline(true, fresh), true);
  assert.equal(privacy.isUserOnline(true, stale), false);
  assert.equal(privacy.isUserOnline(true, future), false);
  assert.equal(privacy.getUserStatusText(true, future), 'Offline');
  assert.equal(formatters.isUserOnline(fresh), true);
  assert.equal(formatters.isUserOnline(stale), false);
  assert.equal(time.getUserPresenceStatus(future, true).isOnline, false);
  assert.equal(time.getUserPresenceStatus('not-a-timestamp', true).isOnline, false);
});

test('OfferCard has the identifier needed to refresh a boolean-only public presence record', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync('src/components/OfferCard.tsx', 'utf8');
  assert.match(source, /id\?: string/);
  assert.match(source, /id: offer\.profiles\?\.id \|\| offer\.user_id/);
});