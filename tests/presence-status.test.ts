import test from 'node:test';
import assert from 'node:assert/strict';
import { getPresenceStatus, resolveUserLastSeen } from '../src/lib/presence-core';

test('a public profile boolean is usable when privacy-safe timestamps are omitted', () => {
  assert.deepEqual(getPresenceStatus({ id: 'user-1', is_online: true }), { isOnline: true, label: 'Online' });
  assert.deepEqual(getPresenceStatus({ id: 'user-2', is_online: false }), { isOnline: false, label: 'Offline' });
});

test('a fresh private heartbeat reports online', () => {
  const status = getPresenceStatus({ is_online: true, last_seen_at: new Date(Date.now() - 30_000).toISOString() });
  assert.deepEqual(status, { isOnline: true, label: 'Online' });
});

test('a heartbeat older than 120 seconds cannot report online', () => {
  const status = getPresenceStatus({ is_online: true, last_seen_at: new Date(Date.now() - 180_000).toISOString() });
  assert.equal(status.isOnline, false);
  assert.match(status.label, /^Last seen 3m ago$/);
});

test('an explicit offline flag overrides a fresh local timestamp', () => {
  const status = getPresenceStatus({ is_online: false, last_seen_at: new Date().toISOString() });
  assert.equal(status.isOnline, false);
  assert.equal(status.label, 'Offline');
});

test('unrelated profile updated_at never counts as a presence heartbeat', () => {
  assert.equal(resolveUserLastSeen({ updated_at: new Date().toISOString() }), null);
  assert.deepEqual(getPresenceStatus({ updated_at: new Date().toISOString() }), { isOnline: false, label: 'Offline' });
});

test('last_seen_at is preferred over legacy last_seen when both exist', () => {
  const current = new Date(Date.now() - 20_000).toISOString();
  const old = new Date(Date.now() - 900_000).toISOString();
  assert.equal(resolveUserLastSeen({ last_seen: old, last_seen_at: current }), current);
  assert.equal(getPresenceStatus({ is_online: true, last_seen: old, last_seen_at: current }).isOnline, true);
});

test('invalid and implausibly future timestamps fail closed', () => {
  assert.deepEqual(getPresenceStatus({ is_online: false, last_seen_at: 'not-a-date' }), { isOnline: false, label: 'Offline' });
  assert.deepEqual(getPresenceStatus({ last_seen_at: new Date(Date.now() + 120_000).toISOString() }), { isOnline: false, label: 'Offline' });
});

test('a timestamp without an online flag still expires after the heartbeat window', () => {
  const stale = new Date(Date.now() - 125_000).toISOString();
  assert.equal(getPresenceStatus(stale).isOnline, false);
});