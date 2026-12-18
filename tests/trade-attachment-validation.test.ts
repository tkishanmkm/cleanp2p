import { describe, expect, test } from 'bun:test';
import { detectSafeRasterImageMime, validateTradeAttachmentBytes } from '../src/lib/trade-attachment-validation';

const fixtures = [
  ['JPEG', Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/jpeg', 'proof.jpg'],
  ['PNG', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]), 'image/png', 'proof.png'],
  ['WebP', Buffer.from('RIFF0000WEBPxxxx'), 'image/webp', 'proof.webp'],
  ['GIF', Buffer.from('GIF89a000000'), 'image/gif', 'proof.gif'],
  ['MP4', Buffer.from([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, 0, 0, 0, 0]), 'video/mp4', 'proof.mp4'],
  ['WebM', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]), 'video/webm', 'proof.webm'],
  ['PDF', Buffer.from('%PDF-1.7xxxx'), 'application/pdf', 'proof.pdf'],
  ['DOCX', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0]), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'proof.docx'],
  ['DOC', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]), 'application/msword', 'proof.doc'],
] as const;

describe('trade attachment binary allowlist', () => {
  test.each(fixtures)('%s accepts a matching signature, MIME type, and extension', (_name, buffer, mime, filename) => {
    expect(validateTradeAttachmentBytes(buffer, mime, filename)).not.toBeNull();
  });

  test('assigns server-side media categories instead of trusting caller metadata', () => {
    expect(validateTradeAttachmentBytes(fixtures[0][1], fixtures[0][2], fixtures[0][3])?.mediaType).toBe('image');
    expect(validateTradeAttachmentBytes(fixtures[4][1], fixtures[4][2], fixtures[4][3])?.mediaType).toBe('video');
    expect(validateTradeAttachmentBytes(fixtures[6][1], fixtures[6][2], fixtures[6][3])?.mediaType).toBe('document');
  });

  test.each([
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'proof.svg'],
    ['HTML with image MIME', Buffer.from('<html><script>alert(1)</script></html>'), 'image/png', 'proof.png'],
    ['Executable', Buffer.from('MZxxxxxxxxxx'), 'application/octet-stream', 'proof.exe'],
    ['PDF with spoofed PNG MIME', Buffer.from('%PDF-1.7xxxx'), 'image/png', 'proof.png'],
    ['PDF with spoofed PNG extension', Buffer.from('%PDF-1.7xxxx'), 'application/pdf', 'proof.png'],
    ['JPEG with spoofed extension', Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'image/jpeg', 'proof.png'],
  ])('%s is rejected', (_name, buffer, mime, filename) => {
    expect(validateTradeAttachmentBytes(buffer, mime, filename)).toBeNull();
  });

  test('rejects zero-length and over-limit uploads', () => {
    expect(validateTradeAttachmentBytes(Buffer.alloc(0), 'application/pdf', 'empty.pdf')).toBeNull();
    expect(validateTradeAttachmentBytes(Buffer.alloc(32 * 1024 * 1024 + 1), 'application/pdf', 'large.pdf')).toBeNull();
  });

  test('detects actual raster signatures independently of caller MIME values', () => {
    expect(detectSafeRasterImageMime(fixtures[0][1])).toBe('image/jpeg');
    expect(detectSafeRasterImageMime(fixtures[1][1])).toBe('image/png');
    expect(detectSafeRasterImageMime(fixtures[2][1])).toBe('image/webp');
    expect(detectSafeRasterImageMime(fixtures[3][1])).toBe('image/gif');
    expect(detectSafeRasterImageMime(Buffer.from('<svg/>'))).toBeNull();
  });
});
