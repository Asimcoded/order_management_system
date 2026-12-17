import { describe, expect, it } from 'vitest';
import {
  BillError,
  allocate,
  calculateBill,
  cashChange,
  discountBp,
  quickCashAmounts,
  refundBreakup,
  type BillInput,
} from './billing';

const regular = (lines: BillInput['lines'], extra: Partial<BillInput> = {}) =>
  calculateBill({ lines, pricesIncludeTax: false, registration: 'REGULAR', ...extra });
const line = (unitPricePaise: number, quantity = 1, taxRateBp = 500) => ({
  unitPricePaise,
  quantity,
  taxRateBp,
});

describe('GST engine (TC-GST)', () => {
  it('TC-GST-01 exclusive 5%: 2 × ₹100', () => {
    const bill = regular([line(10000, 2)]);
    expect(bill).toMatchObject({
      docType: 'TAX_INVOICE',
      taxablePaise: 20000,
      cgstPaise: 500,
      sgstPaise: 500,
      totalPaise: 21000,
      roundOffPaise: 0,
    });
  });

  it('TC-GST-02 inclusive 5%: ₹105', () => {
    const bill = regular([line(10500)], { pricesIncludeTax: true });
    expect(bill).toMatchObject({
      taxablePaise: 10000,
      cgstPaise: 250,
      sgstPaise: 250,
      totalPaise: 10500,
    });
  });

  it('TC-GST-03 inclusive 5%: ₹150', () => {
    const bill = regular([line(15000)], { pricesIncludeTax: true });
    expect(bill).toMatchObject({
      taxablePaise: 14286,
      cgstPaise: 357,
      sgstPaise: 357,
      totalPaise: 15000,
    });
  });

  it('TC-GST-04 inclusive 5%: ₹130 (odd-paisa tax)', () => {
    const bill = regular([line(13000)], { pricesIncludeTax: true });
    expect(bill).toMatchObject({
      taxablePaise: 12381,
      cgstPaise: 310,
      sgstPaise: 309,
      totalPaise: 13000,
    });
  });

  it('TC-GST-05 exclusive 5%: taxable ₹157 rounds up to ₹165', () => {
    const bill = regular([line(15700)]);
    expect(bill).toMatchObject({
      cgstPaise: 393,
      sgstPaise: 393,
      grossTotalPaise: 16486,
      roundOffPaise: 14,
      totalPaise: 16500,
    });
  });

  it('TC-GST-06 10% bill discount is applied before tax', () => {
    const bill = regular([line(10000, 2)], { discount: { type: 'PERCENT', value: 1000 } });
    expect(bill).toMatchObject({
      discountPaise: 2000,
      taxablePaise: 18000,
      cgstPaise: 450,
      sgstPaise: 450,
      totalPaise: 18900,
    });
  });

  it('TC-GST-07 sizes and add-ons: 2 × Latte M ₹180 + Oat milk ₹30', () => {
    const bill = regular([line(18000 + 3000, 2)]);
    expect(bill).toMatchObject({
      taxablePaise: 42000,
      cgstPaise: 1050,
      sgstPaise: 1050,
      totalPaise: 44100,
    });
  });

  it('TC-GST-08 composition outlet: Bill of Supply, no tax lines', () => {
    const bill = calculateBill({
      lines: [line(10000, 2)],
      pricesIncludeTax: true,
      registration: 'COMPOSITION',
    });
    expect(bill).toMatchObject({
      docType: 'BILL_OF_SUPPLY',
      taxPaise: 0,
      totalPaise: 20000,
      taxSummary: [],
    });
    expect(bill.lines[0]!.taxRateBp).toBe(0);
  });

  it('TC-GST-09 unregistered outlet: plain bill, no tax', () => {
    const bill = calculateBill({
      lines: [line(10000, 2)],
      pricesIncludeTax: false,
      registration: 'UNREGISTERED',
    });
    expect(bill).toMatchObject({ docType: 'BILL', taxPaise: 0, totalPaise: 20000, taxSummary: [] });
  });

  it('TC-GST-10 service charge 5% with GST; removable', () => {
    const withCharge = regular([line(20000)], {
      serviceChargeBp: 500,
      serviceChargeTaxRateBp: 500,
    });
    expect(withCharge).toMatchObject({
      serviceChargePaise: 1000,
      taxablePaise: 21000,
      cgstPaise: 525,
      sgstPaise: 525,
      grossTotalPaise: 22050,
      roundOffPaise: 50,
      totalPaise: 22100,
    });
    expect(regular([line(20000)]).totalPaise).toBe(21000);
  });

  it('TC-GST-11 mixed classes: 5% croissant + exempt water', () => {
    const bill = regular([line(10000), line(5000, 1, 0)]);
    expect(bill).toMatchObject({ cgstPaise: 250, sgstPaise: 250, totalPaise: 15500 });
    expect(bill.lines.map((l) => [l.taxRateBp, l.cgstPaise])).toEqual([
      [500, 250],
      [0, 0],
    ]);
    expect(bill.taxSummary.map((t) => t.rateBp)).toEqual([0, 500]);
  });

  it('flat discount larger than the bill is refused (TC-ORD-12)', () => {
    expect(() => regular([line(10000)], { discount: { type: 'FLAT', value: 10001 } })).toThrow(
      BillError,
    );
  });

  it('IGST when inter-state', () => {
    expect(regular([line(10000)], { interState: true })).toMatchObject({
      igstPaise: 500,
      cgstPaise: 0,
      totalPaise: 10500,
    });
  });

  it('TC-GST-12 property: 10,000 random carts always add up', () => {
    let seed = 42;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const rates = [0, 500, 1200, 1800, 2800];
    const registrations = ['REGULAR', 'REGULAR', 'COMPOSITION', 'UNREGISTERED'] as const;
    for (let run = 0; run < 10_000; run++) {
      const lines = Array.from({ length: 1 + rand(6) }, () =>
        line(rand(60_000), 1 + rand(5), rates[rand(rates.length)]!),
      );
      const subtotal = lines.reduce((s, l) => s + l.unitPricePaise * l.quantity, 0);
      const discountKind = rand(3);
      const bill = calculateBill({
        lines,
        pricesIncludeTax: rand(2) === 0,
        registration: registrations[rand(registrations.length)]!,
        interState: rand(20) === 0,
        serviceChargeBp: rand(3) === 0 ? 500 + rand(500) : 0,
        discount:
          discountKind === 0
            ? null
            : discountKind === 1
              ? { type: 'PERCENT', value: rand(10_001) }
              : { type: 'FLAT', value: rand(subtotal + 1) },
      });
      const parts = [
        bill.taxablePaise,
        bill.cgstPaise,
        bill.sgstPaise,
        bill.igstPaise,
        bill.roundOffPaise,
        bill.totalPaise,
        ...bill.lines.flatMap((l) => [l.taxablePaise, l.cgstPaise, l.discountPaise]),
      ];
      expect(parts.every(Number.isSafeInteger)).toBe(true);
      expect(
        bill.taxablePaise + bill.cgstPaise + bill.sgstPaise + bill.igstPaise + bill.roundOffPaise,
      ).toBe(bill.totalPaise);
      expect(Math.abs(bill.cgstPaise - bill.sgstPaise)).toBeLessThanOrEqual(bill.taxSummary.length);
      expect(Math.abs(bill.roundOffPaise)).toBeLessThanOrEqual(50);
      expect(
        [bill.totalPaise, bill.taxablePaise, ...bill.lines.map((l) => l.taxablePaise)].every(
          (v) => v >= 0,
        ),
      ).toBe(true);
      // Lines add up to the bill (items only; the service charge has its own tax)
      const itemsTax = bill.lines.reduce((s, l) => s + l.cgstPaise + l.sgstPaise + l.igstPaise, 0);
      const scTax =
        bill.serviceChargeTax.cgstPaise +
        bill.serviceChargeTax.sgstPaise +
        bill.serviceChargeTax.igstPaise;
      expect(itemsTax + (bill.docType === 'TAX_INVOICE' ? scTax : 0)).toBe(bill.taxPaise);
      expect(bill.lines.reduce((s, l) => s + l.discountPaise, 0)).toBe(bill.discountPaise);
    }
  });
});

describe('helpers', () => {
  it('allocate shares exactly', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(0, [5, 5])).toEqual([0, 0]);
  });

  it('cash change (TC-PAY-01)', () => {
    expect(cashChange(18900, 20000)).toBe(1100);
    expect(() => cashChange(18900, 15000)).toThrow(BillError);
  });

  it('quick cash amounts', () => {
    expect(quickCashAmounts(18900)).toEqual([18900, 19000, 20000, 50000]);
  });

  it('discount as a share of the bill', () => {
    expect(discountBp(20000, 2000)).toBe(1000);
    expect(discountBp(30000, 1)).toBe(1);
  });

  it('TC-INV-07 partial refund ₹105 of a 5% bill', () => {
    const { totals } = refundBreakup(10500, [
      { rateBp: 500, taxablePaise: 20000, cgstPaise: 500, sgstPaise: 500, igstPaise: 0 },
    ]);
    expect(totals).toEqual({ taxablePaise: 10000, cgstPaise: 250, sgstPaise: 250, igstPaise: 0 });
  });
});
