/**
 * Helpers to prevent PostgREST filter/operator injection when building `.or(...)`
 * expressions from dynamic identifiers or search inputs.
 */

const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Returns a trimmed identifier when it only contains safe identifier characters, otherwise null. */
export function normalizeSafePostgrestIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!SAFE_IDENTIFIER_RE.test(trimmed)) return null;
  return trimmed;
}

/**
 * Strips PostgREST filter delimiters (`,`, `(`, `)`, `*`, `%`, quotes, backslashes,
 * and newlines) from free-text search terms interpolated into `.or(...)` clauses.
 */
export function sanitizePostgrestSearchTerm(value: string, maxLength = 64): string {
  return value
    .replace(/[,()*%\\'"`\r\n]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}
