import { describe, expect, it } from 'vitest';
import { financialYearLabel, financialYearStart, istDayBounds, toIstParts } from './time';

describe('IST conversion', () => {
  it('adds 5h30m to UTC', () => {
    expect(toIstParts(new Date('2026-12-14T18:45:00Z'))).toEqual({
      year: 2026,
      month: 12,
      day: 15,
      hour: 0,
      minute: 15,
      dayOfWeek: 2, // Tuesday in India (still Monday in UTC)
    });
  });
});

describe('financial year (TC-INV-04)', () => {
  it('23:59 IST on 31 March is still the old year', () => {
    const d = new Date('2027-03-31T18:29:00Z'); // 23:59 IST
    expect(financialYearStart(d)).toBe(2026);
    expect(financialYearLabel(d)).toBe('26-27');
  });

  it('00:01 IST on 1 April is the new year even though it is still 31 March in UTC', () => {
    const d = new Date('2027-03-31T18:31:00Z'); // 00:01 IST, 1 April
    expect(financialYearStart(d)).toBe(2027);
    expect(financialYearLabel(d)).toBe('27-28');
    expect(financialYearLabel(d, 'compact')).toBe('2728');
  });

  it('handles the century boundary', () => {
    expect(financialYearLabel(new Date('2099-06-01T00:00:00Z'))).toBe('99-00');
  });
});

describe('IST business day', () => {
  it('00:30 IST belongs to that IST day, which started at 18:30 UTC the previous day (TC-ORD-09)', () => {
    const { start, end } = istDayBounds(new Date('2026-12-14T19:00:00Z')); // 00:30 IST on 15 Dec
    expect(start.toISOString()).toBe('2026-12-14T18:30:00.000Z');
    expect(end.toISOString()).toBe('2026-12-15T18:30:00.000Z');
  });
});
