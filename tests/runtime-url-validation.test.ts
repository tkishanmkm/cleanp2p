import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalDevelopmentHttpUrl } from '../src/lib/security/url-validation';

test('loopback HTTP is accepted only in non-production environments', () => {
  assert.equal(isLocalDevelopmentHttpUrl('http://localhost:54321', 'development'), true);
  assert.equal(isLocalDevelopmentHttpUrl('http://127.0.0.1:54321', 'test'), true);
  assert.equal(isLocalDevelopmentHttpUrl('http://localhost', 'production'), false);
});

test('non-loopback or ambiguous HTTP URLs are rejected', () => {
  for (const value of [
    'http://example.com',
    'http://localhost.evil.test',
    'http://user:pass@localhost:54321',
    'http://localhost:54321/path',
    'http://localhost:54321?x=1',
    'http://localhost:999999',
    'https://localhost:54321',
  ]) {
    assert.equal(isLocalDevelopmentHttpUrl(value, 'development'), false, value);
  }
});
