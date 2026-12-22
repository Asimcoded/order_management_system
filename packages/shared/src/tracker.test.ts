import { randomInt } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PICKUP_ALPHABET, generatePickupCode, parsePickupRef, trackerStep } from './tracker';

describe('pickup codes', () => {
  it('TC-TRK-01 100,000 codes use only unambiguous characters', () => {
    expect(PICKUP_ALPHABET).not.toMatch(/[0O1IL]/);
    const seen = new Set<string>();
    for (let i = 0; i < 100_000; i++) seen.add(generatePickupCode((max) => randomInt(max)));
    const bad = [...seen].filter((c) => !/^[A-HJKMNP-Z2-9]{4}$/.test(c) || !/\d/.test(c));
    expect(bad).toEqual([]);
    expect(seen.size).toBeGreaterThan(85_000);
  });

  it('reads typed codes, tokens and scanned links', () => {
    const token = 'aB3_-'.repeat(10).slice(0, 48);
    expect(parsePickupRef(' a7k3 ')).toEqual({ kind: 'code', value: 'A7K3' });
    expect(parsePickupRef('A7-K3')).toEqual({ kind: 'code', value: 'A7K3' });
    expect(parsePickupRef(token)).toEqual({ kind: 'token', value: token });
    expect(parsePickupRef(`https://demo.example.com/track/${token}?x=1`)).toEqual({
      kind: 'token',
      value: token,
    });
    expect(parsePickupRef('https://demo.example.com/track/A7K3')?.value).toBe('A7K3');
    for (const bad of ['', 'A7K', 'A7K33', 'A0K3', 'https://example.com/', `${token}x`]) {
      expect(parsePickupRef(bad), bad).toBeNull();
    }
  });

  it('maps statuses to customer steps', () => {
    expect(trackerStep('ACCEPTED')).toBe(0);
    expect(trackerStep('READY')).toBe(2);
    expect(trackerStep('CANCELLED')).toBeNull();
  });
});
