/**
 * Pricing & GST engine (TASKS P3-02, PROJECT_PLAN §8.5). Pure functions on integer paise, used
 * identically by the POS (also offline), the website and the API — so a bill always matches.
 *
 *  - Discounts are applied BEFORE tax (they reduce the taxable value).
 *  - Prices may include GST (reverse-calculated) or exclude it (added on top), per outlet.
 *  - Tax is worked out per GST rate on the whole bill, then shared out to the lines, so the
 *    bill-level figures are exact and the lines always add up to them.
 *  - Exclusive prices: CGST and SGST are each rate/2 of the taxable value, rounded half-up.
 *    Inclusive prices: the total is fixed, so tax = total − taxable, split CGST ≥ SGST by ≤ 1 paisa.
 *  - Service charge (optional, removable) is on the pre-tax value and taxed at the outlet's rate.
 *  - The payable total is rounded to the rupee with a separate round-off line.
 *  - Composition and unregistered outlets charge no GST: Bill of Supply / plain bill, no tax lines.
 */
import { MoneyError, divideRoundHalfUp, percentOf, roundToRupee, type Paise } from './money';
import type { GstRegistrationType } from './api-types';

export type DocType = 'TAX_INVOICE' | 'BILL_OF_SUPPLY' | 'BILL';

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  TAX_INVOICE: 'Tax Invoice',
  BILL_OF_SUPPLY: 'Bill of Supply',
  BILL: 'Bill',
};

/** Printed on every Bill of Supply from a composition outlet (CGST Rule 5(1)(g)). */
export const COMPOSITION_DECLARATION =
  'Composition taxable person, not eligible to collect tax on supplies';

export const MAX_DISCOUNT_BP = 10_000;

export function docTypeFor(registration: GstRegistrationType): DocType {
  if (registration === 'REGULAR') return 'TAX_INVOICE';
  if (registration === 'COMPOSITION') return 'BILL_OF_SUPPLY';
  return 'BILL';
}

export type BillDiscount =
  | { type: 'PERCENT'; /** basis points, 1000 = 10% */ value: number }
  | { type: 'FLAT'; /** paise */ value: number };

export interface BillLineInput {
  quantity: number;
  /** Menu price of one unit including sizes and add-ons, as the outlet shows it */
  unitPricePaise: Paise;
  /** 500 = 5%; 0 = exempt / nil-rated */
  taxRateBp: number;
}

export interface BillInput {
  lines: readonly BillLineInput[];
  pricesIncludeTax: boolean;
  registration: GstRegistrationType;
  discount?: BillDiscount | null;
  /** 0 or undefined = no service charge */
  serviceChargeBp?: number;
  /** GST rate applied to the service charge (the outlet's default class, normally 5%) */
  serviceChargeTaxRateBp?: number;
  /** IGST instead of CGST + SGST (inter-state; normally never for restaurants) */
  interState?: boolean;
}

export interface TaxSplit {
  taxablePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  igstPaise: Paise;
}

export interface BillLine extends TaxSplit {
  quantity: number;
  unitPricePaise: Paise;
  /** quantity × unit price, as on the menu */
  grossPaise: Paise;
  /** This line's share of the bill discount (same basis as gross) */
  discountPaise: Paise;
  /** Rate actually charged (0 on composition / unregistered bills) */
  taxRateBp: number;
  /** taxable + tax */
  totalPaise: Paise;
}

export interface TaxRateSummary extends TaxSplit {
  rateBp: number;
}

export interface Bill extends TaxSplit {
  docType: DocType;
  lines: BillLine[];
  /** Sum of line gross amounts (menu prices × quantities) */
  subtotalPaise: Paise;
  discountPaise: Paise;
  serviceChargePaise: Paise;
  /** Tax on the service charge (included in cgst/sgst/igst totals) */
  serviceChargeTax: TaxSplit;
  taxPaise: Paise;
  /** Total before rounding */
  grossTotalPaise: Paise;
  roundOffPaise: Paise;
  /** Amount to pay */
  totalPaise: Paise;
  /** Taxable value and tax per GST rate (items + service charge), for the bill footer and GSTR-1 */
  taxSummary: TaxRateSummary[];
}

export class BillError extends MoneyError {
  override name = 'BillError';
}

/** Splits `total` across `weights` exactly (largest remainder), e.g. a discount across lines. */
export function allocate(total: Paise, weights: readonly number[]): Paise[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (total === 0 || sum === 0) return weights.map(() => 0);
  const shares = weights.map((w) => Math.floor((total * w) / sum));
  const rest = total - shares.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, i) => ({ i, remainder: (total * w) % sum }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (let k = 0; k < rest; k++) shares[order[k % order.length]!.i]! += 1;
  return shares;
}

/** Tax on an amount that excludes it: each half (or IGST) rounded half-up separately. */
export function taxOnExclusive(taxable: Paise, rateBp: number, interState = false): TaxSplit {
  if (interState) {
    return {
      taxablePaise: taxable,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: percentOf(taxable, rateBp),
    };
  }
  const half = divideRoundHalfUp(taxable * rateBp, 20_000);
  return { taxablePaise: taxable, cgstPaise: half, sgstPaise: half, igstPaise: 0 };
}

/** Splits an amount that includes tax into taxable value + tax; the amount itself never changes. */
export function taxOnInclusive(amount: Paise, rateBp: number, interState = false): TaxSplit {
  const taxable = divideRoundHalfUp(amount * 10_000, 10_000 + rateBp);
  const tax = amount - taxable;
  if (interState) return { taxablePaise: taxable, cgstPaise: 0, sgstPaise: 0, igstPaise: tax };
  const cgst = divideRoundHalfUp(tax, 2);
  return { taxablePaise: taxable, cgstPaise: cgst, sgstPaise: tax - cgst, igstPaise: 0 };
}

function checkLine(line: BillLineInput): void {
  if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) {
    throw new BillError('Quantity must be a whole number of at least 1');
  }
  if (!Number.isSafeInteger(line.unitPricePaise) || line.unitPricePaise < 0) {
    throw new BillError('Prices must be whole paise and not negative');
  }
  if (!Number.isSafeInteger(line.taxRateBp) || line.taxRateBp < 0 || line.taxRateBp > 10_000) {
    throw new BillError('Invalid tax rate');
  }
}

/** The discount in paise for a subtotal. Throws when it is larger than the subtotal (TC-ORD-12). */
export function discountAmount(subtotal: Paise, discount?: BillDiscount | null): Paise {
  if (!discount || discount.value === 0) return 0;
  if (!Number.isSafeInteger(discount.value) || discount.value < 0) {
    throw new BillError('Discount must be a positive whole amount');
  }
  if (discount.type === 'PERCENT') {
    if (discount.value > MAX_DISCOUNT_BP) throw new BillError('Discount can’t be more than 100%');
    return percentOf(subtotal, discount.value);
  }
  if (discount.value > subtotal) throw new BillError('Discount can’t be more than the bill');
  return discount.value;
}

/** Discount as basis points of the subtotal (for checking a role's limit), rounded up. */
export function discountBp(subtotal: Paise, discount: Paise): number {
  if (discount <= 0) return 0;
  if (subtotal <= 0) return MAX_DISCOUNT_BP;
  return Math.ceil((discount * 10_000) / subtotal);
}

export function calculateBill(input: BillInput): Bill {
  input.lines.forEach(checkLine);
  const docType = docTypeFor(input.registration);
  const charges = docType === 'TAX_INVOICE';
  const interState = !!input.interState;

  const gross = input.lines.map((l) => l.unitPricePaise * l.quantity);
  const subtotal = gross.reduce((a, b) => a + b, 0);
  const discount = discountAmount(subtotal, input.discount);
  const lineDiscounts = allocate(discount, gross);
  const net = gross.map((g, i) => g - lineDiscounts[i]!);
  const rates = input.lines.map((l) => (charges ? l.taxRateBp : 0));

  // Tax per rate on the whole bill, then shared out to that rate's lines.
  const splits: TaxSplit[] = net.map(() => ({
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
  }));
  const summary = new Map<number, TaxSplit>();
  for (const rate of [...new Set(rates)]) {
    const idx = rates.flatMap((r, i) => (r === rate ? [i] : []));
    const amount = idx.reduce((s, i) => s + net[i]!, 0);
    const group = input.pricesIncludeTax
      ? taxOnInclusive(amount, rate, interState)
      : taxOnExclusive(amount, rate, interState);
    const weights = idx.map((i) => net[i]!);
    for (const key of ['taxablePaise', 'cgstPaise', 'sgstPaise', 'igstPaise'] as const) {
      allocate(group[key], weights).forEach((share, k) => (splits[idx[k]!]![key] = share));
    }
    summary.set(rate, group);
  }

  // Service charge: on the value of the food before tax; GST on top at the outlet's rate.
  const itemsTaxable = splits.reduce((s, t) => s + t.taxablePaise, 0);
  const serviceChargePaise = input.serviceChargeBp
    ? percentOf(itemsTaxable, input.serviceChargeBp)
    : 0;
  const scRate = charges ? (input.serviceChargeTaxRateBp ?? 500) : 0;
  const serviceChargeTax = taxOnExclusive(serviceChargePaise, scRate, interState);
  if (serviceChargePaise > 0) {
    const existing = summary.get(scRate) ?? {
      taxablePaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
    };
    summary.set(scRate, {
      taxablePaise: existing.taxablePaise + serviceChargeTax.taxablePaise,
      cgstPaise: existing.cgstPaise + serviceChargeTax.cgstPaise,
      sgstPaise: existing.sgstPaise + serviceChargeTax.sgstPaise,
      igstPaise: existing.igstPaise + serviceChargeTax.igstPaise,
    });
  }

  const lines: BillLine[] = input.lines.map((l, i) => {
    const s = splits[i]!;
    return {
      quantity: l.quantity,
      unitPricePaise: l.unitPricePaise,
      grossPaise: gross[i]!,
      discountPaise: lineDiscounts[i]!,
      taxRateBp: rates[i]!,
      ...s,
      totalPaise: s.taxablePaise + s.cgstPaise + s.sgstPaise + s.igstPaise,
    };
  });

  const taxSummary = [...summary.entries()]
    .map(([rateBp, s]) => ({ rateBp, ...s }))
    .filter((s) => s.taxablePaise > 0)
    .sort((a, b) => a.rateBp - b.rateBp);
  const sum = (key: keyof TaxSplit) => taxSummary.reduce((s, t) => s + t[key], 0);
  const taxablePaise = sum('taxablePaise');
  const cgstPaise = sum('cgstPaise');
  const sgstPaise = sum('sgstPaise');
  const igstPaise = sum('igstPaise');
  const taxPaise = cgstPaise + sgstPaise + igstPaise;
  const grossTotalPaise = taxablePaise + taxPaise;
  const { total, roundOff } = roundToRupee(grossTotalPaise);

  return {
    docType,
    lines,
    subtotalPaise: subtotal,
    discountPaise: discount,
    serviceChargePaise,
    serviceChargeTax,
    taxablePaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    taxPaise,
    grossTotalPaise,
    roundOffPaise: roundOff,
    totalPaise: total,
    taxSummary: charges ? taxSummary : [],
  };
}

/**
 * Splits a refund (an amount the customer gets back, tax included) across the invoice's GST rates
 * in proportion to what was billed, then into taxable value + tax per rate (TC-INV-07).
 */
export function refundBreakup(
  amount: Paise,
  billed: readonly TaxRateSummary[],
  interState = false,
): { lines: TaxRateSummary[]; totals: TaxSplit } {
  const grossPerRate = billed.map((b) => b.taxablePaise + b.cgstPaise + b.sgstPaise + b.igstPaise);
  const shares = billed.length ? allocate(amount, grossPerRate) : [];
  const lines = billed.map((b, i) => ({
    rateBp: b.rateBp,
    ...taxOnInclusive(shares[i]!, b.rateBp, interState),
  }));
  if (!billed.length) {
    lines.push({ rateBp: 0, taxablePaise: amount, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 });
  }
  const sum = (key: keyof TaxSplit) => lines.reduce((s, l) => s + l[key], 0);
  return {
    lines: lines.filter((l) => l.taxablePaise + l.cgstPaise + l.sgstPaise + l.igstPaise > 0),
    totals: {
      taxablePaise: sum('taxablePaise'),
      cgstPaise: sum('cgstPaise'),
      sgstPaise: sum('sgstPaise'),
      igstPaise: sum('igstPaise'),
    },
  };
}

/** Change to give for cash: tendered must cover the amount (TC-PAY-01). */
export function cashChange(amount: Paise, tendered: Paise): Paise {
  if (tendered < amount) throw new BillError('Cash given is less than the amount due');
  return tendered - amount;
}

/** Quick-amount buttons for the cash keypad: exact, then the next round note amounts. */
export function quickCashAmounts(due: Paise): Paise[] {
  const amounts = new Set<Paise>([due]);
  for (const note of [1000, 5000, 10_000, 20_000, 50_000, 200_000]) {
    const rounded = Math.ceil(due / note) * note;
    if (rounded > due) amounts.add(rounded);
    if (amounts.size >= 4) break;
  }
  return [...amounts].sort((a, b) => a - b);
}
