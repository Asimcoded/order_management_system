/**
 * Orders, payments, shifts and invoices: states, rules and request schemas shared by the API,
 * POS (including offline) and website (TASKS P3-03…P3-09, P3-14).
 */
import { z } from 'zod';
import type { PublicMenuDto } from './api-types';
import type { DocType, TaxRateSummary } from './billing';
import { MAX_DISCOUNT_BP } from './billing';
import { GSTIN_PROBLEM_MESSAGES, INVOICE_SEQUENCE_DIGITS, gstinProblem } from './gst';
import type { MenuChannel } from './menu';
import { cartLineSchema } from './menu';
import type { PermissionKey } from './permissions';
import { phoneSchema, pinSchema, uuidSchema } from './schemas';

// ---------------------------------------------------------------------------
// Order lifecycle (PROJECT_PLAN §7.1)
// ---------------------------------------------------------------------------

export const ORDER_STATUSES = [
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'COMPLETED',
  'CANCELLED',
  'REFUNDED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING_PAYMENT: 'Awaiting payment',
  PLACED: 'New',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  REFUNDED: 'Refunded',
};

/** Orders still being worked on (live board, kitchen) */
export const OPEN_ORDER_STATUSES: readonly OrderStatus[] = [
  'PENDING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
];

/**
 * Every allowed move and the permissions that allow it (any one of them).
 * An empty list means only the system may do it (e.g. a payment webhook).
 * READY → PREPARING is the kitchen's "recall" of a ticket bumped by mistake.
 */
export const ORDER_TRANSITIONS: Readonly<
  Record<OrderStatus, Partial<Record<OrderStatus, readonly PermissionKey[]>>>
> = {
  PENDING_PAYMENT: { PLACED: [], CANCELLED: ['orders.cancel'] },
  PLACED: {
    ACCEPTED: ['orders.update_status', 'kitchen.update_status', 'orders.accept_online'],
    CANCELLED: ['orders.cancel'],
  },
  ACCEPTED: { PREPARING: ['kitchen.update_status'], CANCELLED: ['orders.cancel'] },
  PREPARING: { READY: ['kitchen.update_status'] },
  READY: {
    COMPLETED: ['orders.update_status', 'kitchen.update_status', 'tracker.verify_pickup'],
    PREPARING: ['kitchen.update_status'],
  },
  COMPLETED: { REFUNDED: ['orders.refund'] },
  CANCELLED: {},
  REFUNDED: {},
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_TRANSITIONS[from][to] !== undefined;
}

/** Permissions allowing from → to (any one), [] = system only, or null when the move is not allowed. */
export function transitionPermissions(
  from: OrderStatus,
  to: OrderStatus,
): readonly PermissionKey[] | null {
  return ORDER_TRANSITIONS[from][to] ?? null;
}

/** The kitchen's "bump": the next stage of a ticket, if there is one. */
export function nextKitchenStatus(status: OrderStatus): OrderStatus | null {
  const next: Partial<Record<OrderStatus, OrderStatus>> = {
    PLACED: 'ACCEPTED',
    ACCEPTED: 'PREPARING',
    PREPARING: 'READY',
    READY: 'COMPLETED',
  };
  return next[status] ?? null;
}

export const ORDER_TYPES = ['DINE_IN', 'TAKEAWAY'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];
export const ORDER_TYPE_LABELS: Record<OrderType, string> = {
  DINE_IN: 'Dine-in',
  TAKEAWAY: 'Takeaway',
};

export const PAYMENT_STATUSES = [
  'UNPAID',
  'PARTIALLY_PAID',
  'PAID',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** Counter payments in Phase 3. UPI/CARD here are confirmed by the cashier (own QR / card machine). */
export const PAYMENT_METHODS = ['CASH', 'UPI', 'CARD', 'ONLINE'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const COUNTER_PAYMENT_METHODS = ['CASH', 'UPI', 'CARD'] as const;
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Cash',
  UPI: 'UPI',
  CARD: 'Card',
  ONLINE: 'Online',
};

// ---------------------------------------------------------------------------
// Invoice numbers
// ---------------------------------------------------------------------------

export const CREDIT_NOTE_SEQUENCE_DIGITS = 5;
export const OFFLINE_SEQUENCE_DIGITS = 5;
/** POS device codes (T1, T2 …) — part of offline bill numbers, so kept to 2 characters */
export const DEVICE_CODE_PATTERN = /^[A-Z0-9]{1,2}$/;

/** Credit notes have their own series: MG1/26-27/C00001 (16 characters at most). */
export function formatCreditNoteNumber(prefix: string, financialYear: string, sequence: number) {
  return `${prefix}/${financialYear}/C${String(sequence).padStart(CREDIT_NOTE_SEQUENCE_DIGITS, '0')}`;
}

/**
 * Bills made by a POS while offline use the device's own series, so they never collide with
 * server numbers: MG1T1/2627/00012 = outlet prefix + device code / financial year / sequence.
 */
export function formatOfflineInvoiceNumber(
  prefix: string,
  deviceCode: string,
  financialYearCompact: string,
  sequence: number,
): string {
  return `${prefix}${deviceCode}/${financialYearCompact}/${String(sequence).padStart(OFFLINE_SEQUENCE_DIGITS, '0')}`;
}

export function parseOfflineInvoiceNumber(
  number: string,
): { series: string; financialYear: string; sequence: number } | null {
  const match = /^([A-Z0-9]{2,5})\/(\d{4})\/(\d{5})$/.exec(number);
  if (!match) return null;
  return { series: match[1]!, financialYear: match[2]!, sequence: Number(match[3]) };
}

export { INVOICE_SEQUENCE_DIGITS };

// ---------------------------------------------------------------------------
// Request schemas
// ---------------------------------------------------------------------------

const text = (max: number) => z.string().trim().max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullish();
const paise = z.number().int().min(0).max(100_000_000);

export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .superRefine((value, ctx) => {
    const problem = gstinProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: GSTIN_PROBLEM_MESSAGES[problem] });
  });

/** Business customer on a B2B Tax Invoice (TC-INV-09) */
export const buyerSchema = z.object({ name: text(100).min(2), gstin: gstinSchema });
export type BuyerInput = z.infer<typeof buyerSchema>;

export const discountInputSchema = z
  .object({
    type: z.enum(['PERCENT', 'FLAT']),
    /** PERCENT: basis points (1000 = 10%); FLAT: paise */
    value: z.number().int().min(0),
    reason: optionalText(120),
  })
  .refine((d) => d.type === 'FLAT' || d.value <= MAX_DISCOUNT_BP, {
    message: 'Discount can’t be more than 100%',
    path: ['value'],
  });
export type DiscountInput = z.infer<typeof discountInputSchema>;

/** A manager approves something beyond the cashier's limit by typing their PIN on the POS. */
export const managerApprovalSchema = z.object({ userId: uuidSchema, pin: pinSchema });
export type ManagerApproval = z.infer<typeof managerApprovalSchema>;

export const tenderSchema = z
  .object({
    method: z.enum(COUNTER_PAYMENT_METHODS),
    amountPaise: paise.min(1),
    /** Cash handed over (cash only); change = tendered − amount */
    tenderedPaise: paise.nullish(),
    /** UPI reference / card slip number */
    reference: optionalText(60),
  })
  .refine(
    (t) => t.method !== 'CASH' || t.tenderedPaise == null || t.tenderedPaise >= t.amountPaise,
    {
      message: 'Cash given is less than the amount due',
      path: ['tenderedPaise'],
    },
  );
export type TenderInput = z.infer<typeof tenderSchema>;

export const orderLineSchema = cartLineSchema.extend({ notes: optionalText(140) });
export type OrderLineInput = z.infer<typeof orderLineSchema>;

/** A bill made while the POS was offline, replayed when it is back online (TASKS P3-14). */
export const offlineOrderSchema = z.object({
  /** Client-generated order id; also the idempotency key, so a replay never duplicates */
  id: uuidSchema,
  invoiceNumber: z.string().max(16),
  createdAt: z.iso.datetime({ offset: true }),
  shiftId: uuidSchema.nullish(),
  /** What the POS charged per line (menu at the time), so the stored bill equals the printed one */
  lines: z
    .array(z.object({ unitPricePaise: paise, taxRateBp: z.number().int().min(0).max(10_000) }))
    .min(1)
    .max(100),
  totalPaise: paise,
});
export type OfflineOrderInput = z.infer<typeof offlineOrderSchema>;

export const createOrderSchema = z
  .object({
    type: z.enum(ORDER_TYPES),
    tableId: uuidSchema.nullish(),
    customerName: optionalText(80),
    customerPhone: phoneSchema.nullish(),
    /** The customer agreed to us keeping their phone number (DPDP Act) */
    customerConsent: z.boolean().default(false),
    notes: optionalText(200),
    lines: z.array(orderLineSchema).min(1).max(100),
    discount: discountInputSchema.nullish(),
    approval: managerApprovalSchema.nullish(),
    /** Service charge, if the outlet has it on; the cashier removes it when the customer asks */
    serviceCharge: z.boolean().default(true),
    /** Pay now (split allowed). Leave out to pay later (dine-in only). */
    payments: z.array(tenderSchema).max(5).nullish(),
    /** The customer pays by UPI QR or payment link: the order waits for the gateway (P5-08) */
    awaitOnline: z.boolean().default(false),
    buyer: buyerSchema.nullish(),
    offline: offlineOrderSchema.nullish(),
  })
  .superRefine((o, ctx) => {
    if (o.customerPhone && !o.customerConsent) {
      ctx.addIssue({
        code: 'custom',
        path: ['customerConsent'],
        message: 'Ask the customer before saving their phone number',
      });
    }
    if (o.type === 'TAKEAWAY' && o.tableId) {
      ctx.addIssue({ code: 'custom', path: ['tableId'], message: 'Takeaway orders have no table' });
    }
    if (o.awaitOnline && (o.payments?.length || o.offline || o.buyer)) {
      ctx.addIssue({
        code: 'custom',
        path: ['awaitOnline'],
        message: 'An order waiting for an online payment can’t have other payments or a GSTIN',
      });
    }
    if (o.offline && o.offline.lines.length !== o.lines.length) {
      ctx.addIssue({ code: 'custom', path: ['offline', 'lines'], message: 'Lines don’t match' });
    }
  });
export type CreateOrderInput = z.infer<typeof createOrderSchema>;

export const transitionSchema = z.object({ to: z.enum(ORDER_STATUSES) });
export const cancelOrderSchema = z.object({ reason: text(200).min(3, 'Give a reason') });

export const settleOrderSchema = z.object({
  payments: z.array(tenderSchema).min(1).max(5),
  buyer: buyerSchema.nullish(),
});
export type SettleOrderInput = z.infer<typeof settleOrderSchema>;

export const refundOrderSchema = z.object({
  /** Leave out for a full refund */
  amountPaise: paise.min(1).nullish(),
  /** ONLINE sends it back through the gateway, to the account it was paid from */
  method: z.enum(PAYMENT_METHODS).default('CASH'),
  reason: text(200).min(3, 'Give a reason'),
});
export type RefundOrderInput = z.infer<typeof refundOrderSchema>;

export const orderListQuerySchema = z.object({
  /** today (IST, default) | open | all */
  scope: z.enum(['today', 'open', 'all']).default('today'),
  status: z.enum(ORDER_STATUSES).optional(),
  channel: z.enum(['POS', 'ONLINE', 'TABLE']).optional(),
  type: z.enum(ORDER_TYPES).optional(),
  q: z.string().trim().max(60).optional(),
  /** Offline bills whose sync needs a manager's look */
  conflicts: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

export const openShiftSchema = z.object({ openingCashPaise: paise });
export const cashMovementSchema = z.object({
  type: z.enum(['IN', 'OUT']),
  amountPaise: paise.min(1),
  reason: text(120).min(3, 'Give a reason'),
});
export type CashMovementInput = z.infer<typeof cashMovementSchema>;
export const closeShiftSchema = z.object({
  countedCashPaise: paise,
  note: optionalText(200),
});

export const cancelInvoiceSchema = z.object({ reason: text(200).min(3, 'Give a reason') });

export const discountLimitSchema = z.object({
  /** null = no limit; basis points otherwise */
  maxDiscountBp: z.number().int().min(0).max(MAX_DISCOUNT_BP).nullable(),
});

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export interface OrderLineDto {
  id: string;
  menuItemId: string;
  variantId: string | null;
  name: string;
  modifiers: { name: string; pricePaise: number }[];
  notes: string | null;
  quantity: number;
  unitPricePaise: number;
  grossPaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxRateBp: number;
  sacHsnCode: string;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

export interface OrderTotalsDto {
  subtotalPaise: number;
  discountPaise: number;
  /** e.g. "10%" or "₹50 off" */
  discountLabel: string | null;
  serviceChargePaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
}

/** What the live board and kitchen need */
export interface OrderTicketDto {
  id: string;
  number: number;
  /** What the customer shows at the counter, e.g. A7K3 (orders from before Phase 4 have none) */
  pickupCode: string | null;
  outletId: string;
  channel: MenuChannel;
  type: OrderType;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  tableName: string | null;
  customerName: string | null;
  notes: string | null;
  lines: { name: string; quantity: number; modifiers: string[]; notes: string | null }[];
  totalPaise: number;
  createdAt: string;
  statusChangedAt: string;
  offline: boolean;
  syncConflict: string | null;
}

export interface PaymentDto {
  id: string;
  kind: 'PAYMENT' | 'REFUND';
  method: PaymentMethod;
  amountPaise: number;
  tenderedPaise: number | null;
  changePaise: number | null;
  reference: string | null;
  userName: string | null;
  createdAt: string;
}

export interface OrderDto extends OrderTicketDto {
  /** Tracker page with the signed token: the content of the pickup QR */
  trackUrl: string | null;
  customerPhone: string | null;
  docType: DocType;
  pricesIncludeTax: boolean;
  orderLines: OrderLineDto[];
  totals: OrderTotalsDto;
  paidPaise: number;
  refundedPaise: number;
  balancePaise: number;
  /** Paid through the gateway and not refunded yet: the most that can go back that way */
  onlineRefundablePaise: number;
  /** Gateway refunds, with how far the gateway is */
  gatewayRefunds: { amountPaise: number; status: 'PENDING' | 'PROCESSED' | 'FAILED' }[];
  payments: PaymentDto[];
  invoice: { id: string; number: string; status: 'ISSUED' | 'CANCELLED' } | null;
  history: {
    from: OrderStatus | null;
    to: OrderStatus;
    userName: string | null;
    reason: string | null;
    at: string;
  }[];
  placedByName: string | null;
  discountApprovedByName: string | null;
  cancelReason: string | null;
}

export interface InvoiceLineDto {
  description: string;
  sacHsnCode: string;
  quantity: number;
  unitPricePaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxRateBp: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

export interface CreditNoteDto {
  id: string;
  number: string;
  reason: string;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  breakup: TaxRateSummary[];
  issuedAt: string;
}

export interface InvoiceDto {
  id: string;
  orderId: string;
  orderNumber: number;
  number: string;
  financialYear: string;
  docType: DocType;
  status: 'ISSUED' | 'CANCELLED';
  /** Bill made by a POS while offline (device series) */
  offline: boolean;
  seller: {
    legalName: string;
    outletName: string;
    address: string;
    phone: string | null;
    gstin: string | null;
    fssaiNo: string | null;
    stateCode: string;
    stateName: string;
  };
  buyer: { name: string; gstin: string } | null;
  /** Place of supply: state code and name */
  placeOfSupply: string;
  lines: InvoiceLineDto[];
  taxSummary: TaxRateSummary[];
  totals: OrderTotalsDto;
  payments: {
    method: PaymentMethod;
    amountPaise: number;
    tenderedPaise: number | null;
    changePaise: number | null;
  }[];
  declaration: string | null;
  issuedAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
  creditNotes: CreditNoteDto[];
  printCount: number;
}

export interface ShiftMovementDto {
  id: string;
  type: 'IN' | 'OUT';
  amountPaise: number;
  reason: string;
  userName: string | null;
  createdAt: string;
}

export interface ShiftDto {
  id: string;
  outletId: string;
  deviceId: string;
  deviceName: string;
  openedByName: string | null;
  openedAt: string;
  openingCashPaise: number;
  closedByName: string | null;
  closedAt: string | null;
  countedCashPaise: number | null;
  expectedCashPaise: number | null;
  differencePaise: number | null;
  note: string | null;
  movements: ShiftMovementDto[];
}

export interface ShiftReportDto {
  shift: ShiftDto;
  byMethod: {
    method: PaymentMethod;
    count: number;
    paymentsPaise: number;
    refundsPaise: number;
    netPaise: number;
  }[];
  cash: {
    openingPaise: number;
    salesPaise: number;
    refundsPaise: number;
    inPaise: number;
    outPaise: number;
    expectedPaise: number;
    countedPaise: number | null;
    differencePaise: number | null;
  };
  orderCount: number;
  cancelledCount: number;
  discountPaise: number;
  totalPaise: number;
}

export interface PosConfigDto {
  outlet: {
    id: string;
    name: string;
    legalName: string;
    pricesIncludeTax: boolean;
    registration: 'REGULAR' | 'COMPOSITION' | 'UNREGISTERED';
    docType: DocType;
    serviceChargeBp: number;
    serviceChargeTaxRateBp: number;
    invoicePrefix: string;
  };
  /** Seller block for receipts (also printed on bills made offline) */
  seller: InvoiceDto['seller'];
  /** The register (PIN sign-in device); null when not signed in with a PIN */
  device: { id: string; name: string; code: string } | null;
  /** For bills made offline: the device's series and the last number the server has seen */
  offlineSeries: { series: string; financialYear: string; lastNumber: number } | null;
  shift: ShiftDto | null;
  tables: { id: string; name: string }[];
  /** Highest discount this user may give without a manager (basis points); null = no limit */
  discountLimitBp: number | null;
  /** Staff who can approve a bigger discount with their PIN */
  approvers: { id: string; name: string }[];
  itemTax: Record<string, { rateBp: number; sacHsnCode: string }>;
  /** The outlet's counter menu (same as the public menu, POS channel) */
  menu: PublicMenuDto;
  /** The café has a gateway connected: UPI QR and payment links can be used */
  onlinePayments: boolean;
}

/** Socket.IO events (PROJECT_PLAN §3) */
export const ORDER_EVENTS = {
  created: 'order.created',
  statusChanged: 'order.status_changed',
  paid: 'order.paid',
  updated: 'order.updated',
} as const;

export const SOCKET_PATH = '/api/socket.io';
export type SocketRoomKind = 'orders' | 'stock' | 'board';
