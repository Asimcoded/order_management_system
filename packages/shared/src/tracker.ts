/**
 * Pickup codes and the order tracker: rules shared by the API, the customer's tracker page and
 * the counter's handover screen (TASKS P4-01…P4-05).
 */
import { z } from 'zod';
import type { OrderStatus, OrderTicketDto, OrderType } from './orders';

/** No 0/O/1/I/L: codes are read aloud and typed from paper */
export const PICKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PICKUP_CODE_LENGTH = 4;
/** How long a code or QR works after the order was made */
export const PICKUP_TTL_MS = 24 * 60 * 60 * 1000;

const CODE = new RegExp(`^[${PICKUP_ALPHABET}]{${PICKUP_CODE_LENGTH}}$`);
/** order id (16) + expiry (4) + signature (16) bytes in base64url */
const TOKEN = /^[A-Za-z0-9_-]{48}$/;

/**
 * A new code, e.g. A7K3. Always has a digit, so it never spells a word.
 * `randomInt(max)` must return an unpredictable integer from 0 to max − 1.
 */
export function generatePickupCode(randomInt: (max: number) => number): string {
  for (;;) {
    const code = Array.from(
      { length: PICKUP_CODE_LENGTH },
      () => PICKUP_ALPHABET[randomInt(PICKUP_ALPHABET.length)],
    ).join('');
    if (/\d/.test(code)) return code;
  }
}

export type PickupRef = { kind: 'code' | 'token'; value: string };

/** Understands what people type (a7k3, "A7-K3") and what scanners send (the whole tracker link). */
export function parsePickupRef(input: string): PickupRef | null {
  const value = (/\/track\/([^/?#\s]+)/.exec(input)?.[1] ?? input).trim();
  if (TOKEN.test(value)) return { kind: 'token', value };
  const code = value.replace(/[\s-]/g, '').toUpperCase();
  return CODE.test(code) ? { kind: 'code', value: code } : null;
}

export const TRACKER_STEPS = ['Received', 'Preparing', 'Ready', 'Collected'] as const;

/** Which step an order is at, or null when it was cancelled or refunded. */
export function trackerStep(status: OrderStatus): number | null {
  const steps: Partial<Record<OrderStatus, number>> = {
    PENDING_PAYMENT: 0,
    PLACED: 0,
    ACCEPTED: 0,
    PREPARING: 1,
    READY: 2,
    COMPLETED: 3,
  };
  return steps[status] ?? null;
}

export const verifyPickupSchema = z.object({ ref: z.string().trim().min(1).max(500) });
export const handoverSchema = z.object({
  /** Hand over although the kitchen hasn't marked it ready (needs tracker.override_ready) */
  override: z.boolean().default(false),
});

/** What anyone with the code may see: no name, phone, items or prices (TC-TRK-05) */
export interface TrackerDto {
  code: string;
  /** Signed, for the QR and live updates */
  token: string;
  cafeName: string;
  outletName: string;
  status: OrderStatus;
  type: OrderType;
  itemCount: number;
  /** Not paid yet, and the café takes online payments */
  canPay: boolean;
  createdAt: string;
  statusChangedAt: string;
}

/** Pickup TV board: codes only */
export interface BoardEntryDto {
  code: string;
  status: OrderStatus;
  statusChangedAt: string;
}

export interface PickupCheckDto {
  order: OrderTicketDto;
  /** Still to pay (dine-in, pay later) */
  balancePaise: number;
  ready: boolean;
  /** This person may hand it over before it is ready */
  canOverride: boolean;
}

export const TRACKER_EVENTS = {
  /** To the board: BoardEntryDto */
  board: 'board.updated',
  /** To the customer's page: { status, statusChangedAt } */
  order: 'tracker.updated',
} as const;
