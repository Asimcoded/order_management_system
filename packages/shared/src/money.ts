/**
 * Money is ALWAYS an integer number of paise (1 rupee = 100 paise).
 * Never use floating-point rupees for arithmetic: 0.1 + 0.2 !== 0.3.
 */
export type Paise = number;

export class MoneyError extends Error {
  override name = 'MoneyError';
}

/** Throws unless `value` is a safe integer amount of paise. */
export function assertPaise(value: number, label = 'amount'): asserts value is Paise {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(`${label} must be an integer number of paise, got ${value}`);
  }
}

/**
 * Parse a rupee amount typed by a person or stored as text ("157", "157.5", "₹1,57,000.50")
 * into paise without ever going through a float.
 */
export function rupeesToPaise(input: string | number): Paise {
  const text = String(input).replace(/[₹,\s]/g, '');
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) {
    throw new MoneyError(`Not a valid rupee amount: "${String(input)}"`);
  }
  const [, sign, whole = '0', fraction = ''] = match;
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  assertPaise(paise);
  return sign ? -paise : paise;
}

/** Paise → plain decimal string, e.g. 16486 → "164.86". */
export function paiseToRupeesString(paise: Paise): string {
  assertPaise(paise);
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** Indian formatting with lakh/crore grouping, e.g. 12345600 → "₹1,23,456.00". */
export function formatINR(paise: Paise): string {
  assertPaise(paise);
  // Division by 100 is exact for display purposes (at most 2 decimal places).
  return inrFormatter.format(paise / 100);
}

/**
 * Integer division rounded half-up (away from zero for .5), e.g. 3925/1000 → 4.
 * Used for every tax/percentage calculation so results are deterministic.
 */
export function divideRoundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator === 0) {
    throw new MoneyError(`Invalid division ${numerator}/${denominator}`);
  }
  const sign = Math.sign(numerator) * Math.sign(denominator);
  const n = Math.abs(numerator);
  const d = Math.abs(denominator);
  return sign * Math.floor((2 * n + d) / (2 * d));
}

/**
 * Percentage of an amount expressed in basis points (1% = 100 bp, 2.5% = 250 bp), rounded half-up.
 * e.g. percentOf(15700, 250) → 393 (₹157 × 2.5% = ₹3.925 → ₹3.93).
 */
export function percentOf(amount: Paise, basisPoints: number): Paise {
  assertPaise(amount);
  return divideRoundHalfUp(amount * basisPoints, 10_000);
}

/** Round to the nearest whole rupee (half-up). Returns the rounded total and the round-off line. */
export function roundToRupee(amount: Paise): { total: Paise; roundOff: Paise } {
  assertPaise(amount);
  const total = divideRoundHalfUp(amount, 100) * 100;
  return { total, roundOff: total - amount };
}

export function sumPaise(values: readonly Paise[]): Paise {
  let total = 0;
  for (const v of values) {
    assertPaise(v);
    total += v;
  }
  assertPaise(total, 'sum');
  return total;
}
