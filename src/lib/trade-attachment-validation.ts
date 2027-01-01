export type SafeRasterImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export function detectSafeRasterImageMime(buffer: Buffer): SafeRasterImageMime | null {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    buffer.subarray(0, 6).toString('ascii') === 'GIF89a'
  ) {
    return 'image/gif';
  }
  return null;
}

export interface ValidatedTradeAttachment {
  mediaType: 'image' | 'video' | 'document';
  contentType: string;
  extension: string;
}

/**
 * Validate chat upload allowlist types using binary signatures and extension.
 * This is a first-stage type gate; image decoders still validate structure
 * before image transformations or inline rendering.
 */
export function validateTradeAttachmentBytes(
  buffer: Buffer,
  declaredMimeType: string,
  fileName: string,
): ValidatedTradeAttachment | null {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > 32 * 1024 * 1024) return null;

  const mimeType = String(declaredMimeType || '').split(';')[0].trim().toLowerCase();
  const name = String(fileName || '').split(/[\\/]/).pop() || '';
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';

  const imageMime = detectSafeRasterImageMime(buffer);
  if (imageMime) {
    const imageExtensions: Record<SafeRasterImageMime, string[]> = {
      'image/jpeg': ['jpg', 'jpeg'],
      'image/png': ['png'],
      'image/webp': ['webp'],
      'image/gif': ['gif'],
    };
    if (mimeType !== imageMime || !imageExtensions[imageMime].includes(extension)) return null;
    return { mediaType: 'image', contentType: imageMime, extension };
  }

  const isMp4 = buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  const isWebm = buffer.length >= 4 && buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (mimeType === 'video/mp4' && extension === 'mp4' && isMp4) {
    return { mediaType: 'video', contentType: 'video/mp4', extension: 'mp4' };
  }
  if (mimeType === 'video/webm' && extension === 'webm' && isWebm) {
    return { mediaType: 'video', contentType: 'video/webm', extension: 'webm' };
  }

  const isPdf = buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  if (mimeType === 'application/pdf' && extension === 'pdf' && isPdf) {
    return { mediaType: 'document', contentType: 'application/pdf', extension: 'pdf' };
  }

  const isDocx = buffer.length >= 4 &&
    buffer[0] === 0x50 && buffer[1] === 0x4b &&
    buffer[2] === 0x03 && buffer[3] === 0x04;
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
    extension === 'docx' &&
    isDocx
  ) {
    return {
      mediaType: 'document',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      extension: 'docx',
    };
  }

  const isLegacyDoc = buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  if (mimeType === 'application/msword' && extension === 'doc' && isLegacyDoc) {
    return { mediaType: 'document', contentType: 'application/msword', extension: 'doc' };
  }

  return null;
}
