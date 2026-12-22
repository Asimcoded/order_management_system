import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BillError,
  ORDER_EVENTS,
  PAYMENT_WINDOW_MS,
  calculateBill,
  openState,
  type Bill,
  type CartLineInput,
  type CheckoutDto,
  type CustomerChannel,
  type OpeningHours,
  type OrderStatus,
  type PricedLineDto,
  type PublicOrderDto,
  type PublicOrderInput,
  type PublicQuoteDto,
  type PublicQuoteInput,
  type VerifyPaymentInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { isUniqueViolation } from '../../common/prisma-errors';
import { RateLimiterService } from '../../common/security/rate-limiter.service';
import type { Customer, Outlet } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { StockService, type StockEffect } from '../inventory/stock.service';
import { MenuPricingService } from '../menu/menu-pricing.service';
import { businessDate } from '../orders/business-date';
import { AUTO_ACCEPTED, orderRow, type HistoryStep } from '../orders/order-row';
import { BILLING_TX, OrdersService } from '../orders/orders.service';
import { GatewayService, NOT_CONNECTED } from '../payments/gateway.service';
import { PaymentsService } from '../payments/payments.service';
import { PrismaService } from '../prisma/prisma.service';
import { PickupService } from '../tracker/pickup.service';

/** More new unpaid orders than this from one table looks like a prank */
const MAX_WAITING_PER_TABLE = 8;

/**
 * Orders customers place themselves: pickup from the website (paid first) and from a table's QR
 * code (paid online or at the counter) (TASKS P5-06, P5-07). Prices always come from the menu.
 */
@Injectable()
export class OnlineOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: MenuPricingService,
    private readonly orders: OrdersService,
    private readonly payments: PaymentsService,
    private readonly gateway: GatewayService,
    private readonly pickup: PickupService,
    private readonly limiter: RateLimiterService,
    private readonly audit: AuditService,
    private readonly stock: StockService,
  ) {}

  async quote(input: PublicQuoteInput): Promise<PublicQuoteDto> {
    const { ip } = requestContext.require();
    await this.limiter.consume({ key: `quote:${ip}`, limit: 120, windowSeconds: 60 });
    const outlet = await this.outlet(input.outlet);
    const { lines, bill } = await this.price(outlet, input.channel, input.lines);
    return {
      lines: lines.map((l) => ({
        name: l.name,
        quantity: l.quantity,
        unitPricePaise: l.unitPricePaise,
        lineTotalPaise: l.lineTotalPaise,
      })),
      subtotalPaise: bill.subtotalPaise,
      taxPaise: bill.taxPaise,
      pricesIncludeTax: outlet.pricesIncludeTax,
      roundOffPaise: bill.roundOffPaise,
      totalPaise: bill.totalPaise,
    };
  }

  /**
   * Places an order. Online payment: it waits (unseen by the kitchen) until the gateway says paid.
   * The same Idempotency-Key gives back the same order, so a retry never makes a second one.
   */
  async create(
    input: PublicOrderInput,
    idempotencyKey: string,
    customer: Customer | null,
  ): Promise<PublicOrderDto> {
    const ctx = requestContext.require();
    const key = `web:${idempotencyKey}`;
    const existing = await this.prisma.db.order.findFirst({ where: { idempotencyKey: key } });
    if (existing) return this.answer(existing.id, existing.outletId);
    await this.limiter.consume({ key: `order:${ctx.ip}`, limit: 30, windowSeconds: 10 * 60 });

    const at = new Date();
    const outlet = await this.outlet(input.outlet);
    const channel: CustomerChannel = input.tableCode ? 'TABLE' : 'ONLINE';
    await this.requireOrdering(outlet, channel, at);
    const table = input.tableCode
      ? await this.prisma.db.diningTable.findFirst({
          where: { code: input.tableCode, outletId: outlet.id, isActive: true },
          select: { id: true, name: true },
        })
      : null;
    if (input.tableCode && !table) {
      throw new NotFoundException('This table code no longer works. Please ask the staff.');
    }
    const phone = customer?.phone ?? input.phone ?? null;
    if (channel === 'ONLINE' && !phone) {
      throw new BadRequestException('Enter your mobile number, so we can tell you when it’s ready');
    }
    const payOnline = input.payment === 'ONLINE';
    if (payOnline && !(await this.gateway.isActive())) throw new ConflictException(NOT_CONNECTED);
    if (!payOnline && table) {
      const waiting = await this.prisma.db.order.count({
        where: { tableId: table.id, status: 'PLACED', paymentStatus: 'UNPAID' },
      });
      if (waiting >= MAX_WAITING_PER_TABLE) {
        throw new HttpException(
          'This table already has several new orders. Please ask the staff.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const { lines, bill } = await this.price(outlet, channel, input.lines, at);
    if (bill.totalPaise !== input.expectedTotalPaise) {
      throw new ConflictException({
        error: 'Conflict',
        message: 'The menu has just changed. Please check the new total.',
        details: { code: 'PRICE_CHANGED', totalPaise: bill.totalPaise },
      });
    }

    const accepted = !payOnline && outlet.autoAcceptOnline;
    const status: OrderStatus = payOnline ? 'PENDING_PAYMENT' : accepted ? 'ACCEPTED' : 'PLACED';
    const history: HistoryStep[] = [
      { from: null, to: payOnline ? 'PENDING_PAYMENT' : 'PLACED', userId: null },
      ...(accepted ? [AUTO_ACCEPTED] : []),
    ];
    const tenantId = ctx.tenantId!;
    const pickupCode = await this.pickup.freeCode(businessDate(at));
    const uses = payOnline ? new Map<string, number>() : await this.stock.usage(input.lines);
    let taken: StockEffect | null = null;
    let orderId: string;
    try {
      orderId = await this.prisma.transaction(async (tx) => {
        const number = await this.orders.nextOrderNumber(tx, tenantId, outlet.id, at);
        const order = await tx.order.create({
          data: orderRow({
            tenantId,
            outlet,
            number,
            pickupCode,
            channel,
            type: table ? 'DINE_IN' : 'TAKEAWAY',
            status,
            table,
            customerId: customer?.id,
            customerName: input.name,
            customerPhone: phone,
            notes: input.notes,
            bill,
            serviceChargeBp: 0,
            paidPaise: 0,
            paymentDueAt: payOnline ? new Date(at.getTime() + PAYMENT_WINDOW_MS) : null,
            idempotencyKey: key,
            at,
            lines,
            lineNotes: input.lines.map((l) => l.notes),
          }),
          select: { id: true },
        });
        await this.orders.writeHistory(tx, order.id, history, at);
        if (customer && !customer.name) {
          await tx.customer.update({ where: { id: customer.id }, data: { name: input.name } });
        }
        await this.audit.record(
          {
            action: 'order.create_online',
            entity: 'order',
            entityId: order.id,
            after: { number, channel, totalPaise: bill.totalPaise, payment: input.payment },
          },
          tx,
        );
        taken = await this.stock.take(tx, outlet.id, uses, order.id);
        return order.id;
      }, BILLING_TX);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.prisma.db.order.findFirst({ where: { idempotencyKey: key } });
      if (raced) return this.answer(raced.id, raced.outletId);
      if (await this.pickup.isTaken(businessDate(at), pickupCode)) {
        return this.create(input, idempotencyKey, customer);
      }
      throw error;
    }

    await this.stock.announce(taken);
    if (!payOnline) {
      await this.inOutlet(outlet.id, async () =>
        this.orders.publish(ORDER_EVENTS.created, await this.orders.get(orderId)),
      );
    }
    return this.answer(orderId, outlet.id);
  }

  /** Pay (again) from the tracker page. Only with the signed link, and without personal details. */
  async checkout(token: string): Promise<CheckoutDto> {
    const order = await this.byToken(token);
    const checkout = await this.payments.checkout(order.id);
    return { ...checkout, customerName: null, customerPhone: null };
  }

  /** The browser reports a finished payment. The webhook may have been faster (TC-PAY-08). */
  async verify(token: string, input: VerifyPaymentInput): Promise<{ status: OrderStatus }> {
    const { id } = await this.byToken(token);
    await this.payments.verifyCheckout(id, input);
    return { status: (await this.byToken(token)).status };
  }

  private async byToken(token: string) {
    const { ip } = requestContext.require();
    await this.limiter.consume({ key: `pay:${ip}`, limit: 60, windowSeconds: 60 });
    return this.pickup.byToken(token);
  }

  private async answer(orderId: string, outletId: string): Promise<PublicOrderDto> {
    const order = await this.prisma.db.order.findFirstOrThrow({ where: { id: orderId, outletId } });
    return {
      token: this.pickup.token(order),
      code: order.pickupCode!,
      status: order.status,
      type: order.type,
      totalPaise: order.totalPaise,
      checkout: order.status === 'PENDING_PAYMENT' ? await this.payments.checkout(order.id) : null,
    };
  }

  private async outlet(slug: string): Promise<Outlet> {
    const outlet = await this.prisma.db.outlet.findFirst({ where: { slug, isActive: true } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    return outlet;
  }

  private async requireOrdering(outlet: Outlet, channel: CustomerChannel, at: Date) {
    const allowed = channel === 'TABLE' ? outlet.acceptsTableOrders : outlet.acceptsOnlineOrders;
    const inPlan = await this.prisma.db.planFeature.findFirst({
      where: { feature: 'online_ordering', plan: { tenants: { some: { id: outlet.tenantId } } } },
      select: { feature: true },
    });
    if (!allowed || !inPlan) {
      throw new ConflictException(
        channel === 'TABLE'
          ? 'Please order at the counter. Ordering from the table is switched off.'
          : `${outlet.name} isn’t taking online orders right now`,
      );
    }
    const { open, opensAt } = openState(outlet.openingHours as OpeningHours, at);
    if (!open) {
      throw new ConflictException(
        `${outlet.name} is closed${opensAt ? `. It opens ${opensAt}` : ''}`,
      );
    }
  }

  private async price(
    outlet: Outlet,
    channel: CustomerChannel,
    cart: CartLineInput[],
    at = new Date(),
  ): Promise<{ lines: PricedLineDto[]; bill: Bill }> {
    const lines = await this.pricing.price({ outletId: outlet.id, channel, lines: cart }, at);
    try {
      // No service charge: customers must be able to refuse it, and nobody is there to ask
      const bill = calculateBill({
        lines,
        pricesIncludeTax: outlet.pricesIncludeTax,
        registration: outlet.gstRegistrationType,
      });
      return { lines, bill };
    } catch (error) {
      if (error instanceof BillError) throw new BadRequestException(error.message);
      throw error;
    }
  }

  private inOutlet<T>(outletId: string, fn: () => Promise<T>): Promise<T> {
    return requestContext.run({ ...requestContext.require(), outletId }, fn);
  }
}
