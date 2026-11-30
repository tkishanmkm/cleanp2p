import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync('src/app/api/admin/alerts/route.ts', 'utf8');

test('admin alerts GET never disguises a database failure as an empty alert list', () => {
  assert.match(source, /if \(error\)[\s\S]*?success: false[\s\S]*?status: 503/);
  assert.doesNotMatch(source, /return NextResponse\.json\(\{ success: true, alerts: \[\] \}\)/);
});

test('admin alert resolution validates a bounded JSON object and UUID before RPC', () => {
  assert.match(source, /content-length[\s\S]*?4 \* 1024/);
  assert.match(source, /new TextEncoder\(\)\.encode\(rawBody\)\.byteLength > 4 \* 1024/);
  assert.match(source, /typeof alertId !== 'string'[\s\S]*?test\(alertId\)/);
  assert.match(source, /resolve_system_alert/);
});

test('admin alert handlers do not return raw exception messages', () => {
  assert.doesNotMatch(source, /error: err\.message/);
  assert.match(source, /System alerts are temporarily unavailable/);
});
