import { describe, expect, it } from 'vitest';
import {
  MoneyError,
  divideRoundHalfUp,
  formatINR,
  paiseToRupeesString,
  percentOf,
  roundToRupee,
  rupeesToPaise,
  sumPaise,
} from './money';

describe('rupeesToPaise', () => {
  it.each([
    ['157', 15700],
    ['157.5', 15750],
    ['157.05', 15705],
    ['₹1,57,000.50', 15700050],
    [' 0.1 ', 10],
    [42, 4200],
    ['-20', -2000],
  ])('parses %s → %i paise', (input, expected) => {
    expect(rupeesToPaise(input)).toBe(expected);
  });

  it.each(['', 'abc', '1.234', '1.2.3', '١٢'])('rejects %j', (input) => {
    expect(() => rupeesToPaise(input)).toThrow(MoneyError);
  });

  it('never suffers float error (0.1 + 0.2)', () => {
    expect(rupeesToPaise('0.1') + rupeesToPaise('0.2')).toBe(rupeesToPaise('0.3'));
  });
});

describe('formatting', () => {
  it('uses Indian lakh/crore grouping', () => {
    expect(formatINR(12345600)).toBe('₹1,23,456.00');
    expect(formatINR(1000000000)).toBe('₹1,00,00,000.00');
  });

  it('prints plain decimal strings', () => {
    expect(paiseToRupeesString(16486)).toBe('164.86');
    expect(paiseToRupeesString(5)).toBe('0.05');
    expect(paiseToRupeesString(-250)).toBe('-2.50');
  });

  it('refuses non-integer paise', () => {
    expect(() => formatINR(10.5)).toThrow(MoneyError);
  });
});

describe('rounding', () => {
  it('divides half-up', () => {
    expect(divideRoundHalfUp(3925, 1000)).toBe(4);
    expect(divideRoundHalfUp(3924, 1000)).toBe(4);
    expect(divideRoundHalfUp(3500, 1000)).toBe(4);
    expect(divideRoundHalfUp(3499, 1000)).toBe(3);
    expect(divideRoundHalfUp(-3500, 1000)).toBe(-4);
  });

  it('computes 2.5% of ₹157 as ₹3.93 (TC-GST-05 component)', () => {
    expect(percentOf(15700, 250)).toBe(393);
  });

  it('computes 2.5% of ₹200 as ₹5.00 (TC-GST-01 component)', () => {
    expect(percentOf(20000, 250)).toBe(500);
  });

  it('rounds totals to the rupee with a round-off line', () => {
    expect(roundToRupee(16486)).toEqual({ total: 16500, roundOff: 14 });
    expect(roundToRupee(22050)).toEqual({ total: 22100, roundOff: 50 });
    expect(roundToRupee(21049)).toEqual({ total: 21000, roundOff: -49 });
    expect(roundToRupee(21000)).toEqual({ total: 21000, roundOff: 0 });
  });

  it('round-off always reconciles (property check)', () => {
    for (let amount = 0; amount < 100_000; amount += 7) {
      const { total, roundOff } = roundToRupee(amount);
      expect(total % 100).toBe(0);
      expect(amount + roundOff).toBe(total);
      expect(Math.abs(roundOff)).toBeLessThanOrEqual(50);
    }
  });

  it('sums integer paise only', () => {
    expect(sumPaise([100, 250, 5])).toBe(355);
    expect(() => sumPaise([100, 0.5])).toThrow(MoneyError);
  });
});
