/**
 * Remove identifying moderator prefixes and private identity strings before
 * a moderator message is returned to trade participants.
 */
export function sanitizeModeratorMessage(text: string): string {
  if (!text) return '';
  let sanitized = text;

  if (sanitized.includes('Moderator Joined') || sanitized.includes('joined the trade discussion')) {
    return 'Wayones Moderator joined the trade.';
  }

  // Parse the legacy [MODERATOR - identity]: prefix without a backtracking regex.
  const upperPrefix = sanitized.slice(0, 10).toUpperCase();
  if (upperPrefix === '[MODERATOR') {
    const next = sanitized.charAt(10);
    if (next === ']' || next === ' ' || next === '\t' || next === '\r' || next === '\n') {
      const delimiter = sanitized.indexOf(']:');
      if (delimiter >= 10 && delimiter <= 160) {
        sanitized = sanitized.slice(delimiter + 2).trimStart();
      }
    }
  }

  // Hide email addresses and explicit moderator decision identities.
  sanitized = sanitized.replace(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/gi, '[protected]');
  sanitized = sanitized.replace(/Resolved by [^:]+:\s*/i, '');
  return sanitized.trim();
}
