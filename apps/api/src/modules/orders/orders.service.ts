import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillError,
  OPEN_ORDER_STATUSES,
  ORDER_EVENTS,
  ORDER_STATUS_LABELS,
  PAYMENT_WINDOW_MS,
  TRACKER_EVENTS,
  calculateBill,
  canTransition,
  discountBp,
  formatINR,
  istDayBounds,
  nextKitchenStatus,
  transitionPermissions,
  type Bill,
  type BoardEntryDto,
  type CreateOrderInput,
  type ManagerApproval,
  type OrderDto,
  type OrderListQuery,
  type OrderStatus,
  type OrderTicketDto,
  type PermissionKey,
  type RefundOrderInput,
  type SettleOrderInput,
  type TenderInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { isUniqueViolation } from '../../common/prisma-errors';
import type { PaymentIntent, Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { GatewayService, NOT_CONNECTED } from '../payments/gateway.service';
import { InvoicesService } from '../billing/invoices.service';
import { StockService, type StockEffect } from '../inventory/stock.service';
import { MenuPricingService } from '../menu/menu-pricing.service';
import { ShiftsService } from '../pos/shifts.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { EventsService, rooms } from '../realtime/events.service';
import { PickupService } from '../tracker/pickup.service';
import { businessDate } from './business-date';
import { COUNTER_ACCEPTED, orderRow, paidSteps, type HistoryStep } from './order-row';
import {
  ORDER_INCLUDE,
  TICKET_INCLUDE,
  orderNameIds,
  toOrderDto,
  toTicket,
  userNames,
} from './orders.mappers';

/** Offline bills older than this are stored as already completed (the kitchen served them long ago) */
const OFFLINE_COMPLETED_AFTER_MS = 2 * 60 * 60 * 1000;
/**
 * Orders of one outlet queue on its order-number and invoice-series rows, so in a rush a
 * transaction may wait a little for its turn (and for a pooled connection).
 */
export const BILLING_TX = { maxWait: 10_000, timeout: 20_000 };
const CHANGED_MEANWHILE = 'This order was just changed by someone else. Refresh and try again.';

const TENDER_PERMISSION: Record<TenderInput['method'], PermissionKey> = {
  CASH: 'payments.collect_cash',
  UPI: 'payments.collect_online',
  CARD: 'payments.collect_online',
};

/**
 * Orders (TASKS P3-03, P3-04, P3-07, P3-09, P3-14). Prices always come from the server's menu;
 * status changes only go through the state machine; every change is in the history and live.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: MenuPricingService,
    private readonly invoices: InvoicesService,
    private readonly shifts: ShiftsService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly resolver: PermissionResolverService,
    private readonly auth: AuthService,
    private readonly pickup: PickupService,
    private readonly gateway: GatewayService,
    private readonly notifications: NotificationsService,
    private readonly stock: StockService,
  ) {}

  // -------------------------------------------------------------------------
  // Create
  // -------------------------------------------------------------------------

  async create(input: CreateOrderInput, idempotencyKey?: string): Promise<OrderDto> {
    const ctx = requestContext.require();
    const outletId = this.outletId();
    const offline = input.offline ?? null;
    const key = offline?.id ?? idempotencyKey ?? null;
    if (key) {
      const existing = await this.prisma.db.order.findFirst({ where: { idempotencyKey: key } });
      if (existing) return this.replayed(existing.id, existing.outletId, outletId);
    }

    const db = this.prisma.db;
    const outlet = await db.outlet.findFirst({
      where: { id: outletId, ...(offline ? {} : { isActive: true }) },
    });
    if (!outlet) throw new BadRequestException('Unknown outlet');
    const now = new Date();
    const at = offline ? new Date(offline.createdAt) : now;
    const conflicts: string[] = [];
    let deviceCode = '';

    if (offline) {
      const device = this.shifts.requireDevice();
      if (at.getTime() > now.getTime() + 5 * 60 * 1000) {
        throw new BadRequestException('This offline bill’s time is in the future');
      }
      if (!input.payments?.length || input.payments.some((p) => p.method !== 'CASH')) {
        throw new BadRequestException('Bills made offline are cash only');
      }
      deviceCode = (await db.posDevice.findFirstOrThrow({ where: { id: device.deviceId } })).code;
    }

    // 1. Prices come from the menu, never from the client (TC-ORD-01, 03, 04)
    const priced = await this.pricing.price({ outletId, channel: 'POS', lines: input.lines }, at, {
      alreadySold: !!offline,
    });
    const charged = priced.map((line, i) => ({
      quantity: line.quantity,
      unitPricePaise: offline ? offline.lines[i]!.unitPricePaise : line.unitPricePaise,
      taxRateBp: offline ? offline.lines[i]!.taxRateBp : line.taxRateBp,
    }));
    if (offline) {
      priced.forEach((line, i) => {
        const c = charged[i]!;
        if (line.unitPricePaise !== c.unitPricePaise || line.taxRateBp !== c.taxRateBp) {
          conflicts.push(
            `${line.name} was billed at ${formatINR(c.unitPricePaise)}; the menu now says ${formatINR(line.unitPricePaise)}`,
          );
        }
      });
    }

    let table: { id: string; name: string } | null = null;
    if (input.tableId) {
      table = await db.diningTable.findFirst({
        where: { id: input.tableId, outletId, ...(offline ? {} : { isActive: true }) },
        select: { id: true, name: true },
      });
      if (!table) throw new BadRequestException('Unknown table');
    }

    // 2. The bill (same engine as the POS and website)
    const defaultTax = await db.taxClass.findFirst({ where: { isDefault: true, isActive: true } });
    const serviceChargeBp =
      input.serviceCharge && outlet.serviceChargeEnabled ? outlet.serviceChargeBp : 0;
    const bill = this.bill(() =>
      calculateBill({
        lines: charged,
        pricesIncludeTax: outlet.pricesIncludeTax,
        registration: outlet.gstRegistrationType,
        discount: input.discount
          ? { type: input.discount.type, value: input.discount.value }
          : null,
        serviceChargeBp,
        serviceChargeTaxRateBp: defaultTax?.rateBp ?? 500,
      }),
    );
    if (offline && bill.totalPaise !== offline.totalPaise) {
      conflicts.push(
        `The register charged ${formatINR(offline.totalPaise)}; the bill works out to ${formatINR(bill.totalPaise)}`,
      );
    }

    // 3. Discount within the cashier's limit, or approved by a manager's PIN (TC-ORD-11, 12)
    const approvedById =
      bill.discountPaise > 0
        ? await this.checkDiscount(
            outletId,
            discountBp(bill.subtotalPaise, bill.discountPaise),
            input.approval,
          )
        : null;

    // 4. Pay now (split allowed) or later (dine-in only)
    const tenders = input.payments ?? [];
    let shiftId: string | null = null;
    if (tenders.length) {
      this.checkTenderPermissions(tenders);
      if (offline) {
        const { deviceId } = this.shifts.requireDevice();
        const own = offline.shiftId
          ? await db.shift.findFirst({
              where: { id: offline.shiftId, deviceId },
              select: { id: true },
            })
          : null;
        const shift = own ?? (await this.shifts.current(deviceId));
        if (!shift) conflicts.push('No shift was open on the register for this cash bill');
        shiftId = shift?.id ?? null;
      } else {
        shiftId = (await this.shifts.requireOpen()).id;
      }
      this.checkTenderTotal(tenders, bill.totalPaise);
    } else if (input.awaitOnline) {
      if (!ctx.permissions?.has('payments.collect_online')) {
        throw new ForbiddenException('You don’t have permission to take online payments');
      }
      await this.shifts.requireOpen();
      if (!(await this.gateway.isActive())) throw new ConflictException(NOT_CONNECTED);
    } else if (input.type !== 'DINE_IN') {
      throw new BadRequestException('Takeaway orders are paid when they are placed');
    }
    if (input.buyer && !tenders.length) {
      throw new BadRequestException('Add the business’s GSTIN when the bill is paid');
    }
    if (input.buyer && bill.docType !== 'TAX_INVOICE') {
      throw new BadRequestException(
        'A business GSTIN goes on a Tax Invoice; this outlet doesn’t charge GST',
      );
    }

    // 5. Counter orders are accepted straight away (the cashier took them)
    const history: HistoryStep[] = input.awaitOnline
      ? [{ from: null, to: 'PENDING_PAYMENT', userId: ctx.userId ?? null }]
      : [{ from: null, to: 'PLACED', userId: ctx.userId ?? null }, COUNTER_ACCEPTED];
    let status: OrderStatus = input.awaitOnline ? 'PENDING_PAYMENT' : 'ACCEPTED';
    if (offline && now.getTime() - at.getTime() > OFFLINE_COMPLETED_AFTER_MS) {
      status = 'COMPLETED';
      history.push({
        from: 'ACCEPTED',
        to: 'COMPLETED',
        userId: null,
        reason: 'Synced after the register was offline',
      });
    }

    const paid = tenders.reduce((s, t) => s + t.amountPaise, 0);
    const tenantId = ctx.tenantId!;
    // Chosen before the transaction, which holds the outlet's order counter and must stay short
    const pickupCode = await this.pickup.freeCode(businessDate(at));
    // Ingredients leave the shelf when the order is placed, not while it waits for its payment
    const uses = input.awaitOnline
      ? new Map<string, number>()
      : await this.stock.usage(input.lines);
    let taken: StockEffect | null = null;
    let orderId: string;
    try {
      orderId = await this.prisma.transaction(async (tx) => {
        const number = await this.nextOrderNumber(tx, tenantId, outletId, at);
        const order = await tx.order.create({
          data: orderRow({
            tenantId,
            outlet,
            number,
            pickupCode,
            channel: 'POS',
            type: input.type,
            status,
            table,
            customerName: input.customerName,
            customerPhone: input.customerPhone,
            notes: input.notes,
            bill,
            serviceChargeBp,
            discount: input.discount,
            discountApprovedById: approvedById,
            paidPaise: paid,
            paymentDueAt: input.awaitOnline ? new Date(at.getTime() + PAYMENT_WINDOW_MS) : null,
            idempotencyKey: key,
            placedById: ctx.userId,
            deviceId: ctx.deviceId,
            offline: !!offline,
            at,
            lines: priced,
            lineNotes: input.lines.map((l) => l.notes),
          }),
          include: { items: { orderBy: { sortOrder: 'asc' }, include: { modifiers: true } } },
        });
        await this.writeHistory(tx, order.id, history, at);
        for (const tender of tenders) await this.recordPayment(tx, order, tender, shiftId, at);
        if (paid > 0) {
          const invoice = await this.invoices.issue(tx, order, {
            at,
            buyer: input.buyer,
            offline: offline
              ? { number: offline.invoiceNumber, deviceId: ctx.deviceId!, deviceCode }
              : null,
          });
          if (invoice.conflict) conflicts.push(invoice.conflict);
        }
        taken = await this.stock.take(tx, outletId, uses, order.id);
        if (conflicts.length) {
          await tx.order.update({
            where: { id: order.id },
            data: { syncConflict: conflicts.join('. ') },
          });
        }
        await this.audit.record(
          {
            action: offline ? 'order.offline_sync' : 'order.create',
            entity: 'order',
            entityId: order.id,
            after: {
              number,
              totalPaise: bill.totalPaise,
              payments: tenders.map((t) => ({ method: t.method, amountPaise: t.amountPaise })),
              ...(offline ? { invoiceNumber: offline.invoiceNumber, conflicts } : {}),
            },
          },
          tx,
        );
        if (approvedById) {
          await this.audit.record(
            {
              action: 'order.discount_approved',
              entity: 'order',
              entityId: order.id,
              after: {
                approvedById,
                discountPaise: bill.discountPaise,
                discountBp: discountBp(bill.subtotalPaise, bill.discountPaise),
                reason: input.discount?.reason ?? null,
              },
            },
            tx,
          );
        }
        return order.id;
      }, BILLING_TX);
    } catch (error) {
      // The same Idempotency-Key raced in from a retry: return the order the other request made.
      if (key && isUniqueViolation(error)) {
        const existing = await db.order.findFirst({ where: { idempotencyKey: key } });
        if (existing) return this.replayed(existing.id, existing.outletId, outletId);
      }
      // Another order took the same pickup code a moment ago: nothing was saved, start again
      if (isUniqueViolation(error) && (await this.pickup.isTaken(businessDate(at), pickupCode))) {
        return this.create(input, idempotencyKey);
      }
      throw error;
    }

    await this.stock.announce(taken);
    const dto = await this.get(orderId);
    // An order still waiting for its payment isn't news for the kitchen yet
    await this.publish(input.awaitOnline ? ORDER_EVENTS.updated : ORDER_EVENTS.created, dto);
    return dto;
  }

  // -------------------------------------------------------------------------
  // Read
  // -------------------------------------------------------------------------

  /** Orders of the current outlet; "today" uses IST day boundaries (TC-ORD-09). */
  async list(query: OrderListQuery): Promise<OrderTicketDto[]> {
    const where: Prisma.OrderWhereInput = {
      outletId: this.outletId(),
      status: query.status,
      channel: query.channel,
      type: query.type,
    };
    if (query.scope === 'today') {
      const { start, end } = istDayBounds(new Date());
      where.createdAt = { gte: start, lt: end };
    } else if (query.scope === 'open' && !query.status) {
      where.status = { in: [...OPEN_ORDER_STATUSES] };
    }
    if (query.conflicts) where.syncConflict = { not: null };
    if (query.q) {
      const q = query.q.replace(/^#/, '');
      where.OR = [
        ...(/^\d{1,6}$/.test(q) ? [{ number: Number(q) }] : []),
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q } },
        { pickupCode: q.toUpperCase() },
        { invoice: { number: { contains: q.toUpperCase() } } },
      ];
    }
    const orders = await this.prisma.db.order.findMany({
      where,
      include: TICKET_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: query.limit,
    });
    return orders.map(toTicket);
  }

  /** Tickets the kitchen works on: placed, accepted, preparing, ready */
  async kitchenTickets(): Promise<OrderTicketDto[]> {
    const orders = await this.prisma.db.order.findMany({
      where: {
        outletId: this.outletId(),
        status: { in: ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'] },
      },
      include: TICKET_INCLUDE,
      orderBy: { createdAt: 'asc' },
      take: 300,
    });
    return orders.map(toTicket);
  }

  async get(id: string): Promise<OrderDto> {
    const order = await this.prisma.db.order.findFirst({
      where: { id, outletId: this.outletId() },
      include: ORDER_INCLUDE,
    });
    if (!order) throw new NotFoundException('Order not found');
    return toOrderDto(
      order,
      await userNames(this.prisma, orderNameIds(order)),
      this.pickup.trackUrl(order),
    );
  }

  // -------------------------------------------------------------------------
  // Status (state machine, TC-ORD-05…08)
  // -------------------------------------------------------------------------

  async transition(id: string, to: OrderStatus): Promise<OrderDto> {
    const ctx = requestContext.require();
    if (to === 'CANCELLED' || to === 'REFUNDED') {
      throw new BadRequestException(`Use ${to === 'CANCELLED' ? 'cancel' : 'refund'} for this`);
    }
    const order = await this.find(id);
    const needs = transitionPermissions(order.status, to);
    if (needs === null) {
      throw new ConflictException(
        `A ${ORDER_STATUS_LABELS[order.status].toLowerCase()} order can’t be moved to ${ORDER_STATUS_LABELS[to].toLowerCase()}`,
      );
    }
    if (!needs.length) throw new ConflictException('Only the payment system can do this');
    if (!needs.some((key) => ctx.permissions?.has(key))) {
      throw new ForbiddenException({
        error: 'Forbidden',
        message: 'You don’t have permission to do this',
        details: { anyOf: needs },
      });
    }
    await this.prisma.transaction(async (tx) => {
      await this.move(tx, order, to, ctx.userId ?? null);
    });
    const dto = await this.get(id);
    await this.publish(ORDER_EVENTS.statusChanged, dto);
    return dto;
  }

  /**
   * Gives the order to the customer. If the kitchen hadn't marked it ready, the skipped stages
   * are written to the history too. Who may do that is checked by TrackerService.
   */
  async handover(id: string): Promise<OrderDto> {
    const userId = requestContext.require().userId ?? null;
    const order = await this.find(id);
    const early = order.status !== 'READY';
    const steps: HistoryStep[] = [];
    for (let from = order.status; from !== 'COMPLETED';) {
      const to = nextKitchenStatus(from);
      if (!to) throw new ConflictException('This order can’t be handed over');
      steps.push({ from, to, userId, reason: early ? 'Handed over before it was ready' : null });
      from = to;
    }
    if (!steps.length) throw new ConflictException('This order was already collected');
    await this.prisma.transaction(async (tx) => {
      const at = new Date();
      const updated = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        data: { status: 'COMPLETED', statusChangedAt: at },
      });
      if (!updated.count) throw new ConflictException(CHANGED_MEANWHILE);
      await this.writeHistory(tx, order.id, steps, at);
      if (early) {
        await this.audit.record(
          {
            action: 'order.handover_early',
            entity: 'order',
            entityId: order.id,
            before: { status: order.status },
          },
          tx,
        );
      }
    });
    const dto = await this.get(id);
    await this.publish(ORDER_EVENTS.statusChanged, dto);
    return dto;
  }

  /** Cancels an open order: its invoice is cancelled (number kept) and payments are refunded. */
  async cancel(id: string, reason: string): Promise<OrderDto> {
    const ctx = requestContext.require();
    const order = await this.find(id, { invoice: true, payments: true });
    if (order.status === 'COMPLETED' || order.status === 'REFUNDED') {
      throw new ConflictException('A completed order can’t be cancelled. Refund it instead.');
    }
    if (!canTransition(order.status, 'CANCELLED')) {
      throw new ConflictException(
        order.status === 'CANCELLED'
          ? 'This order is already cancelled'
          : 'The kitchen is already making this order, so it can’t be cancelled',
      );
    }
    const refundShift = ctx.deviceId ? await this.shifts.current(ctx.deviceId) : null;
    const paidOnline = order.payments
      .filter((p) => p.kind === 'PAYMENT' && p.method === 'ONLINE')
      .reduce((sum, p) => sum + p.amountPaise, 0);
    const returned = await this.prisma.transaction(async (tx) => {
      await this.move(tx, order, 'CANCELLED', ctx.userId ?? null, reason, {
        cancelReason: reason,
        ...(order.paidPaise > 0
          ? { refundedPaise: order.paidPaise, paymentStatus: 'REFUNDED' as const }
          : {}),
      });
      if (order.invoice?.status === 'ISSUED') {
        await this.invoices.cancel(tx, order.invoice.id, reason);
      }
      if (paidOnline > 0) await this.gateway.queueRefund(tx, order, paidOnline, reason);
      for (const payment of order.payments.filter((p) => p.kind === 'PAYMENT')) {
        const originalShift = payment.shiftId
          ? await tx.shift.findFirst({
              where: { id: payment.shiftId, closedAt: null },
              select: { id: true },
            })
          : null;
        await tx.payment.create({
          data: {
            tenantId: order.tenantId,
            outletId: order.outletId,
            orderId: order.id,
            kind: 'REFUND',
            method: payment.method,
            amountPaise: payment.amountPaise,
            reference: 'Order cancelled',
            // Online money doesn't pass through this register, unless it asked for it
            shiftId:
              payment.method === 'ONLINE'
                ? payment.shiftId
                : (refundShift?.id ?? originalShift?.id ?? null),
            deviceId: ctx.deviceId ?? null,
            userId: ctx.userId ?? null,
          },
        });
      }
      await this.audit.record(
        {
          action: 'order.cancel',
          entity: 'order',
          entityId: order.id,
          before: { status: order.status },
          after: {
            reason,
            refundedPaise: order.paidPaise,
            invoice: order.invoice?.number ?? null,
          },
        },
        tx,
      );
      return this.stock.giveBack(tx, order);
    });
    await this.stock.announce(returned);
    await this.gateway.closeIntents(order.id);
    if (paidOnline > 0) await this.gateway.sendRefunds({ orderId: order.id });
    const dto = await this.get(id);
    await this.publish(ORDER_EVENTS.statusChanged, dto);
    return dto;
  }

  /** The café can't take a website or table order: cancelled, refunded and the customer told (TC-ORD-13). */
  async reject(id: string, reason: string): Promise<OrderDto> {
    const order = await this.find(id);
    if (order.channel === 'POS' || order.status !== 'PLACED') {
      throw new ConflictException('Only a new online order can be rejected');
    }
    return this.cancel(id, reason);
  }

  /** A manager looked at a flagged order (offline bill, payment problem). */
  async clearFlag(id: string): Promise<OrderDto> {
    const order = await this.find(id);
    if (order.syncConflict) {
      await this.prisma.db.order.update({ where: { id }, data: { syncConflict: null } });
      await this.audit.record({
        action: 'order.checked',
        entity: 'order',
        entityId: id,
        before: { message: order.syncConflict },
      });
    }
    const dto = await this.get(id);
    await this.publish(ORDER_EVENTS.updated, dto);
    return dto;
  }

  /**
   * Money captured by the gateway for one of our payment requests. Called by webhooks, the
   * customer's browser and the payments job, in any order and any number of times: the order row is
   * locked and each gateway payment counts once (TC-PAY-05, 06, 08, 09).
   */
  async recordOnlinePayment(
    intent: PaymentIntent,
    payment: { id: string; amountPaise: number; currency: string },
  ): Promise<'PAID' | 'DUPLICATE' | 'UNNEEDED' | 'MISMATCH'> {
    const at = new Date();
    const uses = await this.usageOfOrder(intent.orderId);
    let placed = false;
    let taken: StockEffect | null = null;
    const result = await this.prisma.transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${intent.orderId}::uuid FOR UPDATE`;
      const { gatewayPaymentId } = await tx.paymentIntent.findFirstOrThrow({
        where: { id: intent.id },
      });
      if (gatewayPaymentId === payment.id) return 'DUPLICATE';
      const seen =
        (await tx.payment.findFirst({
          where: { method: 'ONLINE', kind: 'PAYMENT', reference: payment.id },
          select: { id: true },
        })) ??
        (await tx.gatewayRefund.findFirst({
          where: { unneeded: true, gatewayPaymentId: payment.id },
          select: { id: true },
        }));
      if (seen) return 'DUPLICATE';

      if (payment.amountPaise !== intent.amountPaise || payment.currency !== 'INR') {
        await tx.paymentIntent.update({
          where: { id: intent.id },
          data: { status: 'CLOSED', gatewayPaymentId: payment.id },
        });
        await this.gateway.flag(
          tx,
          intent.orderId,
          `Online payment ${payment.id} was for ${payment.currency} ${(payment.amountPaise / 100).toFixed(2)}, not ${formatINR(intent.amountPaise)}; check it in Razorpay`,
        );
        return 'MISMATCH';
      }

      const order = await tx.order.findFirstOrThrow({
        where: { id: intent.orderId },
        include: {
          items: { include: { modifiers: true }, orderBy: { sortOrder: 'asc' } },
          outlet: { select: { autoAcceptOnline: true } },
        },
      });
      await tx.paymentIntent.update({
        where: { id: intent.id },
        data: { status: 'PAID', gatewayPaymentId: payment.id },
      });

      const over = order.status === 'CANCELLED' || order.status === 'REFUNDED';
      if (over || order.totalPaise - order.paidPaise !== payment.amountPaise) {
        await tx.gatewayRefund.create({
          data: {
            tenantId: order.tenantId,
            outletId: order.outletId,
            orderId: order.id,
            gatewayPaymentId: payment.id,
            amountPaise: payment.amountPaise,
            reason: over ? 'Paid after the order was cancelled' : 'The order was already paid',
            unneeded: true,
          },
        });
        await this.gateway.flag(
          tx,
          order.id,
          `${formatINR(payment.amountPaise)} was paid online ${over ? 'after the order was cancelled' : 'although the order was already paid'} (${payment.id}); it is being refunded`,
        );
        return 'UNNEEDED';
      }

      await tx.payment.create({
        data: {
          tenantId: order.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          kind: 'PAYMENT',
          method: 'ONLINE',
          amountPaise: payment.amountPaise,
          reference: payment.id,
          shiftId: intent.shiftId,
          deviceId: intent.deviceId,
          userId: intent.userId,
          createdAt: at,
        },
      });
      const steps =
        order.status === 'PENDING_PAYMENT'
          ? paidSteps(order.channel, order.outlet.autoAcceptOnline, null)
          : [];
      placed = steps.length > 0;
      await tx.order.update({
        where: { id: order.id },
        data: {
          paidPaise: order.totalPaise,
          paymentStatus: 'PAID',
          paymentDueAt: null,
          ...(placed ? { status: steps.at(-1)!.to, statusChangedAt: at } : {}),
        },
      });
      if (placed) await this.writeHistory(tx, order.id, steps, at);
      await this.invoices.issue(tx, order, { at });
      if (placed) taken = await this.stock.take(tx, order.outletId, uses, order.id);
      await this.audit.record(
        {
          action: 'order.paid_online',
          entity: 'order',
          entityId: order.id,
          after: { paymentId: payment.id, amountPaise: payment.amountPaise },
        },
        tx,
      );
      return 'PAID';
    }, BILLING_TX);

    if (result === 'DUPLICATE') return result;
    await this.stock.announce(taken);
    if (result === 'PAID') await this.gateway.closeIntents(intent.orderId);
    if (result === 'UNNEEDED') await this.gateway.sendRefunds({ orderId: intent.orderId });
    const dto = await this.get(intent.orderId);
    await this.publish(
      placed ? ORDER_EVENTS.created : result === 'PAID' ? ORDER_EVENTS.paid : ORDER_EVENTS.updated,
      dto,
    );
    return result;
  }

  /** A pay-later (dine-in) bill settled at the end; split payments allowed (TC-PAY-02). */
  async settle(id: string, input: SettleOrderInput): Promise<OrderDto> {
    const order = await this.find(id, {
      items: { include: { modifiers: true }, orderBy: { sortOrder: 'asc' } },
    });
    if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
      throw new ConflictException('This order is cancelled');
    }
    if (order.paidPaise >= order.totalPaise) {
      throw new ConflictException('This order is already paid');
    }
    if (input.buyer && order.docType !== 'TAX_INVOICE') {
      throw new BadRequestException(
        'A business GSTIN goes on a Tax Invoice; this outlet doesn’t charge GST',
      );
    }
    this.checkTenderPermissions(input.payments);
    const shift = await this.shifts.requireOpen();
    this.checkTenderTotal(input.payments, order.totalPaise - order.paidPaise);
    const at = new Date();
    // It was waiting for an online payment, and the customer pays at the counter after all
    const steps =
      order.status === 'PENDING_PAYMENT'
        ? paidSteps('POS', true, requestContext.require().userId ?? null)
        : [];
    const uses = steps.length ? await this.usageOfOrder(order.id) : null;

    const taken = await this.prisma.transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: { id: order.id, paidPaise: order.paidPaise, status: order.status },
        data: {
          paidPaise: order.totalPaise,
          paymentStatus: 'PAID',
          paymentDueAt: null,
          ...(steps.length ? { status: steps.at(-1)!.to, statusChangedAt: at } : {}),
        },
      });
      if (!updated.count) throw new ConflictException(CHANGED_MEANWHILE);
      if (steps.length) await this.writeHistory(tx, order.id, steps, at);
      for (const tender of input.payments) {
        await this.recordPayment(tx, order, tender, shift.id, at);
      }
      await this.invoices.issue(tx, order, { at, buyer: input.buyer });
      await this.audit.record(
        {
          action: 'order.settle',
          entity: 'order',
          entityId: order.id,
          after: {
            payments: input.payments.map((p) => ({ method: p.method, amountPaise: p.amountPaise })),
          },
        },
        tx,
      );
      return uses ? this.stock.take(tx, order.outletId, uses, order.id) : null;
    }, BILLING_TX);
    await this.stock.announce(taken);
    await this.gateway.closeIntents(id);
    const dto = await this.get(id);
    await this.publish(steps.length ? ORDER_EVENTS.created : ORDER_EVENTS.paid, dto);
    return dto;
  }

  /** Refund after the order is done: credit note + money back; fully refunded → REFUNDED. */
  async refund(id: string, input: RefundOrderInput): Promise<OrderDto> {
    const ctx = requestContext.require();
    const order = await this.find(id, { invoice: true });
    if (order.status !== 'COMPLETED') {
      throw new ConflictException(
        order.status === 'REFUNDED'
          ? 'This order is already fully refunded'
          : 'Only completed orders are refunded. Cancel an open order instead.',
      );
    }
    const invoice = order.invoice;
    if (!invoice || invoice.status !== 'ISSUED') {
      throw new ConflictException('This order has no invoice to refund against');
    }
    const refundable = order.paidPaise - order.refundedPaise;
    const amount = input.amountPaise ?? refundable;
    if (refundable <= 0) throw new ConflictException('Nothing is left to refund on this order');
    if (amount > refundable) {
      throw new BadRequestException(
        `You can refund at most ${formatINR(refundable)} on this order`,
      );
    }
    const shift = ctx.deviceId ? await this.shifts.current(ctx.deviceId) : null;
    const full = amount === refundable;

    await this.prisma.transaction(async (tx) => {
      const updated = await tx.order.updateMany({
        where: { id: order.id, refundedPaise: order.refundedPaise, status: 'COMPLETED' },
        data: {
          refundedPaise: order.refundedPaise + amount,
          paymentStatus: full ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        },
      });
      if (!updated.count) throw new ConflictException(CHANGED_MEANWHILE);
      if (input.method === 'ONLINE') {
        await this.gateway.queueRefund(tx, order, amount, input.reason);
      }
      const note = await this.invoices.creditNote(tx, invoice, amount, input.reason);
      await tx.payment.create({
        data: {
          tenantId: order.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          kind: 'REFUND',
          method: input.method,
          amountPaise: amount,
          reference: note.number,
          shiftId: input.method === 'CASH' ? (shift?.id ?? null) : null,
          deviceId: ctx.deviceId ?? null,
          userId: ctx.userId ?? null,
        },
      });
      if (full) {
        await this.move(tx, order, 'REFUNDED', ctx.userId ?? null, input.reason);
      }
      await this.audit.record(
        {
          action: 'order.refund',
          entity: 'order',
          entityId: order.id,
          after: {
            amountPaise: amount,
            method: input.method,
            creditNote: note.number,
            reason: input.reason,
          },
        },
        tx,
      );
    });
    if (input.method === 'ONLINE') await this.gateway.sendRefunds({ orderId: id });
    const dto = await this.get(id);
    await this.publish(ORDER_EVENTS.updated, dto);
    return dto;
  }

  // -------------------------------------------------------------------------
  // Discounts (TASKS P3-09)
  // -------------------------------------------------------------------------

  /** Whether someone may give discounts at an outlet, and up to how much (null = no limit). */
  async discountLimit(
    userId: string,
    outletId: string,
  ): Promise<{ allowed: boolean; limitBp: number | null }> {
    const tenantId = requestContext.require().tenantId!;
    const effective = await this.resolver.resolve({ userId, tenantId, outletId });
    if (!effective.permissions.includes('orders.apply_discount')) {
      return { allowed: false, limitBp: 0 };
    }
    if (effective.isOwner) return { allowed: true, limitBp: null };
    const roles = await this.prisma.db.userRole.findMany({
      where: {
        userId,
        OR: [{ outletId: null }, { outletId }],
        role: { permissions: { some: { permission: { key: 'orders.apply_discount' } } } },
      },
      select: { role: { select: { maxDiscountBp: true } } },
    });
    const limits = roles.map((r) => r.role.maxDiscountBp);
    if (!limits.length || limits.includes(null)) return { allowed: true, limitBp: null };
    return { allowed: true, limitBp: Math.max(...(limits as number[])) };
  }

  /** Staff with a PIN who may approve discounts at this outlet (for the POS approval dialog). */
  async approvers(outletId: string): Promise<{ id: string; name: string }[]> {
    const ctx = requestContext.require();
    const users = await this.prisma.db.user.findMany({
      where: {
        status: 'ACTIVE',
        pinHash: { not: null },
        id: { not: ctx.userId },
        roles: { some: { OR: [{ outletId: null }, { outletId }] } },
      },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const limits = await Promise.all(users.map((u) => this.discountLimit(u.id, outletId)));
    return users.filter((_, i) => limits[i]!.allowed);
  }

  private async checkDiscount(
    outletId: string,
    bp: number,
    approval: ManagerApproval | null | undefined,
  ): Promise<string | null> {
    const ctx = requestContext.require();
    const mine = await this.discountLimit(ctx.userId!, outletId);
    if (mine.allowed && (mine.limitBp === null || bp <= mine.limitBp)) return null;
    if (!approval) {
      throw new ForbiddenException({
        error: 'Forbidden',
        message: mine.allowed
          ? `Discounts above ${mine.limitBp! / 100}% need a manager’s approval`
          : 'You can’t give discounts. Ask a manager to approve with their PIN.',
        details: { code: 'DISCOUNT_APPROVAL_REQUIRED', limitBp: mine.allowed ? mine.limitBp : 0 },
      });
    }
    const approver = await this.auth.verifyStaffPin(approval.userId, approval.pin, outletId, {
      deviceId: ctx.deviceId,
      wrong: () => new ForbiddenException('That manager PIN is wrong'),
    });
    const theirs = await this.discountLimit(approver.id, outletId);
    if (!theirs.allowed || (theirs.limitBp !== null && bp > theirs.limitBp)) {
      throw new ForbiddenException('That person can’t approve a discount this big');
    }
    return approver.id;
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /** Ingredients an order that is already saved will use, by its recipes */
  private async usageOfOrder(orderId: string): Promise<ReadonlyMap<string, number>> {
    const items = await this.prisma.db.orderItem.findMany({
      where: { orderId },
      include: { modifiers: { select: { modifierId: true } } },
    });
    return this.stock.usage(
      items.map((i) => ({
        menuItemId: i.menuItemId,
        variantId: i.variantId,
        modifierIds: i.modifiers.flatMap((m) => m.modifierId ?? []),
        quantity: i.quantity,
      })),
    );
  }

  private bill(fn: () => Bill): Bill {
    try {
      return fn();
    } catch (error) {
      if (error instanceof BillError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private checkTenderPermissions(tenders: readonly TenderInput[]): void {
    const permissions = requestContext.require().permissions;
    for (const tender of tenders) {
      if (!permissions?.has(TENDER_PERMISSION[tender.method])) {
        throw new ForbiddenException(
          `You don’t have permission to take ${tender.method === 'CASH' ? 'cash' : tender.method} payments`,
        );
      }
    }
  }

  private checkTenderTotal(tenders: readonly TenderInput[], due: number): void {
    const sum = tenders.reduce((s, t) => s + t.amountPaise, 0);
    if (sum !== due) {
      throw new BadRequestException(
        `Payments add up to ${formatINR(sum)} but ${formatINR(due)} is due`,
      );
    }
  }

  private async recordPayment(
    tx: TransactionClient,
    order: { id: string; tenantId: string; outletId: string },
    tender: TenderInput,
    shiftId: string | null,
    at: Date,
  ): Promise<void> {
    const ctx = requestContext.require();
    const cash = tender.method === 'CASH';
    const tendered = cash ? (tender.tenderedPaise ?? tender.amountPaise) : null;
    await tx.payment.create({
      data: {
        tenantId: order.tenantId,
        outletId: order.outletId,
        orderId: order.id,
        kind: 'PAYMENT',
        method: tender.method,
        amountPaise: tender.amountPaise,
        tenderedPaise: tendered,
        changePaise: tendered === null ? null : tendered - tender.amountPaise,
        reference: tender.reference ?? null,
        shiftId,
        deviceId: ctx.deviceId ?? null,
        userId: ctx.userId ?? null,
        createdAt: at,
      },
    });
  }

  /** Moves the order if it is still in the status we read (another screen may have moved it). */
  private async move(
    tx: TransactionClient,
    order: { id: string; status: OrderStatus; paidPaise: number },
    to: OrderStatus,
    userId: string | null,
    reason: string | null = null,
    data: Prisma.OrderUpdateManyMutationInput = {},
  ): Promise<void> {
    const at = new Date();
    const updated = await tx.order.updateMany({
      where: {
        id: order.id,
        status: order.status,
        // An online payment may arrive at this very moment: cancelling must know about it
        ...(to === 'CANCELLED' ? { paidPaise: order.paidPaise } : {}),
      },
      data: { ...data, status: to, statusChangedAt: at },
    });
    if (!updated.count) throw new ConflictException(CHANGED_MEANWHILE);
    await this.writeHistory(tx, order.id, [{ from: order.status, to, userId, reason }], at);
  }

  async writeHistory(
    tx: TransactionClient,
    orderId: string,
    steps: HistoryStep[],
    at: Date,
  ): Promise<void> {
    const tenantId = requestContext.require().tenantId!;
    await tx.orderStatusHistory.createMany({
      data: steps.map((step, i) => ({
        tenantId,
        orderId,
        fromStatus: step.from,
        toStatus: step.to,
        userId: step.userId,
        reason: step.reason ?? null,
        createdAt: new Date(at.getTime() + i),
      })),
    });
  }

  /** Daily order number per outlet; the counter row stays locked until the order commits. */
  async nextOrderNumber(
    tx: TransactionClient,
    tenantId: string,
    outletId: string,
    at: Date,
  ): Promise<number> {
    const rows = await tx.$queryRaw<{ last_number: number }[]>`
      INSERT INTO order_counters (tenant_id, outlet_id, business_date, last_number)
      VALUES (${tenantId}::uuid, ${outletId}::uuid, ${businessDate(at)}::date, 1)
      ON CONFLICT (outlet_id, business_date)
      DO UPDATE SET last_number = order_counters.last_number + 1
      RETURNING last_number`;
    return rows[0]!.last_number;
  }

  private async find<I extends Prisma.OrderInclude = Record<string, never>>(
    id: string,
    include?: I,
  ) {
    const order = await this.prisma.db.order.findFirst({
      where: { id, outletId: this.outletId() },
      include: (include ?? {}) as I,
    });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  private async replayed(id: string, orderOutletId: string, outletId: string): Promise<OrderDto> {
    if (orderOutletId !== outletId) {
      throw new ConflictException('This Idempotency-Key was already used for another order');
    }
    return this.get(id);
  }

  /** The outlet this request works in */
  outletId(): string {
    const ctx = requestContext.require();
    const outletId = ctx.lockedOutletId ?? ctx.outletId;
    if (!outletId) throw new BadRequestException('Choose an outlet (X-Outlet-Id)');
    return outletId;
  }

  async publish(event: string, order: OrderDto): Promise<void> {
    const ticket: OrderTicketDto = {
      id: order.id,
      number: order.number,
      pickupCode: order.pickupCode,
      outletId: order.outletId,
      channel: order.channel,
      type: order.type,
      status: order.status,
      paymentStatus: order.paymentStatus,
      tableName: order.tableName,
      customerName: order.customerName,
      notes: order.notes,
      lines: order.lines,
      totalPaise: order.totalPaise,
      createdAt: order.createdAt,
      statusChangedAt: order.statusChangedAt,
      offline: order.offline,
      syncConflict: order.syncConflict,
    };
    await this.events.publish(rooms.outletOrders(order.outletId), event, ticket);
    await this.notifications.orderChanged(order);
    if (!order.pickupCode) return;
    const { status, statusChangedAt } = order;
    await this.events.publish(rooms.order(order.id), TRACKER_EVENTS.order, {
      status,
      statusChangedAt,
      // Settled at the counter: the page takes its "Pay now" away
      ...(order.balancePaise === 0 ? { canPay: false } : {}),
    });
    // Orders for a table are served there, so they aren't called on the board
    if (
      event !== ORDER_EVENTS.paid &&
      order.tableName === null &&
      order.status !== 'PENDING_PAYMENT'
    ) {
      const entry: BoardEntryDto = { code: order.pickupCode, status, statusChangedAt };
      await this.events.publish(rooms.outletBoard(order.outletId), TRACKER_EVENTS.board, entry);
    }
  }
}
