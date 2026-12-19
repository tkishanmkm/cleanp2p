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

    const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
    if (!match) {
      throw new TypeError('A positive decimal value is required.');
    }

    if (!allowExponent && match[3] !== undefined) {
      throw new TypeError('The amount operand must use plain decimal notation.');
    }

    const integerPart = match[1];
    const fractionPart = match[2] ?? '';
    const exponent = match[3] === undefined ? 0 : Number(match[3]);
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
