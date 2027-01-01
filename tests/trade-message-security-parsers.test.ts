import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOffPlatformMessage } from '../src/lib/trade-system-messages';
import { sanitizeModeratorMessage } from '../src/lib/moderator-message-sanitizer';

test('off-platform detection blocks contiguous and formatted phone numbers', () => {
  for (const message of [
    'My number is 1234567890',
    'Call me at +1 (555) 123-4567',
    'You can text 00442079460000 now',
    'Ping me at (555) 123 4567',
    'Contact me via Telegram',
    'my whatsapp is private',
  ]) {
    assert.equal(checkOffPlatformMessage(message).isBlocked, true, message);
  }
});

test('off-platform phone detector respects token boundaries and rejects long numeric identifiers', () => {
  for (const message of [
    'Order 12345678901234567890 is pending',
    'AB1234567890CD',
    'Call support at extension 1234',
    'The rate is 123.45 USD',
  ]) {
    assert.equal(checkOffPlatformMessage(message).isBlocked, false, message);
  }
});

test('off-platform scan is bounded for oversized untrusted messages', () => {
  const result = checkOffPlatformMessage('x'.repeat(10001));
  assert.equal(result.isBlocked, true);
  assert.equal(result.matchedTerm, 'message too long');
});

test('moderator messages lose old identity prefixes and protect email/name strings', () => {
  assert.equal(sanitizeModeratorMessage('[MODERATOR]: The trade is under review.'), 'The trade is under review.');
  assert.equal(sanitizeModeratorMessage('[MODERATOR - mod@example.com]: Please wait.'), 'Please wait.');
  assert.equal(sanitizeModeratorMessage('Moderator Joined'), 'Wayones Moderator joined the trade.');
  assert.equal(sanitizeModeratorMessage('Resolved by Alice Admin: Decision recorded.'), 'Decision recorded.');
  assert.equal(sanitizeModeratorMessage('Contact mod@example.com for details.'), 'Contact [protected] for details.');
});
