import type {
  Bill,
  DiscountInput,
  MenuChannel,
  OrderStatus,
  OrderType,
  PricedLineDto,
} from '@brewops/shared';
import type { Prisma } from '../../generated/prisma/client';
import { businessDate } from './business-date';

export interface HistoryStep {
  from: OrderStatus | null;
  to: OrderStatus;
  userId: string | null;
  reason?: string | null;
}

export const COUNTER_ACCEPTED: HistoryStep = {
  from: 'PLACED',
  to: 'ACCEPTED',
  userId: null,
  reason: 'Counter order, accepted automatically',
};
export const AUTO_ACCEPTED: HistoryStep = { ...COUNTER_ACCEPTED, reason: 'Accepted automatically' };

/** What happens to an order that was only waiting for its payment. */
export function paidSteps(
  channel: MenuChannel,
  autoAccept: boolean,
  userId: string | null,
): HistoryStep[] {
  const placed: HistoryStep = { from: 'PENDING_PAYMENT', to: 'PLACED', userId, reason: 'Paid' };
  if (channel === 'POS') return [placed, COUNTER_ACCEPTED];
  return autoAccept ? [placed, AUTO_ACCEPTED] : [placed];
}

/** A new order's row with its items, the same for counter, website and table orders. */
export function orderRow(o: {
  tenantId: string;
  outlet: { id: string; pricesIncludeTax: boolean };
  number: number;
  pickupCode: string;
  channel: MenuChannel;
  type: OrderType;
  status: OrderStatus;
  table: { id: string; name: string } | null;
  customerId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  notes?: string | null;
  bill: Bill;
  serviceChargeBp: number;
  discount?: DiscountInput | null;
  discountApprovedById?: string | null;
  paidPaise: number;
  paymentDueAt: Date | null;
  idempotencyKey: string | null;
  placedById?: string | null;
  deviceId?: string | null;
  offline?: boolean;
  at: Date;
  lines: readonly PricedLineDto[];
  lineNotes: readonly (string | null | undefined)[];
}) {
  const { tenantId, bill, at } = o;
  const discount = bill.discountPaise ? o.discount! : null;
  return {
    tenantId,
    outletId: o.outlet.id,
    number: o.number,
    pickupCode: o.pickupCode,
    businessDate: businessDate(at),
    channel: o.channel,
    type: o.type,
    status: o.status,
    paymentStatus: o.paidPaise > 0 ? 'PAID' : 'UNPAID',
    tableId: o.table?.id ?? null,
    tableName: o.table?.name ?? null,
    customerId: o.customerId ?? null,
    customerName: o.customerName ?? null,
    customerPhone: o.customerPhone ?? null,
    customerConsentAt: o.customerPhone ? at : null,
    notes: o.notes ?? null,
    docType: bill.docType,
    pricesIncludeTax: o.outlet.pricesIncludeTax,
    subtotalPaise: bill.subtotalPaise,
    discountType: discount?.type ?? null,
    discountValue: discount?.value ?? null,
    discountReason: discount?.reason ?? null,
    discountPaise: bill.discountPaise,
    discountApprovedById: o.discountApprovedById ?? null,
    serviceChargeBp: o.serviceChargeBp,
    serviceChargePaise: bill.serviceChargePaise,
    taxablePaise: bill.taxablePaise,
    cgstPaise: bill.cgstPaise,
    sgstPaise: bill.sgstPaise,
    igstPaise: bill.igstPaise,
    roundOffPaise: bill.roundOffPaise,
    totalPaise: bill.totalPaise,
    taxSummary: bill.taxSummary as unknown as Prisma.InputJsonValue,
    paidPaise: o.paidPaise,
    paymentDueAt: o.paymentDueAt,
    idempotencyKey: o.idempotencyKey,
    placedById: o.placedById ?? null,
    deviceId: o.deviceId ?? null,
    offline: !!o.offline,
    offlineCreatedAt: o.offline ? at : null,
    createdAt: at,
    statusChangedAt: at,
    items: {
      create: o.lines.map((line, i) => {
        const b = bill.lines[i]!;
        return {
          tenantId,
          menuItemId: line.menuItemId,
          variantId: line.variantId,
          name: line.name,
          quantity: line.quantity,
          unitPricePaise: b.unitPricePaise,
          grossPaise: b.grossPaise,
          discountPaise: b.discountPaise,
          taxablePaise: b.taxablePaise,
          taxRateBp: b.taxRateBp,
          sacHsnCode: line.sacHsnCode,
          cgstPaise: b.cgstPaise,
          sgstPaise: b.sgstPaise,
          igstPaise: b.igstPaise,
          totalPaise: b.totalPaise,
          notes: o.lineNotes[i] ?? null,
          sortOrder: i,
          modifiers: {
            create: line.modifiers.map((m) => ({
              tenantId,
              modifierId: m.id,
              name: m.name,
              pricePaise: m.pricePaise,
            })),
          },
        };
      }),
    },
  } satisfies Prisma.OrderUncheckedCreateInput;
}
