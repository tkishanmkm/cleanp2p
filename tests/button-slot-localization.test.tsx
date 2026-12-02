import test from 'node:test';
import assert from 'node:assert/strict';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from '../src/components/ui/button';

test('Button asChild preserves one anchor element after localizing nested children', () => {
  const markup = renderToStaticMarkup(
    <Button asChild aria-label="Open wallet">
      <a href="/wallets">
        <span className="icon" aria-hidden="true">W</span>
        <span>Open wallet</span>
      </a>
    </Button>,
  );
  assert.match(markup, /^<a\b/);
  assert.match(markup, /href="\/wallets"/);
  assert.match(markup, /aria-label="Open wallet"/);
  assert.match(markup, /<span class="icon"/);
  assert.match(markup, /Open wallet/);
});

test('Button asChild does not wrap the slotted link in an extra button', () => {
  const markup = renderToStaticMarkup(
    <Button asChild>
      <a href="/trades"><span>View trades</span></a>
    </Button>,
  );
  assert.equal((markup.match(/<button\b/g) || []).length, 0);
  assert.equal((markup.match(/<a\b/g) || []).length, 1);
});


test('long button labels wrap inside the button instead of forcing horizontal overflow', () => {
  const label = 'A very long translated button label that should wrap';
  const markup = renderToStaticMarkup(<Button>{label}</Button>);
  assert.match(markup, /<button[^>]*whitespace-normal/);
  assert.ok(markup.includes('class="min-w-0 max-w-full whitespace-normal [overflow-wrap:anywhere]"'));
  assert.ok(markup.includes(label));
});
