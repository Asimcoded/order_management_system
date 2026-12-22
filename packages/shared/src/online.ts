/**
 * Online ordering, customers and gateway payments: rules shared by the API, website and dashboard
 * (TASKS P5).
 */
import { z } from 'zod';
import type { OpeningHours } from './schemas';
import { emailSchema, phoneSchema } from './schemas';
import type { OrderTicketDto, OrderType } from './orders';
import { orderLineSchema } from './orders';
import { cartLineSchema } from './menu';
import { toIstParts } from './time';

/** An online order that isn't paid by then is cancelled (TC-PAY-09) */
export const PAYMENT_WINDOW_MS = 15 * 60 * 1000;
export const OTP_LENGTH = 6;
export const OTP_TTL_SECONDS = 5 * 60;
export const OTP_MAX_WRONG = 3;

// ---------------------------------------------------------------------------
// Opening hours
// ---------------------------------------------------------------------------

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** "08:00" → "8:00 am" */
export function clockLabel(hhmm: string): string {
  const hour = Number(hhmm.slice(0, 2));
  return `${hour % 12 || 12}:${hhmm.slice(3, 5)} ${hour < 12 ? 'am' : 'pm'}`;
}

/**
 * Is the outlet open at `at` (IST), and if not, when does it open next? No hours at all means
 * the café hasn't set them, which doesn't close it. A period may run past midnight.
 */
export function openState(
  hours: OpeningHours | null | undefined,
  at: Date,
): { open: boolean; opensAt: string | null } {
  if (!hours || Object.keys(hours).length === 0) return { open: true, opensAt: null };
  const { hour, minute, dayOfWeek } = toIstParts(at);
  const now = hour * 60 + minute;
  const periods = (day: number) => hours[DAYS[(day + 7) % 7]!] ?? [];
  const openToday = periods(dayOfWeek).some((p) => {
    const from = minutes(p.open);
    const to = minutes(p.close);
    return to > from ? now >= from && now < to : now >= from;
  });
  const openSinceYesterday = periods(dayOfWeek - 1).some(
    (p) => minutes(p.close) <= minutes(p.open) && now < minutes(p.close),
  );
  if (openToday || openSinceYesterday) return { open: true, opensAt: null };
  for (let offset = 0; offset <= 7; offset++) {
    const next = periods(dayOfWeek + offset)
      .map((p) => p.open)
      .filter((open) => offset > 0 || minutes(open) > now)
      .sort()[0];
    if (!next) continue;
    const day =
      offset === 0
        ? 'today'
        : offset === 1
          ? 'tomorrow'
          : `on ${DAY_LABELS[(dayOfWeek + offset) % 7]}`;
    return { open: false, opensAt: `${day} at ${clockLabel(next)}` };
  }
  return { open: false, opensAt: null };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

const slug = z.string().regex(/^[a-z0-9-]{1,60}$/);
const tableCode = z.string().regex(/^[a-z0-9]{6,16}$/);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullish();

export const CUSTOMER_CHANNELS = ['ONLINE', 'TABLE'] as const;
export type CustomerChannel = (typeof CUSTOMER_CHANNELS)[number];

export const publicQuoteSchema = z.object({
  outlet: slug,
  channel: z.enum(CUSTOMER_CHANNELS),
  lines: z.array(cartLineSchema).min(1).max(50),
});
export type PublicQuoteInput = z.infer<typeof publicQuoteSchema>;

export const publicOrderSchema = z
  .object({
    outlet: slug,
    /** From the table's QR code; makes it a dine-in order for that table */
    tableCode: tableCode.nullish(),
    lines: z.array(orderLineSchema).min(1).max(50),
    name: z.string().trim().min(1, 'Enter your name').max(80),
    /** Needed for pickup orders unless signed in; optional at a table */
    phone: phoneSchema.nullish(),
    /** Order updates by SMS (needed to keep the phone number, DPDP Act) */
    consent: z.boolean().default(false),
    /** Offers; separate from order updates and never needed to order */
    marketing: z.boolean().default(false),
    notes: optionalText(200),
    /** Paying at the counter is only for tables */
    payment: z.enum(['ONLINE', 'COUNTER']),
    /** The total the customer saw; if the menu changed meanwhile they are asked again */
    expectedTotalPaise: z.number().int().min(0),
  })
  .superRefine((o, ctx) => {
    if (o.phone && !o.consent) {
      ctx.addIssue({
        code: 'custom',
        path: ['consent'],
        message: 'Agree to order updates so we can use your phone number',
      });
    }
    if (o.payment === 'COUNTER' && !o.tableCode) {
      ctx.addIssue({
        code: 'custom',
        path: ['payment'],
        message: 'Pickup orders are paid online',
      });
    }
  });
export type PublicOrderInput = z.infer<typeof publicOrderSchema>;

export const verifyPaymentSchema = z.object({
  gatewayOrderId: z.string().min(1).max(60),
  gatewayPaymentId: z.string().min(1).max(60),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;

export const otpSendSchema = z.object({ phone: phoneSchema });
export const otpVerifySchema = z.object({
  phone: phoneSchema,
  code: z.string().regex(/^[0-9]{6}$/, 'Enter the 6-digit code'),
  /** Agreed to us keeping the number for sign-in and order updates */
  consent: z.literal(true, 'Agree to continue'),
  marketing: z.boolean().default(false),
});
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;

export const customerUpdateSchema = z
  .object({
    name: optionalText(80),
    email: emailSchema.nullable(),
    marketing: z.boolean(),
  })
  .partial();
export type CustomerUpdateInput = z.infer<typeof customerUpdateSchema>;

export const GATEWAY_MODES = ['TEST', 'LIVE'] as const;
export type GatewayMode = (typeof GATEWAY_MODES)[number];

export const gatewayConfigSchema = z.object({
  /** rzp_test_… or rzp_live_…: the mode comes from the key itself */
  keyId: z
    .string()
    .trim()
    .regex(/^rzp_(test|live)_[A-Za-z0-9]{8,40}$/, 'Key ID looks like rzp_test_… or rzp_live_…'),
  /** Leave out to keep the stored one */
  keySecret: z.string().trim().min(8).max(200).optional(),
  webhookSecret: z
    .string()
    .trim()
    .min(12, 'Use at least 12 characters for the webhook secret')
    .max(200)
    .optional(),
  isActive: z.boolean().default(true),
});
export type GatewayConfigInput = z.infer<typeof gatewayConfigSchema>;

export const gatewayModeOf = (keyId: string): GatewayMode =>
  keyId.startsWith('rzp_live_') ? 'LIVE' : 'TEST';

export const COUNTER_REQUEST_KINDS = ['QR', 'LINK'] as const;
export const paymentRequestSchema = z.object({
  kind: z.enum(COUNTER_REQUEST_KINDS),
  /** For a payment link by SMS; the order's own phone number if left out */
  phone: phoneSchema.nullish(),
});
export type PaymentRequestInput = z.infer<typeof paymentRequestSchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export interface PublicTableDto {
  table: string;
  outlet: { name: string; slug: string };
}

export interface PublicOutletDto {
  name: string;
  slug: string;
  city: string;
  address: string;
  phone: string | null;
  acceptsOnlineOrders: boolean;
  open: boolean;
  /** "tomorrow at 8:00 am", when closed */
  opensAt: string | null;
}

export interface PublicQuoteDto {
  lines: { name: string; quantity: number; unitPricePaise: number; lineTotalPaise: number }[];
  subtotalPaise: number;
  taxPaise: number;
  pricesIncludeTax: boolean;
  roundOffPaise: number;
  totalPaise: number;
}

/** What the browser needs to open the gateway's payment window */
export interface CheckoutDto {
  scriptUrl: string;
  keyId: string;
  gatewayOrderId: string;
  amountPaise: number;
  cafeName: string;
  customerName: string | null;
  customerPhone: string | null;
  /** ISO; the order is cancelled if it isn't paid by then */
  payBy: string | null;
}

export interface PublicOrderDto {
  /** Signed tracker token: opens /track/{token} */
  token: string;
  code: string;
  status: OrderTicketDto['status'];
  type: OrderType;
  totalPaise: number;
  checkout: CheckoutDto | null;
}

export interface CustomerDto {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  marketing: boolean;
}

export interface CustomerOrderDto {
  id: string;
  number: number;
  outletName: string;
  outletSlug: string;
  status: OrderTicketDto['status'];
  type: OrderType;
  createdAt: string;
  totalPaise: number;
  refundedPaise: number;
  invoiceNumber: string | null;
  /** Works for 24 hours after the order */
  token: string | null;
  lines: {
    menuItemId: string;
    variantId: string | null;
    modifierIds: string[];
    name: string;
    modifiers: string[];
    quantity: number;
    unitPricePaise: number;
  }[];
}

export interface GatewayConfigDto {
  provider: 'RAZORPAY';
  configured: boolean;
  keyId: string | null;
  mode: GatewayMode | null;
  /** Whether each secret is stored; the secrets themselves are never returned (TC-PAY-10) */
  hasKeySecret: boolean;
  hasWebhookSecret: boolean;
  isActive: boolean;
  verifiedAt: string | null;
  webhookUrl: string;
  webhookEvents: readonly string[];
}

/** Events the café switches on in the Razorpay dashboard */
export const RAZORPAY_WEBHOOK_EVENTS = [
  'payment.captured',
  'qr_code.credited',
  'payment_link.paid',
  'refund.processed',
  'refund.failed',
] as const;

export interface PaymentRequestDto {
  id: string;
  kind: 'QR' | 'LINK';
  amountPaise: number;
  /** Picture of the QR, hosted by the gateway */
  imageUrl: string | null;
  /** Payment link */
  url: string | null;
  expiresAt: string;
}
