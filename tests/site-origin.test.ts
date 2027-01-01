import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSiteOrigin } from '../src/lib/site-origin';

const fallback = 'https://wayones.onrender.com';

test('site origin defaults to the current Render origin when not configured', () => {
  assert.equal(resolveSiteOrigin(undefined, 'production'), fallback);
  assert.equal(resolveSiteOrigin('   ', 'production'), fallback);
});

test('site origin accepts an HTTPS custom domain and normalizes a bare hostname', () => {
  assert.equal(resolveSiteOrigin('https://app.example.com/', 'production'), 'https://app.example.com');
  assert.equal(resolveSiteOrigin('app.example.com', 'production'), 'https://app.example.com');
});

test('site origin allows HTTP localhost only outside production', () => {
  assert.equal(resolveSiteOrigin('http://localhost:3000', 'development'), 'http://localhost:3000');
  assert.equal(resolveSiteOrigin('https://localhost:3000', 'development'), 'https://localhost:3000');
  assert.throws(() => resolveSiteOrigin('http://localhost:3000', 'production'), /HTTPS/);
});

test('site origin rejects unsafe or ambiguous origins', () => {
  for (const value of [
    'http://example.com',
    'https://user:pass@example.com',
    'https://example.com/path',
    'https://example.com?next=evil',
    'https://example.com#fragment',
    'https://example.com:8443',
    'not a url',
  ]) {
    assert.throws(() => resolveSiteOrigin(value, 'production'), undefined, value);
  }
});
