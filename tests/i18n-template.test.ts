import test from 'node:test';
import assert from 'node:assert/strict';
import { createTranslationTemplate, matchTranslationTemplate } from '../src/lib/i18n-template';

test('matches a single dynamic placeholder without changing its value', () => {
  const template = createTranslationTemplate('genericError', 'Error: {error}');
  assert.ok(template);
  assert.deepEqual(matchTranslationTemplate('Error: network failed', template), { error: 'network failed' });
});

test('matches multiple placeholders in an exact phrase', () => {
  const template = createTranslationTemplate('balanceAdjusted', 'Balance adjusted! New {currency} Balance: {balance}');
  assert.ok(template);
  assert.deepEqual(matchTranslationTemplate('Balance adjusted! New BTC Balance: 1.25', template), {
    currency: 'BTC',
    balance: '1.25',
  });
});

test('supports punctuation in the literal phrase and dynamic role text', () => {
  const template = createTranslationTemplate('roleConfirm', "Are you sure you want to change this user's role to '{role}'?");
  assert.ok(template);
  assert.deepEqual(matchTranslationTemplate("Are you sure you want to change this user's role to 'admin'?", template), {
    role: 'admin',
  });
});

test('does not match altered or unrelated messages', () => {
  const template = createTranslationTemplate('genericError', 'Error: {error} occurred.');
  assert.ok(template);
  assert.equal(matchTranslationTemplate('Warning: network failed occurred.', template), null);
  assert.equal(matchTranslationTemplate('Error: network failed (retry)', template), null);
});

test('ignores phrases without placeholders', () => {
  assert.equal(createTranslationTemplate('cancelTrade', 'Are you sure you want to cancel this trade?'), null);
});
