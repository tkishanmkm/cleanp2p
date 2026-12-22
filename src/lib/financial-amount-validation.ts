import { parsePlainDecimalParts } from '@/lib/security/bounded-amount';

export interface StrictDecimalAmount {
  decimal: string;
  value: number;
}

export interface StrictDecimalOptions {
  maxDecimals: number;
  maxIntegerDigits?: number;
  allowZero?: boolean;
}

/**
 * Accept only exact base-10 decimal strings at financial API boundaries.
 * Numeric JSON values are deliberately rejected because JSON.parse erases
 * exponent spelling and may already have rounded a large decimal.
 */
export function parseStrictDecimalAmount(
  input: unknown,
  options: StrictDecimalOptions,
): StrictDecimalAmount | null {
  const maxDecimals = options.maxDecimals;
  const maxIntegerDigits = options.maxIntegerDigits ?? 18;
  const allowZero = options.allowZero ?? false;

  if (
    typeof input !== 'string' ||
    !Number.isSafeInteger(maxDecimals) ||
    maxDecimals < 0 ||
    maxDecimals > 18 ||
    !Number.isSafeInteger(maxIntegerDigits) ||
    maxIntegerDigits < 1 ||
    maxIntegerDigits > 36 ||
    input.length === 0 ||
    input.length > maxIntegerDigits + maxDecimals + 1 ||
    input !== input.trim()
  ) {
    return null;
  }

  const parts = parsePlainDecimalParts(input, {
    maxLength: maxIntegerDigits + maxDecimals + 1,
    maxDecimals,
  });
  if (!parts) return null;

  const rawWhole = parts.whole;
  const fraction = parts.fraction;
  if (rawWhole.length > maxIntegerDigits || fraction.length > maxDecimals) {
    return null;
  }

  const whole = rawWhole.replace(/^0+(?=\d)/, '');
  const decimal = fraction.length > 0 ? whole + '.' + fraction : whole;

  let scaled: bigint;
  try {
    scaled = BigInt(whole + fraction.padEnd(maxDecimals, '0'));
  } catch {
    return null;
  }

  if (allowZero ? scaled < 0n : scaled <= 0n) return null;

  const value = Number(decimal);
  if (!Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    return null;
  }

  // JavaScript Number must be able to round-trip this exact decimal at its
  // declared scale. This prevents a valid-looking 18-place string from being
  // silently rounded before any numeric precheck or balance calculation.
  if (value.toFixed(fraction.length) !== decimal) {
    return null;
  }

  return { decimal, value };
}

/** Format a calculated amount only after applying an explicit rounding rule. */
export function formatStrictDecimalAmount(value: number, maxDecimals: number): string | null {
  if (
    !Number.isFinite(value) ||
    value <= 0 ||
    !Number.isSafeInteger(maxDecimals) ||
    maxDecimals < 0 ||
    maxDecimals > 18
  ) {
    return null;
  }

  const fixed = value.toFixed(maxDecimals);
  const parsed = parseStrictDecimalAmount(fixed, { maxDecimals });
  return parsed?.decimal ?? null;
}

/**
 * Exact positive decimal validation for chain-ingest/deposit evidence.
 * Unlike parseStrictDecimalAmount, this does not project to Number at all:
 * it preserves valid 18-decimal token units exactly with BigInt arithmetic.
 */
export function parseExactPositiveDecimalString(input: unknown, maxDecimals: number): string | null {
  if (
    typeof input !== 'string' ||
    input.length === 0 ||
    input.length > 128 ||
    input.trim() !== input ||
    !Number.isSafeInteger(maxDecimals) ||
    maxDecimals < 0 ||
    maxDecimals > 18
  ) {
    return null;
  }

  const parts = parsePlainDecimalParts(input, {
    maxLength: 128,
    maxDecimals,
    canonicalWhole: true,
  });
  if (!parts) return null;

  const whole = parts.whole;
  const fraction = parts.fraction;
  if (fraction.length > maxDecimals) return null;

  try {
    const scaled = BigInt(whole + fraction.padEnd(maxDecimals, '0'));
    return scaled > 0n ? input : null;
  } catch {
    return null;
  }
}
