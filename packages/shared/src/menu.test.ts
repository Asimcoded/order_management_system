import { describe, expect, it } from 'vitest';
import {
  describeSchedule,
  isWithinSchedule,
  menuItemSchema,
  modifierGroupSchema,
  taxClassSchema,
  updateCategorySchema,
  updateMenuItemSchema,
  updateTableSchema,
  uploadRequestSchema,
} from './menu';

/** IST wall-clock time on Wednesday 16 Dec 2026 (IST = UTC+5:30) */
const ist = (hhmm: string, day = 16) => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(2026, 11, day, h! - 5, m! - 30));
};
const anyDay = { availableDays: [] as string[] };

describe('isWithinSchedule (TC-MENU-06)', () => {
  const breakfast = { ...anyDay, availableFrom: '07:00', availableTo: '11:00' };

  it('includes the start and excludes the end of the window', () => {
    expect(isWithinSchedule(breakfast, ist('06:59'))).toBe(false);
    expect(isWithinSchedule(breakfast, ist('07:00'))).toBe(true);
    expect(isWithinSchedule(breakfast, ist('10:59'))).toBe(true);
    expect(isWithinSchedule(breakfast, ist('11:00'))).toBe(false);
    expect(isWithinSchedule(breakfast, ist('11:01'))).toBe(false);
  });

  it('no window = always', () => {
    expect(
      isWithinSchedule({ ...anyDay, availableFrom: null, availableTo: null }, ist('03:00')),
    ).toBe(true);
  });

  it('weekdays only', () => {
    const weekdays = {
      availableDays: ['mon', 'tue', 'wed', 'thu', 'fri'],
      availableFrom: null,
      availableTo: null,
    };
    expect(isWithinSchedule(weekdays, ist('12:00', 16))).toBe(true); // Wednesday
    expect(isWithinSchedule(weekdays, ist('12:00', 19))).toBe(false); // Saturday
  });

  it('a late-night window crossing midnight belongs to the day it starts', () => {
    const friLate = { availableDays: ['fri'], availableFrom: '22:00', availableTo: '02:00' };
    expect(isWithinSchedule(friLate, ist('23:00', 18))).toBe(true); // Friday 23:00
    expect(isWithinSchedule(friLate, ist('01:30', 19))).toBe(true); // Saturday 01:30 = Friday night
    expect(isWithinSchedule(friLate, ist('02:00', 19))).toBe(false);
    expect(isWithinSchedule(friLate, ist('23:00', 19))).toBe(false); // Saturday night
    expect(isWithinSchedule(friLate, ist('01:30', 18))).toBe(false); // Thursday night
  });

  it('describes a schedule for people', () => {
    expect(
      describeSchedule({
        availableDays: ['sat', 'sun'],
        availableFrom: '07:00',
        availableTo: '11:00',
      }),
    ).toBe('07:00–11:00 · sun, sat');
    expect(describeSchedule({ ...anyDay, availableFrom: null, availableTo: null })).toBeNull();
  });
});

describe('menu input rules', () => {
  const item = {
    categoryId: '01938a6e-0000-7000-8000-000000000001',
    taxClassId: '01938a6e-0000-7000-8000-000000000002',
    name: 'Latte',
    pricePaise: 15000,
  };

  it('fills sensible defaults for a new item', () => {
    expect(menuItemSchema.parse(item)).toMatchObject({
      dietType: 'VEG',
      channels: ['POS', 'ONLINE', 'TABLE'],
      variants: [],
      availableFrom: null,
    });
  });

  it('partial updates never reset what they leave out', () => {
    expect(updateMenuItemSchema.parse({ name: 'Flat white' })).toEqual({ name: 'Flat white' });
    expect(updateCategorySchema.parse({ name: 'Tea' })).toEqual({ name: 'Tea' });
    expect(updateTableSchema.parse({ name: 'T1' })).toEqual({ name: 'T1' });
  });

  it('needs both ends of a time window', () => {
    expect(menuItemSchema.safeParse({ ...item, availableFrom: '07:00' }).success).toBe(false);
    expect(updateCategorySchema.safeParse({ availableFrom: null, availableTo: null }).success).toBe(
      true,
    );
  });

  it('refuses fractional paise, negative prices and sizes below ₹0', () => {
    expect(menuItemSchema.safeParse({ ...item, pricePaise: 100.5 }).success).toBe(false);
    expect(menuItemSchema.safeParse({ ...item, pricePaise: -1 }).success).toBe(false);
    expect(
      menuItemSchema.safeParse({ ...item, variants: [{ name: 'Kids', priceDeltaPaise: -20000 }] })
        .success,
    ).toBe(false);
  });

  it('refuses duplicate size and option names', () => {
    expect(
      menuItemSchema.safeParse({ ...item, variants: [{ name: 'M' }, { name: 'm' }] }).success,
    ).toBe(false);
    expect(
      modifierGroupSchema.safeParse({ name: 'Milk', modifiers: [{ name: 'Oat' }, { name: 'oat' }] })
        .success,
    ).toBe(false);
  });

  it('add-on group minimum can’t exceed its maximum or its number of options', () => {
    const base = { name: 'Milk', modifiers: [{ name: 'Oat' }] };
    expect(modifierGroupSchema.safeParse({ ...base, minSelect: 2, maxSelect: 1 }).success).toBe(
      false,
    );
    expect(modifierGroupSchema.safeParse({ ...base, minSelect: 2, maxSelect: 3 }).success).toBe(
      false,
    );
    expect(modifierGroupSchema.safeParse({ ...base, minSelect: 1, maxSelect: 1 }).success).toBe(
      true,
    );
  });

  it('only real GST rates', () => {
    const tax = { name: 'GST 5%', sacHsnCode: '996331' };
    expect(taxClassSchema.safeParse({ ...tax, rateBp: 500 }).success).toBe(true);
    expect(taxClassSchema.safeParse({ ...tax, rateBp: 700 }).success).toBe(false);
  });

  it('TC-MENU-04 uploads: JPG/PNG/WebP up to 5 MB only', () => {
    expect(
      uploadRequestSchema.safeParse({ contentType: 'image/jpeg', size: 5 * 1024 * 1024 }).success,
    ).toBe(true);
    expect(
      uploadRequestSchema.safeParse({ contentType: 'image/jpeg', size: 6 * 1024 * 1024 }).success,
    ).toBe(false);
    expect(
      uploadRequestSchema.safeParse({ contentType: 'application/pdf', size: 100 }).success,
    ).toBe(false);
    expect(uploadRequestSchema.safeParse({ contentType: 'image/svg+xml', size: 100 }).success).toBe(
      false,
    );
  });
});
