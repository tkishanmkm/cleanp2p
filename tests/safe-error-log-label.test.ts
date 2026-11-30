import test from 'node:test';
import assert from 'node:assert/strict';
import { safeErrorLabel } from '../src/lib/security/safe-log';

test('safeErrorLabel prefers a validated machine code', () => {
  assert.equal(safeErrorLabel({ code: 'PGRST202', message: 'private provider URL must not appear' }), 'PGRST202');
});

test('safeErrorLabel emits an exception class, not its message or stack', () => {
  const error = new Error('private token in URL https://provider.invalid/?key=hidden');
  assert.equal(safeErrorLabel(error), 'Error');
  error.name = 'AABBCCDDEEFF00112233445566778899';
  assert.equal(safeErrorLabel(error), 'Error');
  error.name = 'ProviderTimeoutError';
  assert.equal(safeErrorLabel(error), 'ProviderTimeoutError');
});

test('safeErrorLabel rejects arbitrary provider text and malformed codes', () => {
  assert.equal(safeErrorLabel({ message: 'secret payload' }), 'UNKNOWN');
  assert.equal(safeErrorLabel({ code: 'https://provider.invalid/key=secret' }), 'UNKNOWN');
  assert.equal(safeErrorLabel({ code: 'AABBCCDDEEFF00112233445566778899' }), 'UNKNOWN');
  assert.equal(safeErrorLabel({ code: 'invalid_rpc_response' }), 'UNKNOWN');
  assert.equal(safeErrorLabel(null), 'UNKNOWN');
});
