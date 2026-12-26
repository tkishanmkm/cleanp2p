/** Maximum UTF-8 response size accepted for one serialized transaction hex body. */
export const MAX_UTXO_TRANSACTION_HEX_LENGTH = 8 * 1024 * 1024;

/** Validate byte-aligned hexadecimal input without backtracking regular expressions. */
export function isValidHexBytes(value: string, maxLength: number): boolean {
  if (!Number.isSafeInteger(maxLength) || maxLength < 2 || value.length === 0 ||
      value.length > maxLength || value.length % 2 !== 0) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const isDigit = code >= 48 && code <= 57;
    const isUpperHex = code >= 65 && code <= 70;
    const isLowerHex = code >= 97 && code <= 102;
    if (!isDigit && !isUpperHex && !isLowerHex) return false;
  }
  return true;
}

/** Read an HTTP response under a strict byte budget; cancel oversized streams. */
export async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new Error('A positive bounded response size is required.');
  }
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null) {
    const parsedLength = Number(declaredLength);
    if (Number.isSafeInteger(parsedLength) && parsedLength > maxBytes) {
      throw new Error('Remote transaction response exceeds the configured size limit.');
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error('Remote transaction response exceeds the configured size limit.');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let completed = false;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        completed = true;
        break;
      }
      totalBytes += chunk.value.byteLength;
      if (totalBytes > maxBytes) {
        throw new Error('Remote transaction response exceeds the configured size limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    if (!completed) {
      try {
        await reader.cancel();
      } catch {
        // Preserve the original read/size error.
      }
    }
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}
