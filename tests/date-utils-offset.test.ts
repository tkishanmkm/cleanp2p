import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUtcOffsetMinutes, getFriendlyTzTag } from '../src/lib/date-utils';

test('timezone offsets retain common positive, negative and embedded UTC offset support', () => {
  assert.equal(parseUtcOffsetMinutes('UTC+05:30'), 330);
  assert.equal(parseUtcOffsetMinutes('UTC-04:00'), -240);
  assert.equal(parseUtcOffsetMinutes('Asia/Kolkata UTC+05:30'), 330);
  assert.equal(getFriendlyTzTag('UTC+05:30'), 'IST (+05:30)');
  assert.equal(getFriendlyTzTag('UTC-04:00'), '-04:00');
});

test('timezone parser rejects invalid and oversized offset input without regex backtracking', () => {
  assert.equal(parseUtcOffsetMinutes('UTC+'), 0);
  assert.equal(parseUtcOffsetMinutes('UTC?00:00'), 0);
  assert.equal(parseUtcOffsetMinutes('x'.repeat(100000) + 'UTC+05:30'), 0);
  assert.equal(getFriendlyTzTag('x'.repeat(100000) + 'UTC+05:30'), 'GMT');
});
