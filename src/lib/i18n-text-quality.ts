export function isLikelyCorruptedTranslation(value: string): boolean {
  if (/\uFFFD|\?{2,}/u.test(value)) return true;
  if (/[\u00C3\u00C2][\u0080-\u00FF]|\u00E2\u20AC|\u00EF\u00BF\u00BD/u.test(value)) return true;

  // A question mark between letters is a lost character, not punctuation.
  if (/\p{L}\?(?=\p{L})/u.test(value)) return true;

  // Windows/legacy code-page damage also replaces accented or initial
  // characters with a single question mark followed by a space or word.
  // Keep ordinary sentence-ending question marks (including inverted
  // Spanish question marks) valid.
  if (/(?:^\?[\p{L}]|\p{L}\?\s+\p{Ll}|\s\?\s+\p{Ll}|\s\?[\p{Ll}])/u.test(value)) {
    return true;
  }

  return false;
}
