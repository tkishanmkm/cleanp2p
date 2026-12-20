/**
 * Multiply two positive decimal values without binary floating-point
 * arithmetic, then conservatively round the result upward to a fixed scale.
 *
 * The right operand may use scientific notation because String(number) uses
 * exponent notation for sufficiently small/large live market prices.
 */
export function multiplyPositiveDecimalStringsCeil(
  left: string,
  right: string,
  fractionDigits: number,
): string {
  if (
    !Number.isSafeInteger(fractionDigits) ||
    fractionDigits < 0 ||
    fractionDigits > 18
  ) {
    throw new RangeError('Invalid decimal output precision.');
  }

  const parsePositiveDecimal = (value: string, allowExponent: boolean): { coefficient: bigint; scale: number } => {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
      throw new TypeError('A bounded positive decimal string is required.');
    }

    // Parse the bounded decimal grammar in one linear pass. This avoids
    // ambiguous regex backtracking on caller-controlled financial input.
    let index = 0;
    const readDigits = (): string | null => {
      const start = index;
      while (index < value.length) {
        const code = value.charCodeAt(index);
        if (code < 48 || code > 57) break;
        index += 1;
      }
      return index > start ? value.slice(start, index) : null;
    };

    const integerPart = readDigits();
    if (integerPart === null) {
      throw new TypeError('A positive decimal value is required.');
    }

    let fractionPart = '';
    if (value.charCodeAt(index) === 46) {
      index += 1;
      const parsedFraction = readDigits();
      if (parsedFraction === null) {
        throw new TypeError('A positive decimal value is required.');
      }
      fractionPart = parsedFraction;
    }

    let exponentPart: string | null = null;
    const exponentMarker = value.charCodeAt(index);
    if (exponentMarker === 69 || exponentMarker === 101) {
      index += 1;
      let exponentSign = '';
      const exponentSignCode = value.charCodeAt(index);
      if (exponentSignCode === 43 || exponentSignCode === 45) {
        exponentSign = exponentSignCode === 43 ? '+' : '-';
        index += 1;
      }

      const exponentDigits = readDigits();
      if (exponentDigits === null) {
        throw new TypeError('A positive decimal value is required.');
      }
      exponentPart = exponentSign + exponentDigits;
    }

    if (index !== value.length) {
      throw new TypeError('A positive decimal value is required.');
    }

    if (!allowExponent && exponentPart !== null) {
      throw new TypeError('The amount operand must use plain decimal notation.');
    }

    const exponent = exponentPart === null ? 0 : Number(exponentPart);
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
      throw new RangeError('Decimal exponent is outside the supported range.');
    }

    let digits = (integerPart + fractionPart).replace(/^0+(?=\d)/, '');
    if (/^0+$/.test(digits)) {
      throw new RangeError('Both decimal operands must be positive.');
    }
    let scale = fractionPart.length - exponent;

    if (scale < 0) {
      digits += '0'.repeat(-scale);
      scale = 0;
    }

    while (scale > 0 && digits.endsWith('0')) {
      digits = digits.slice(0, -1);
      scale -= 1;
    }

    if (digits.length > 128 || scale > 120) {
      throw new RangeError('Decimal precision exceeds the supported range.');
    }

    const coefficient = BigInt(digits);
    if (coefficient <= 0n) {
      throw new RangeError('Both decimal operands must be positive.');
    }

    return { coefficient, scale };
  };

  const leftValue = parsePositiveDecimal(left, false);
  const rightValue = parsePositiveDecimal(right, true);
  const coefficient = leftValue.coefficient * rightValue.coefficient;
  const scale = leftValue.scale + rightValue.scale;
  if (scale > 120) {
    throw new RangeError('Combined decimal precision exceeds the supported range.');
  }

  const targetScale = fractionDigits;
  let scaledUnits: bigint;

  if (scale <= targetScale) {
    scaledUnits = coefficient * (10n ** BigInt(targetScale - scale));
  } else {
    const divisor = 10n ** BigInt(scale - targetScale);
    const quotient = coefficient / divisor;
    const remainder = coefficient % divisor;
    scaledUnits = quotient + (remainder > 0n ? 1n : 0n);
  }

  if (targetScale === 0) return scaledUnits.toString();

  const scaleFactor = 10n ** BigInt(targetScale);
  const whole = scaledUnits / scaleFactor;
  const fraction = (scaledUnits % scaleFactor).toString().padStart(targetScale, '0');
  return whole.toString() + '.' + fraction;
}
