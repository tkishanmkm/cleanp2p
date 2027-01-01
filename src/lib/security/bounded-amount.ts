/** Strictly validate a positive plain-decimal amount without regex backtracking. */
export function isPositiveDecimalAmount(value: unknown): value is string | number {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const text = String(value).trim();
  if (text.length === 0 || text.length > 128) return false;

  const decimalPoint = text.indexOf('.');
  const integerPart = decimalPoint < 0 ? text : text.slice(0, decimalPoint);
  const fractionPart = decimalPoint < 0 ? '' : text.slice(decimalPoint + 1);
  if (integerPart.length === 0 || (decimalPoint >= 0 && fractionPart.length === 0)) return false;
  if (integerPart.length > 1 && integerPart.charCodeAt(0) === 48) return false;

  const isDigits = (part: string): boolean => {
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code < 48 || code > 57) return false;
    }
    return true;
  };
  if (!isDigits(integerPart) || (fractionPart.length > 0 && !isDigits(fractionPart))) return false;

  try {
    return BigInt(integerPart + fractionPart) > 0n;
  } catch {
    return false;
  }
}

export interface PlainDecimalParts {
  whole: string;
  fraction: string;
}

/** Parse a bounded, unsigned base-10 decimal with explicit precision and leading-zero policy. */
export function parsePlainDecimalParts(
  input: string,
  options: { maxLength?: number; maxDecimals: number; canonicalWhole?: boolean },
): PlainDecimalParts | null {
  const maxLength = options.maxLength ?? 128;
  const maxDecimals = options.maxDecimals;
  if (typeof input !== 'string' || input.length === 0 ||
      !Number.isSafeInteger(maxLength) || maxLength < 1 || input.length > maxLength ||
      !Number.isSafeInteger(maxDecimals) || maxDecimals < 0 || maxDecimals > 36) {
    return null;
  }

  let separator = -1;
  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    if (code === 46) {
      if (separator !== -1) return null;
      separator = index;
      continue;
    }
    if (code < 48 || code > 57) return null;
  }

  const wholeLength = separator === -1 ? input.length : separator;
  const fractionLength = separator === -1 ? 0 : input.length - separator - 1;
  if (wholeLength === 0 || (separator !== -1 && fractionLength === 0) || fractionLength > maxDecimals) {
    return null;
  }
  const whole = separator === -1 ? input : input.slice(0, separator);
  if (options.canonicalWhole && whole.length > 1 && whole.charCodeAt(0) === 48) return null;
  return { whole, fraction: separator === -1 ? '' : input.slice(separator + 1) };
}
