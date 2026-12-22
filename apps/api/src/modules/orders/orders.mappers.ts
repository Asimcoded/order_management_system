import type { OrderDto, OrderTicketDto, PaymentDto } from '@brewops/shared';
import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

export const TICKET_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' }, include: { modifiers: true } },
} satisfies Prisma.OrderInclude;
export type TicketRow = Prisma.OrderGetPayload<{ include: typeof TICKET_INCLUDE }>;

export const ORDER_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' }, include: { modifiers: true } },
  payments: { orderBy: { createdAt: 'asc' } },
  history: { orderBy: { createdAt: 'asc' } },
  invoice: { select: { id: true, number: true, status: true } },
  refunds: { where: { unneeded: false }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.OrderInclude;
export type OrderRow = Prisma.OrderGetPayload<{ include: typeof ORDER_INCLUDE }>;

/** id → name for the staff mentioned in a response (one query). */
export async function userNames(prisma: PrismaService, ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map<string, string>();
  const users = await prisma.db.user.findMany({
    where: { id: { in: unique } },
    select: { id: true, name: true },
  });
  return new Map(users.map((u) => [u.id, u.name]));
}

export function toTicket(o: TicketRow): OrderTicketDto {
  return {
    id: o.id,
    number: o.number,
    pickupCode: o.pickupCode,
    outletId: o.outletId,
    channel: o.channel,
    type: o.type,
    status: o.status,
    paymentStatus: o.paymentStatus,
    tableName: o.tableName,
    customerName: o.customerName,
    notes: o.notes,
    lines: o.items.map((i) => ({
      name: i.name,
      quantity: i.quantity,
      modifiers: i.modifiers.map((m) => m.name),
      notes: i.notes,
    })),
    totalPaise: o.totalPaise,
    createdAt: o.createdAt.toISOString(),
    statusChangedAt: o.statusChangedAt.toISOString(),
    offline: o.offline,
    syncConflict: o.syncConflict,
  };
}

const sum = (rows: { amountPaise: number }[]) => rows.reduce((s, r) => s + r.amountPaise, 0);

export function discountLabel(o: {
  discountType: string | null;
  discountValue: number | null;
  discountPaise: number;
}): string | null {
  if (!o.discountPaise) return null;
  return o.discountType === 'PERCENT' && o.discountValue ? `${o.discountValue / 100}%` : 'Flat';
}

export function toOrderDto(
  o: OrderRow,
  names: Map<string, string>,
  trackUrl: string | null,
): OrderDto {
  const payments: PaymentDto[] = o.payments.map((p) => ({
    id: p.id,
    kind: p.kind,
    method: p.method,
    amountPaise: p.amountPaise,
    tenderedPaise: p.tenderedPaise,
    changePaise: p.changePaise,
    reference: p.reference,
    userName: (p.userId && names.get(p.userId)) ?? null,
    createdAt: p.createdAt.toISOString(),
  }));
  return {
    ...toTicket(o),
    trackUrl,
    customerPhone: o.customerPhone,
    docType: o.docType,
    pricesIncludeTax: o.pricesIncludeTax,
    orderLines: o.items.map((i) => ({
      id: i.id,
      menuItemId: i.menuItemId,
      variantId: i.variantId,
      name: i.name,
      modifiers: i.modifiers.map((m) => ({ name: m.name, pricePaise: m.pricePaise })),
      notes: i.notes,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
      grossPaise: i.grossPaise,
      discountPaise: i.discountPaise,
      taxablePaise: i.taxablePaise,
      taxRateBp: i.taxRateBp,
      sacHsnCode: i.sacHsnCode,
      cgstPaise: i.cgstPaise,
      sgstPaise: i.sgstPaise,
      igstPaise: i.igstPaise,
      totalPaise: i.totalPaise,
    })),
    totals: {
      subtotalPaise: o.subtotalPaise,
      discountPaise: o.discountPaise,
      discountLabel: discountLabel(o),
      serviceChargePaise: o.serviceChargePaise,
      taxablePaise: o.taxablePaise,
      cgstPaise: o.cgstPaise,
      sgstPaise: o.sgstPaise,
      igstPaise: o.igstPaise,
      roundOffPaise: o.roundOffPaise,
      totalPaise: o.totalPaise,
    },
    paidPaise: o.paidPaise,
    refundedPaise: o.refundedPaise,
    balancePaise: Math.max(0, o.totalPaise - o.paidPaise),
    onlineRefundablePaise: Math.min(
      o.paidPaise - o.refundedPaise,
      sum(o.payments.filter((p) => p.kind === 'PAYMENT' && p.method === 'ONLINE')) - sum(o.refunds),
    ),
    gatewayRefunds: o.refunds.map((r) => ({ amountPaise: r.amountPaise, status: r.status })),
    payments,
    invoice: o.invoice,
    history: o.history.map((h) => ({
      from: h.fromStatus,
      to: h.toStatus,
      userName: (h.userId && names.get(h.userId)) ?? null,
      reason: h.reason,
      at: h.createdAt.toISOString(),
    })),
    placedByName: (o.placedById && names.get(o.placedById)) ?? null,
    discountApprovedByName: (o.discountApprovedById && names.get(o.discountApprovedById)) ?? null,
    cancelReason: o.cancelReason,
  };
}

export function orderNameIds(o: OrderRow): (string | null)[] {
  return [
    o.placedById,
    o.discountApprovedById,
    ...o.payments.map((p) => p.userId),
    ...o.history.map((h) => h.userId),
  ];
}
