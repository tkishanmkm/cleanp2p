import { describe, expect, test } from 'bun:test';
import { readBoundedJsonObject } from '../src/lib/security/bounded-json';

describe('readBoundedJsonObject', () => {
  test('accepts a bounded JSON object', async () => {
    const request = new Request('https://example.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'BLOCK', target: 'user-1' }),
    });
    const result = await readBoundedJsonObject(request, 1024);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.action).toBe('BLOCK');
  });

  test('rejects oversized declared Content-Length without reading the body', async () => {
    const request = new Request('https://example.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '4097' },
      body: '{}',
    });
    const result = await readBoundedJsonObject(request, 4096);
    expect(result).toEqual({ ok: false, status: 413, error: 'Request body is too large.' });
  });

  test('rejects oversized streaming bodies even when Content-Length is absent', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ value: 'x'.repeat(500) }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 200));
        controller.enqueue(bytes.subarray(200));
        controller.close();
      },
    });
    const request = new Request('https://example.test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const result = await readBoundedJsonObject(request, 64);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.status).toBe(413);
  });

  test('rejects malformed, array, scalar, and empty JSON bodies', async () => {
    for (const body of ['{', '[]', 'null', '42', '"string"', '']) {
      const request = new Request('https://example.test', { method: 'POST', body });
      const result = await readBoundedJsonObject(request, 1024);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.status).toBe(400);
    }
  });

  test('rejects an invalid limit at the helper boundary', async () => {
    const request = new Request('https://example.test', { method: 'POST', body: '{}' });
    await expect(readBoundedJsonObject(request, 0)).rejects.toThrow(TypeError);
  });
});
