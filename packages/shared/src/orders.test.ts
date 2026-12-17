import { describe, expect, it } from 'vitest';
import {
  ORDER_STATUSES,
  canTransition,
  createOrderSchema,
  formatCreditNoteNumber,
  formatOfflineInvoiceNumber,
  parseOfflineInvoiceNumber,
  transitionPermissions,
} from './orders';

describe('order state machine (TC-ORD-05)', () => {
  const allowed: [string, string][] = [
    ['PENDING_PAYMENT', 'PLACED'],
    ['PENDING_PAYMENT', 'CANCELLED'],
    ['PLACED', 'ACCEPTED'],
    ['PLACED', 'CANCELLED'],
    ['ACCEPTED', 'PREPARING'],
    ['ACCEPTED', 'CANCELLED'],
    ['PREPARING', 'READY'],
    ['READY', 'COMPLETED'],
    ['READY', 'PREPARING'],
    ['COMPLETED', 'REFUNDED'],
  ];

  it('allows exactly the moves of §7.1 (plus the kitchen recall)', () => {
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect([from, to, canTransition(from, to)]).toEqual([from, to, expected]);
      }
    }
  });

  it('refuses READY → PLACED and COMPLETED → PREPARING', () => {
    expect(canTransition('READY', 'PLACED')).toBe(false);
    expect(canTransition('COMPLETED', 'PREPARING')).toBe(false);
  });

  it('kitchen moves need kitchen.update_status; payment is system-only', () => {
    expect(transitionPermissions('ACCEPTED', 'PREPARING')).toEqual(['kitchen.update_status']);
    expect(transitionPermissions('PENDING_PAYMENT', 'PLACED')).toEqual([]);
    expect(transitionPermissions('COMPLETED', 'PREPARING')).toBeNull();
  });
});

describe('numbers', () => {
  it('credit note and offline series stay within 16 characters', () => {
    expect(formatCreditNoteNumber('MG1', '26-27', 1)).toBe('MG1/26-27/C00001');
    const offline = formatOfflineInvoiceNumber('MG1', 'T1', '2627', 12);
    expect(offline).toBe('MG1T1/2627/00012');
    expect(offline.length).toBe(16);
    expect(parseOfflineInvoiceNumber(offline)).toEqual({
      series: 'MG1T1',
      financialYear: '2627',
      sequence: 12,
    });
    expect(parseOfflineInvoiceNumber('MG1/26-27/000001')).toBeNull();
  });
});

describe('order request', () => {
  const base = {
    type: 'TAKEAWAY',
    lines: [{ menuItemId: '0190a0c0-0000-7000-8000-000000000001', quantity: 1, modifierIds: [] }],
  };

  it('ignores prices sent by the client (TC-ORD-01)', () => {
    const parsed = createOrderSchema.parse({
      ...base,
      lines: [{ ...base.lines[0], unitPricePaise: 100 }],
    });
    expect(parsed.lines[0]).not.toHaveProperty('unitPricePaise');
  });

  it('needs consent to keep a phone number', () => {
    expect(createOrderSchema.safeParse({ ...base, customerPhone: '9876543210' }).success).toBe(
      false,
    );
    expect(
      createOrderSchema.safeParse({ ...base, customerPhone: '9876543210', customerConsent: true })
        .success,
    ).toBe(true);
  });

  it('rejects an invalid buyer GSTIN (TC-INV-09)', () => {
    const bad = createOrderSchema.safeParse({
      ...base,
      buyer: { name: 'Acme Pvt Ltd', gstin: '29ABCDE1234F1Z6' },
    });
    expect(bad.success).toBe(false);
  });
});
