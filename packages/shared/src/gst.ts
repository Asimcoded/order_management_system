/**
 * GST identifiers and outlet billing settings (PROJECT_PLAN §8.5).
 */

/** GST state / union-territory codes (first two digits of a GSTIN). */
export const GST_STATES: Readonly<Record<string, string>> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

export function isGstStateCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(GST_STATES, code);
}

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const GSTIN_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The GSTIN check character (15th) computed from the first 14 characters. */
export function gstinCheckCharacter(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = GSTIN_CHARSET.indexOf(first14[i] ?? '');
    if (value < 0) throw new Error('Invalid GSTIN character');
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARSET[(36 - (sum % 36)) % 36]!;
}

export type GstinProblem = 'format' | 'state' | 'checksum';

/** Validates format, state code and check character. Returns null when valid. */
export function gstinProblem(raw: string): GstinProblem | null {
  const gstin = raw.trim().toUpperCase();
  if (!GSTIN_PATTERN.test(gstin)) return 'format';
  if (!isGstStateCode(gstin.slice(0, 2))) return 'state';
  if (gstinCheckCharacter(gstin.slice(0, 14)) !== gstin[14]) return 'checksum';
  return null;
}

export function isValidGstin(raw: string): boolean {
  return gstinProblem(raw) === null;
}

export const GSTIN_PROBLEM_MESSAGES: Record<GstinProblem, string> = {
  format: 'GSTIN must be 15 characters, e.g. 29ABCDE1234F1Z5',
  state: 'GSTIN starts with an unknown state code',
  checksum: 'GSTIN check digit does not match — please re-check the number',
};

/** FSSAI licence / registration numbers are 14 digits. */
export const FSSAI_PATTERN = /^[0-9]{14}$/;

/** Indian PIN codes: 6 digits, not starting with 0. */
export const PINCODE_PATTERN = /^[1-9][0-9]{5}$/;

// ---------------------------------------------------------------------------
// Invoice numbering (GST rule: at most 16 characters, unique per financial year)
// ---------------------------------------------------------------------------

export const INVOICE_NUMBER_MAX_LENGTH = 16;
export const INVOICE_SEQUENCE_DIGITS = 6;
/** {prefix}/{yy-yy}/{000123} → prefix may use 16 − 1 − 5 − 1 − 6 = 3 characters. */
export const INVOICE_PREFIX_MAX_LENGTH =
  INVOICE_NUMBER_MAX_LENGTH - 1 - 5 - 1 - INVOICE_SEQUENCE_DIGITS;
export const INVOICE_PREFIX_PATTERN = new RegExp(`^[A-Z0-9]{1,${INVOICE_PREFIX_MAX_LENGTH}}$`);

export function formatInvoiceNumber(
  prefix: string,
  financialYear: string,
  sequence: number,
): string {
  return `${prefix}/${financialYear}/${String(sequence).padStart(INVOICE_SEQUENCE_DIGITS, '0')}`;
}
