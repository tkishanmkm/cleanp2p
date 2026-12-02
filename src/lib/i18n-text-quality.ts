export function isLikelyCorruptedTranslation(value: string): boolean {
  if (/\uFFFD|\?{2,}/u.test(value)) return true;
  if (/[\u00C3\u00C2][\u0080-\u00FF]|\u00E2\u20AC|\u00EF\u00BF\u00BD/u.test(value)) return true;
  // A question mark between letters is a lost character, not punctuation.
  if (/\p{L}\?(?=\p{L})/u.test(value)) return true;
  return false;
}
