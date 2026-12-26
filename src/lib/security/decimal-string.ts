/** Validate a plain, non-exponent decimal string with bounded precision. */
export function isCanonicalDecimalString(
  value: unknown,
  options: { maxLength?: number; maxIntegerDigits?: number; maxFractionDigits?: number } = {}
): value is string {
  if (typeof value !== 'string') return false;
  const maxLength = options.maxLength ?? 32;
  const maxIntegerDigits = options.maxIntegerDigits ?? 18;
  const maxFractionDigits = options.maxFractionDigits ?? 18;
  if (value.length === 0 || value.length > maxLength) return false;

  const dot = value.indexOf('.');
  if (dot >= 0 && value.indexOf('.', dot + 1) >= 0) return false;
  const integerPart = dot < 0 ? value : value.slice(0, dot);
  const fractionPart = dot < 0 ? '' : value.slice(dot + 1);
  if (integerPart.length === 0 || integerPart.length > maxIntegerDigits) return false;
  if (integerPart.length > 1 && integerPart.charCodeAt(0) === 48) return false;
  for (let i = 0; i < integerPart.length; i += 1) {
    const code = integerPart.charCodeAt(i);
    if (code < 48 || code > 57) return false;
  }
  if (dot >= 0) {
    if (fractionPart.length === 0 || fractionPart.length > maxFractionDigits) return false;
    for (let i = 0; i < fractionPart.length; i += 1) {
      const code = fractionPart.charCodeAt(i);
      if (code < 48 || code > 57) return false;
    }
  }
  return true;
}
