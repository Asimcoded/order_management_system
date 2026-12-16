import { describe, expect, it } from 'vitest';
import { gstinCheckCharacter } from './gst';
import { createUserSchema, outletSchema, phoneSchema, roleSchema } from './schemas';

const gstin = (state: string) => {
  const first14 = `${state}ABCDE1234F1Z`;
  return first14 + gstinCheckCharacter(first14);
};

const outlet = {
  name: 'Main',
  legalName: 'Demo Cafe LLP',
  addressLine1: '12 MG Road',
  city: 'Bengaluru',
  stateCode: '29',
  pincode: '560001',
  gstRegistrationType: 'REGULAR' as const,
  gstin: gstin('29'),
  pricesIncludeTax: true,
  invoicePrefix: 'mg1',
};

describe('outletSchema GST rules', () => {
  it('accepts a valid regular outlet and normalises the prefix', () => {
    const parsed = outletSchema.parse(outlet);
    expect(parsed.invoicePrefix).toBe('MG1');
  });

  it('rejects a GSTIN from another state than the address (TC-GST-14)', () => {
    const result = outletSchema.safeParse({ ...outlet, gstin: gstin('27') });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toMatch(/different state/);
  });

  it('requires a GSTIN when registered, forbids one when unregistered', () => {
    expect(outletSchema.safeParse({ ...outlet, gstin: undefined }).success).toBe(false);
    expect(outletSchema.safeParse({ ...outlet, gstRegistrationType: 'UNREGISTERED' }).success).toBe(
      false,
    );
    expect(
      outletSchema.safeParse({ ...outlet, gstRegistrationType: 'UNREGISTERED', gstin: '' }).success,
    ).toBe(true);
  });

  it('rejects a 4-character invoice prefix (TC-INV-05)', () => {
    expect(outletSchema.safeParse({ ...outlet, invoicePrefix: 'MG01' }).success).toBe(false);
  });

  it('rejects bad FSSAI and PIN codes', () => {
    expect(outletSchema.safeParse({ ...outlet, fssaiNo: '1234' }).success).toBe(false);
    expect(outletSchema.safeParse({ ...outlet, pincode: '060001' }).success).toBe(false);
  });
});

describe('user and role schemas', () => {
  it('normalises Indian mobile numbers', () => {
    expect(phoneSchema.parse('98765 43210')).toBe('+919876543210');
    expect(phoneSchema.parse('+919876543210')).toBe('+919876543210');
    expect(phoneSchema.safeParse('12345').success).toBe(false);
  });

  it('needs an email or a PIN', () => {
    const role = { roleId: '01a27399-3ddb-7648-9d49-2c031d33dc60', outletId: null };
    expect(createUserSchema.safeParse({ name: 'A', roles: [role] }).success).toBe(false);
    expect(createUserSchema.safeParse({ name: 'A', pin: '1234', roles: [role] }).success).toBe(
      true,
    );
  });

  it('validates permission keys on roles', () => {
    expect(roleSchema.safeParse({ name: 'X', permissions: ['orders.view'] }).success).toBe(true);
    expect(roleSchema.safeParse({ name: 'X', permissions: ['DROP TABLE'] }).success).toBe(false);
  });
});
