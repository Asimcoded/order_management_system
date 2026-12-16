import { describe, expect, it } from 'vitest';
import {
  INVOICE_NUMBER_MAX_LENGTH,
  INVOICE_PREFIX_MAX_LENGTH,
  INVOICE_PREFIX_PATTERN,
  formatInvoiceNumber,
  gstinCheckCharacter,
  gstinProblem,
  isValidGstin,
} from './gst';

/** Builds a structurally valid GSTIN with a correct check character. */
function makeGstin(state: string, pan = 'ABCDE1234F', entity = '1'): string {
  const first14 = `${state}${pan}${entity}Z`;
  return first14 + gstinCheckCharacter(first14);
}

describe('GSTIN (TC-GST-13)', () => {
  it('accepts the GSTN published sample GSTIN', () => {
    expect(isValidGstin('27AAPFU0939F1ZV')).toBe(true);
  });

  it('accepts generated GSTINs and lower-case input', () => {
    const gstin = makeGstin('29');
    expect(isValidGstin(gstin)).toBe(true);
    expect(isValidGstin(gstin.toLowerCase())).toBe(true);
  });

  it('rejects a wrong check character', () => {
    const gstin = makeGstin('29');
    const wrong = gstin.slice(0, 14) + (gstin[14] === 'A' ? 'B' : 'A');
    expect(gstinProblem(wrong)).toBe('checksum');
  });

  it('rejects bad length and format', () => {
    expect(gstinProblem('27AAPFU0939F1Z')).toBe('format');
    expect(gstinProblem('27AAPFU0939F1XV')).toBe('format'); // 14th must be Z
  });

  it('rejects unknown state codes', () => {
    expect(gstinProblem(makeGstin('99'))).toBe('state');
    expect(gstinProblem(makeGstin('28'))).toBe('state'); // old Andhra Pradesh code, retired
  });
});

describe('invoice numbers (TC-INV-01, TC-INV-05)', () => {
  it('fits a 3-character prefix into exactly 16 characters', () => {
    expect(INVOICE_PREFIX_MAX_LENGTH).toBe(3);
    const n = formatInvoiceNumber('MG1', '26-27', 1);
    expect(n).toBe('MG1/26-27/000001');
    expect(n).toHaveLength(INVOICE_NUMBER_MAX_LENGTH);
  });

  it('allows only short upper-case prefixes', () => {
    expect(INVOICE_PREFIX_PATTERN.test('MG1')).toBe(true);
    expect(INVOICE_PREFIX_PATTERN.test('MG01')).toBe(false);
    expect(INVOICE_PREFIX_PATTERN.test('mg1')).toBe(false);
    expect(INVOICE_PREFIX_PATTERN.test('M/1')).toBe(false);
  });
});
