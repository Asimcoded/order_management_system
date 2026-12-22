import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  PAYMENT_WINDOW_MS,
  formatINR,
  type CheckoutDto,
  type OrderDto,
  type PaymentRequestDto,
  type PaymentRequestInput,
  type VerifyPaymentInput,
} from '@brewops/shared';
import { requestContext, runAsPlatform, runAsTenant } from '../../common/context/request-context';
import { isUniqueViolation } from '../../common/prisma-errors';
import { safeEqual } from '../../common/security/crypto';
import { ENV, type Env } from '../../config/env';
import type { PaymentIntent, Prisma } from '../../generated/prisma/client';
import { JobsService } from '../jobs/jobs.service';
import { OrdersService } from '../orders/orders.service';
import { ShiftsService } from '../pos/shifts.service';
import { PrismaService } from '../prisma/prisma.service';
import { GatewayService } from './gateway.service';
import { GatewayError, type GatewayPayment, type PaymentProvider } from './payment-provider';
import { razorpaySignature } from './razorpay.provider';

/** Razorpay needs QR codes and links to live at least 15 minutes */
const REQUEST_TTL_MS = 17 * 60 * 1000;
/** The smallest amount Razorpay takes: ₹1 */
const MIN_ONLINE_PAISE = 100;
/** How long after a request the gateway is still asked about late payments */
const LATE_PAYMENT_MS = 24 * 60 * 60 * 1000;
/** If the gateway can't be reached, an unpaid order waits this much longer before it is cancelled */
const UNREACHABLE_GRACE_MS = 45 * 60 * 1000;
const UNPAID = 'Not paid in time';

interface WebhookBody {
  event?: unknown;
  payload?: Record<string, { entity?: Record<string, unknown> } | undefined>;
}

/**
 * Payments through the café's gateway (TASKS P5-03…P5-05, P5-08). The gateway is the truth about
 * money: whoever reports a payment (webhook, browser, job), it ends in OrdersService.recordOnlinePayment.
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger('Payments');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly gateway: GatewayService,
    private readonly orders: OrdersService,
    private readonly shifts: ShiftsService,
    jobs: JobsService,
  ) {
    jobs.every('payments.sweep', 60_000, () => this.sweep());
  }

  // -------------------------------------------------------------------------
  // Asking for money
  // -------------------------------------------------------------------------

  /** The gateway order a customer pays on the website; the same one again while it is open. */
  async checkout(orderId: string): Promise<CheckoutDto> {
    const order = await this.unpaid(orderId);
    const { api, keyId } = await this.gateway.provider();
    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: order.tenantId },
      select: { name: true },
    });
    let intent = await this.prisma.db.paymentIntent.findFirst({
      where: {
        orderId,
        kind: 'CHECKOUT',
        status: 'CREATED',
        amountPaise: order.duePaise,
        expiresAt: { gt: new Date() },
      },
    });
    if (!intent) {
      const expiresAt = order.paymentDueAt ?? new Date(Date.now() + PAYMENT_WINDOW_MS);
      const created = await reach(api.createOrder(this.request(order, expiresAt)));
      intent = await this.prisma.db.paymentIntent.create({
        data: this.intentRow(order, 'CHECKOUT', created.id, expiresAt),
      });
    }
    return {
      scriptUrl: this.env.RAZORPAY_CHECKOUT_URL,
      keyId,
      gatewayOrderId: intent.gatewayId,
      amountPaise: intent.amountPaise,
      cafeName: tenant.name,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      payBy: order.paymentDueAt?.toISOString() ?? null,
    };
  }

  /** UPI QR on the counter's screen, or a payment link by SMS (TC-PAY-11). Replaces an open one. */
  async requestAtCounter(orderId: string, input: PaymentRequestInput): Promise<PaymentRequestDto> {
    const ctx = requestContext.require();
    const shift = await this.shifts.requireOpen();
    const order = await this.unpaid(orderId, this.orders.outletId());
    const { api } = await this.gateway.provider();
    const phone = input.phone ?? order.customerPhone;
    if (input.kind === 'LINK' && !phone) {
      throw new BadRequestException('Enter the customer’s mobile number for the payment link');
    }
    await this.gateway.closeIntents(orderId);
    const expiresAt = new Date(Date.now() + REQUEST_TTL_MS);
    const request = this.request(order, expiresAt);
    const made =
      input.kind === 'QR'
        ? await reach(api.createQr(request).then((q) => ({ id: q.id, url: q.imageUrl })))
        : await reach(api.createLink({ ...request, phone: phone! }));
    const intent = await this.prisma.db.paymentIntent.create({
      data: {
        ...this.intentRow(order, input.kind, made.id, expiresAt),
        url: made.url,
        shiftId: shift.id,
        deviceId: ctx.deviceId ?? null,
        userId: ctx.userId ?? null,
      },
    });
    if (order.status === 'PENDING_PAYMENT') {
      await this.prisma.db.order.updateMany({
        where: { id: orderId, status: 'PENDING_PAYMENT' },
        data: { paymentDueAt: expiresAt },
      });
    }
    return {
      id: intent.id,
      kind: input.kind,
      amountPaise: intent.amountPaise,
      imageUrl: input.kind === 'QR' ? made.url : null,
      url: input.kind === 'LINK' ? made.url : null,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** Asks the gateway now, for a counter that heard nothing (webhook late or not reachable). */
  async check(orderId: string): Promise<OrderDto> {
    await this.orders.get(orderId); // only this outlet's orders
    await this.reconcile(orderId);
    return this.orders.get(orderId);
  }

  private request(order: UnpaidOrder, expiresAt: Date) {
    return {
      amountPaise: order.duePaise,
      // Unique per request (links need that), at most 40 characters
      receipt: `${order.number}-${Date.now().toString(36)}-${order.id.slice(-12)}`,
      description: `Order #${order.number}`,
      notes: { tenant_id: order.tenantId, order_id: order.id },
      expiresAt,
    };
  }

  private intentRow(
    order: UnpaidOrder,
    kind: PaymentIntent['kind'],
    gatewayId: string,
    expiresAt: Date,
  ) {
    return {
      tenantId: order.tenantId,
      outletId: order.outletId,
      orderId: order.id,
      kind,
      gatewayId,
      amountPaise: order.duePaise,
      expiresAt,
    };
  }

  private async unpaid(id: string, outletId?: string): Promise<UnpaidOrder> {
    const order = await this.prisma.db.order.findFirst({
      where: { id, outletId },
      select: UNPAID_SELECT,
    });
    if (!order) throw new NotFoundException('Order not found');
    if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
      throw new ConflictException('This order was cancelled');
    }
    const duePaise = order.totalPaise - order.paidPaise;
    if (duePaise <= 0) throw new ConflictException('This order is already paid');
    if (duePaise < MIN_ONLINE_PAISE) {
      throw new ConflictException(
        `Amounts under ${formatINR(MIN_ONLINE_PAISE)} can’t be paid online`,
      );
    }
    return { ...order, duePaise };
  }

  // -------------------------------------------------------------------------
  // Hearing about money
  // -------------------------------------------------------------------------

  /** The browser after paying. The signature proves it came from the gateway; the amount is still asked. */
  async verifyCheckout(orderId: string, input: VerifyPaymentInput): Promise<void> {
    const intent = await this.prisma.db.paymentIntent.findFirst({
      where: { orderId, kind: 'CHECKOUT', gatewayId: input.gatewayOrderId },
    });
    const { api } = await this.gateway.provider({ evenIfOff: true });
    if (
      !intent ||
      !api.checkoutSignatureValid(intent.gatewayId, input.gatewayPaymentId, input.signature)
    ) {
      throw new BadRequestException('This payment couldn’t be verified');
    }
    await this.settle(api, intent, await reach(api.payment(input.gatewayPaymentId)));
  }

  /**
   * `/webhooks/razorpay/{tenantId}`. Returns whether the signature is this café's (TC-PAY-04, 07).
   * Throws when processing failed, so the gateway delivers the event again.
   */
  async webhook(
    tenantId: string,
    rawBody: Buffer,
    signature: string,
    eventId: string | undefined,
  ): Promise<boolean> {
    return this.inCafe(tenantId, null, async () => {
      const secret = await this.gateway.webhookSecret();
      if (!secret || !safeEqual(razorpaySignature(secret, rawBody), signature)) {
        this.logger.warn({ tenantId, eventId }, 'Webhook refused: wrong signature');
        return false;
      }
      const body = parseJson(rawBody);
      const type = typeof body.event === 'string' ? body.event : 'unknown';
      // Without an event id, the body itself tells whether it is the same one
      const key = eventId ?? razorpaySignature('event', rawBody);
      const db = this.prisma.db;
      try {
        await db.webhookEvent.create({
          data: { tenantId, eventId: key, type, payload: withoutPersonalData(body) },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const before = await db.webhookEvent.findFirstOrThrow({ where: { eventId: key } });
        if (before.status === 'PROCESSED' || before.status === 'IGNORED') return true;
      }
      try {
        const status = (await this.handleEvent(type, body)) ? 'PROCESSED' : 'IGNORED';
        await db.webhookEvent.updateMany({
          where: { eventId: key },
          data: { status, processedAt: new Date(), error: null },
        });
      } catch (error) {
        await db.webhookEvent.updateMany({
          where: { eventId: key },
          data: { status: 'FAILED', error: String(error).slice(0, 300) },
        });
        throw error;
      }
      return true;
    });
  }

  private async handleEvent(type: string, body: WebhookBody): Promise<boolean> {
    const entity = (name: string) => body.payload?.[name]?.entity ?? {};
    const text = (value: unknown) => (typeof value === 'string' ? value : '');

    if (type === 'refund.processed' || type === 'refund.failed') {
      const refund = await this.prisma.db.gatewayRefund.findFirst({
        where: { gatewayRefundId: text(entity('refund').id) },
      });
      if (!refund) return false;
      await this.gateway.refundChanged(
        refund.id,
        type === 'refund.processed' ? 'processed' : 'failed',
      );
      return true;
    }

    const gatewayId = {
      'payment.captured': text(entity('payment').order_id),
      'qr_code.credited': text(entity('qr_code').id),
      'payment_link.paid': text(entity('payment_link').id),
    }[type];
    const paid = entity('payment');
    if (!gatewayId || !text(paid.id)) return false;
    // Not ours: a payment made with the café's keys somewhere else
    const intent = await this.prisma.db.paymentIntent.findFirst({ where: { gatewayId } });
    if (!intent) return false;
    await this.record(intent, {
      id: text(paid.id),
      amountPaise: Number(paid.amount),
      currency: text(paid.currency),
      status: 'captured',
    });
    return true;
  }

  private async settle(
    api: PaymentProvider,
    intent: PaymentIntent,
    payment: GatewayPayment,
  ): Promise<void> {
    // Normally captured by itself; an account set to manual capture would lose the money otherwise
    if (payment.status === 'authorized') payment = await reach(api.capture(payment));
    if (payment.status === 'captured') await this.record(intent, payment);
  }

  private async record(intent: PaymentIntent, payment: GatewayPayment): Promise<void> {
    const { tenantId, outletId } = intent;
    const result = await this.inCafe(tenantId, outletId, () =>
      this.orders.recordOnlinePayment(intent, payment),
    );
    if (result === 'MISMATCH' || result === 'UNNEEDED') {
      this.logger.warn({ intent: intent.id, payment: payment.id, result }, 'Payment needs a look');
    }
  }

  // -------------------------------------------------------------------------
  // Catching up (TASKS P5-05)
  // -------------------------------------------------------------------------

  /** Asks the gateway about an order's requests. Throws when it can't be reached. */
  private async reconcile(orderId: string): Promise<void> {
    const intents = await this.prisma.db.paymentIntent.findMany({
      where: { orderId, gatewayPaymentId: null },
    });
    if (!intents.length) return;
    const { api } = await this.gateway.provider({ evenIfOff: true });
    for (const intent of intents) {
      const payments = await reach(api.paymentsOf(intent.kind, intent.gatewayId));
      for (const payment of payments) await this.settle(api, intent, payment);
      await this.prisma.db.paymentIntent.updateMany({
        where: { id: intent.id },
        data: { checkedAt: new Date() },
      });
    }
  }

  /**
   * Every minute: payments whose webhook never came, unpaid orders past their time (cancelled),
   * payments that came too late (refunded), and refunds that didn't go through yet.
   */
  async sweep(now = new Date()): Promise<void> {
    const work = await runAsPlatform(async () => {
      const db = this.prisma.db;
      const [overdue, recent, refunds] = [
        await db.order.findMany({
          where: { status: 'PENDING_PAYMENT', paymentDueAt: { lt: now } },
          select: { id: true, tenantId: true, outletId: true, paymentDueAt: true },
          orderBy: { paymentDueAt: 'asc' },
          take: 200,
        }),
        await db.paymentIntent.findMany({
          where: {
            gatewayPaymentId: null,
            createdAt: { gt: new Date(now.getTime() - LATE_PAYMENT_MS) },
          },
          select: {
            orderId: true,
            tenantId: true,
            outletId: true,
            createdAt: true,
            checkedAt: true,
          },
          orderBy: { checkedAt: 'asc' },
          take: 1000,
        }),
        await db.gatewayRefund.findMany({
          where: { status: 'PENDING', nextAttemptAt: { lte: now } },
          select: { tenantId: true, outletId: true, orderId: true },
          take: 200,
        }),
      ];
      return { overdue, recent, refunds };
    });

    // The older a request, the less often it is asked about: after 2 min, then 1/4 of its age
    const due = work.recent.filter((i) => {
      const age = now.getTime() - i.createdAt.getTime();
      return now.getTime() - i.checkedAt.getTime() > Math.max(2 * 60_000, age / 4);
    });
    const overdueIds = new Set(work.overdue.map((o) => o.id));
    const asked = new Set<string>();
    for (const { orderId, tenantId, outletId } of due.slice(0, 100)) {
      if (overdueIds.has(orderId) || asked.has(orderId)) continue;
      asked.add(orderId);
      await this.quietly(tenantId, outletId, () => this.reconcile(orderId));
    }
    for (const order of work.overdue) {
      await this.quietly(order.tenantId, order.outletId, async () => {
        try {
          await this.reconcile(order.id);
        } catch (error) {
          // Don't cancel while we can't know; after a while a late payment is simply refunded
          if (now.getTime() - order.paymentDueAt!.getTime() < UNREACHABLE_GRACE_MS) throw error;
        }
        const still = await this.prisma.db.order.findFirst({
          where: { id: order.id, status: 'PENDING_PAYMENT', paymentDueAt: { lt: now } },
          select: { id: true },
        });
        if (still) await this.orders.cancel(order.id, UNPAID);
      });
    }
    for (const orderId of new Set(work.refunds.map((r) => r.orderId))) {
      const { tenantId, outletId } = work.refunds.find((r) => r.orderId === orderId)!;
      await this.quietly(tenantId, outletId, () => this.gateway.sendRefunds({ orderId }));
    }
  }

  private async quietly(tenantId: string, outletId: string, fn: () => Promise<void>) {
    try {
      await this.inCafe(tenantId, outletId, fn);
    } catch (error) {
      this.logger.warn({ err: error, tenantId }, 'Payments job: one order failed, trying later');
    }
  }

  private async inCafe<T>(tenantId: string, outletId: string | null, fn: () => Promise<T>) {
    const tenant = await this.prisma.db.tenant.findUnique({
      where: { id: tenantId },
      select: { slug: true },
    });
    if (!tenant) throw new NotFoundException('Unknown café');
    return runAsTenant(tenantId, fn, {
      tenantSlug: tenant.slug,
      outletId: outletId ?? undefined,
    });
  }
}

const UNPAID_SELECT = {
  id: true,
  tenantId: true,
  outletId: true,
  number: true,
  status: true,
  totalPaise: true,
  paidPaise: true,
  paymentDueAt: true,
  customerName: true,
  customerPhone: true,
} satisfies Prisma.OrderSelect;
type UnpaidOrder = Prisma.OrderGetPayload<{ select: typeof UNPAID_SELECT }> & { duePaise: number };

/** Gateway trouble as a clear answer instead of "something went wrong" */
async function reach<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    throw new BadGatewayException(
      error.temporary
        ? 'The payment service isn’t answering. Please try again in a moment.'
        : `The payment service refused this: ${error.message}`,
    );
  }
}

function parseJson(raw: Buffer): WebhookBody {
  try {
    return (JSON.parse(raw.toString('utf8')) ?? {}) as WebhookBody;
  } catch {
    throw new BadRequestException('Not JSON');
  }
}

const PERSONAL = new Set([
  'email',
  'contact',
  'vpa',
  'card',
  'upi',
  'customer',
  'customer_details',
  'bank_account',
  'name',
]);

/** Webhooks carry the payer's phone, email and UPI id; we keep the event without them. */
export function withoutPersonalData(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => (PERSONAL.has(key) ? undefined : v)),
  ) as Prisma.InputJsonValue;
}
