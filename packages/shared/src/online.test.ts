import { describe, expect, it } from 'vitest';
import { gatewayConfigSchema, gatewayModeOf, openState, publicOrderSchema } from './online';

/** An IST wall-clock time in the week of Monday 21 December 2026 */
const ist = (day: number, time: string) => new Date(`2026-12-${20 + day}T${time}:00+05:30`);
const MON = 1;
const TUE = 2;
const SAT = 6;

describe('openState (TC-WEB-04)', () => {
  const hours = {
    mon: [
      { open: '08:00', close: '12:00' },
      { open: '16:00', close: '22:00' },
    ],
    sat: [{ open: '18:00', close: '02:00' }],
  };

  it('is open when no hours are set', () => {
    expect(openState({}, ist(MON, '03:00'))).toEqual({ open: true, opensAt: null });
    expect(openState(null, ist(MON, '03:00')).open).toBe(true);
  });

  it('opens at the first minute and closes at the last', () => {
    expect(openState(hours, ist(MON, '07:59')).opensAt).toBe('today at 8:00 am');
    expect(openState(hours, ist(MON, '08:00')).open).toBe(true);
    expect(openState(hours, ist(MON, '11:59')).open).toBe(true);
    expect(openState(hours, ist(MON, '12:00'))).toEqual({
      open: false,
      opensAt: 'today at 4:00 pm',
    });
  });

  it('names the next opening day', () => {
    expect(openState(hours, ist(MON, '22:00')).opensAt).toBe('on Saturday at 6:00 pm');
    expect(openState(hours, ist(SAT - 1, '10:00')).opensAt).toBe('tomorrow at 6:00 pm');
    expect(openState({ mon: hours.mon.slice(0, 1) }, ist(MON, '13:00')).opensAt).toBe(
      'on Monday at 8:00 am',
    );
  });

  it('stays open past midnight', () => {
    expect(openState(hours, ist(SAT, '23:59')).open).toBe(true);
    expect(openState(hours, ist(SAT + 1, '01:59')).open).toBe(true);
    expect(openState(hours, ist(SAT + 1, '02:00')).open).toBe(false);
    expect(openState(hours, ist(TUE, '01:00')).open).toBe(false);
  });
});

describe('requests', () => {
  const order = {
    outlet: 'main',
    lines: [{ menuItemId: '01a2808d-c545-76cf-87f1-541e559b7091', quantity: 1 }],
    name: 'Asha',
    payment: 'ONLINE',
    expectedTotalPaise: 100,
  };
  it('needs consent to keep a phone number, and a table to pay at the counter', () => {
    expect(publicOrderSchema.safeParse({ ...order, phone: '9811111111' }).success).toBe(false);
    expect(publicOrderSchema.parse({ ...order, phone: '9811111111', consent: true }).phone).toBe(
      '+919811111111',
    );
    expect(publicOrderSchema.safeParse({ ...order, payment: 'COUNTER' }).success).toBe(false);
  });

  it('tells test keys from live keys', () => {
    expect(gatewayModeOf('rzp_test_abcdefgh')).toBe('TEST');
    expect(gatewayModeOf('rzp_live_abcdefgh')).toBe('LIVE');
    expect(gatewayConfigSchema.safeParse({ keyId: 'abc' }).success).toBe(false);
  });
});
