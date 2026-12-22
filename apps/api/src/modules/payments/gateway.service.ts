import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import {
  RAZORPAY_WEBHOOK_EVENTS,
  gatewayModeOf,
  type GatewayConfigDto,
  type GatewayConfigInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { SecretBox } from '../../common/security/secret-box';
import { ENV, type Env } from '../../config/env';
import type { GatewayRefund } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { GatewayError, type GatewayRefundState, type PaymentProvider } from './payment-provider';
import { RazorpayProvider } from './razorpay.provider';

export const NOT_CONNECTED = 'Online payments aren’t set up for this café';
const MAX_REFUND_ATTEMPTS = 12;

/** Our intents and refunds never show which café's money it is beyond ids */
type Tx = TransactionClient | PrismaService['db'];

/** The café's own gateway account (TASKS P5-02) and sending refunds through it (P5-09). */
@Injectable()
export class GatewayService {
  private readonly logger = new Logger('Gateway');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBox,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Settings
  // -------------------------------------------------------------------------

  /** Never includes a secret, only whether one is stored (TC-PAY-10). */
  async settings(): Promise<GatewayConfigDto> {
    const { tenantId } = requestContext.require();
    const [config, tenant] = await Promise.all([
      this.prisma.db.tenantPaymentConfig.findFirst(),
      this.prisma.db.tenant.findUniqueOrThrow({ where: { id: tenantId! }, select: { slug: true } }),
    ]);
    const website = this.env.WEB_URL_TEMPLATE.replace('{sub}', tenant.slug).replace(/\/+$/, '');
    return {
      provider: 'RAZORPAY',
      configured: !!config,
      keyId: config?.keyId ?? null,
      mode: config?.mode ?? null,
      hasKeySecret: !!config,
      hasWebhookSecret: !!config?.webhookSecretEnc,
      isActive: config?.isActive ?? false,
      verifiedAt: config?.verifiedAt?.toISOString() ?? null,
      webhookUrl: `${website}/api/v1/webhooks/razorpay/${tenantId}`,
      webhookEvents: RAZORPAY_WEBHOOK_EVENTS,
    };
  }

  /** Checks the keys with the gateway before storing them, encrypted. */
  async save(input: GatewayConfigInput): Promise<GatewayConfigDto> {
    const tenantId = requestContext.require().tenantId!;
    const existing = await this.prisma.db.tenantPaymentConfig.findFirst();
    if (!input.keySecret && (!existing || existing.keyId !== input.keyId)) {
      throw new BadRequestException('Enter the key secret that belongs to this Key ID');
    }
    const keySecret = input.keySecret ?? this.secrets.open(existing!.keySecretEnc, tenantId);
    await this.checkKeys(input.keyId, keySecret);
    const data = {
      mode: gatewayModeOf(input.keyId),
      keyId: input.keyId,
      keySecretEnc: this.secrets.seal(keySecret, tenantId),
      ...(input.webhookSecret
        ? { webhookSecretEnc: this.secrets.seal(input.webhookSecret, tenantId) }
        : {}),
      isActive: input.isActive,
      verifiedAt: new Date(),
    };
    await this.prisma.db.tenantPaymentConfig.upsert({
      where: { tenantId },
      create: { tenantId, ...data },
      update: data,
    });
    await this.audit.record({
      action: 'payment_gateway.update',
      entity: 'payment_gateway',
      before: existing && { keyId: existing.keyId, isActive: existing.isActive },
      after: {
        keyId: input.keyId,
        isActive: input.isActive,
        keySecretChanged: !!input.keySecret,
        webhookSecretChanged: !!input.webhookSecret,
      },
    });
    return this.settings();
  }

  /** "Test connection" */
  async test(): Promise<GatewayConfigDto> {
    const tenantId = requestContext.require().tenantId!;
    const config = await this.prisma.db.tenantPaymentConfig.findFirst();
    if (!config) throw new ConflictException(NOT_CONNECTED);
    await this.checkKeys(config.keyId, this.secrets.open(config.keySecretEnc, tenantId));
    await this.prisma.db.tenantPaymentConfig.update({
      where: { id: config.id },
      data: { verifiedAt: new Date() },
    });
    return this.settings();
  }

  private async checkKeys(keyId: string, keySecret: string): Promise<void> {
    try {
      await new RazorpayProvider(this.env.RAZORPAY_API_URL, keyId, keySecret).verifyKeys();
    } catch (error) {
      if (error instanceof GatewayError && !error.temporary) {
        throw new BadRequestException('Razorpay didn’t accept this Key ID and secret');
      }
      throw new BadGatewayException('Razorpay didn’t answer. Try again in a minute.');
    }
  }

  // -------------------------------------------------------------------------
  // Access for the current café
  // -------------------------------------------------------------------------

  /** Whether customers can pay online now */
  async isActive(): Promise<boolean> {
    return !!(await this.prisma.db.tenantPaymentConfig.findFirst({
      where: { isActive: true },
      select: { id: true },
    }));
  }

  /** `evenIfOff`: refunds and checks still work after the café switched online payments off. */
  async provider(options: { evenIfOff?: boolean } = {}): Promise<{
    api: PaymentProvider;
    keyId: string;
  }> {
    const tenantId = requestContext.require().tenantId!;
    const config = await this.prisma.db.tenantPaymentConfig.findFirst();
    if (!config || (!config.isActive && !options.evenIfOff)) {
      throw new ConflictException(NOT_CONNECTED);
    }
    return {
      keyId: config.keyId,
      api: new RazorpayProvider(
        this.env.RAZORPAY_API_URL,
        config.keyId,
        this.secrets.open(config.keySecretEnc, tenantId),
      ),
    };
  }

  async webhookSecret(): Promise<string | null> {
    const tenantId = requestContext.require().tenantId!;
    const config = await this.prisma.db.tenantPaymentConfig.findFirst();
    return config?.webhookSecretEnc ? this.secrets.open(config.webhookSecretEnc, tenantId) : null;
  }

  // -------------------------------------------------------------------------
  // Closing requests
  // -------------------------------------------------------------------------

  /** Stops open requests of an order (it was cancelled or paid). A payment that still slips in is refunded. */
  async closeIntents(orderId: string): Promise<void> {
    const open = await this.prisma.db.paymentIntent.findMany({
      where: { orderId, status: 'CREATED' },
    });
    if (!open.length) return;
    await this.prisma.db.paymentIntent.updateMany({
      where: { id: { in: open.map((i) => i.id) }, status: 'CREATED' },
      data: { status: 'CLOSED' },
    });
    for (const intent of open) {
      if (intent.kind === 'CHECKOUT') continue; // Razorpay orders can't be closed
      try {
        const { api } = await this.provider({ evenIfOff: true });
        await api.close(intent.kind, intent.gatewayId);
      } catch (error) {
        this.logger.warn(`Could not close ${intent.gatewayId}: ${String(error)}`);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Refunds
  // -------------------------------------------------------------------------

  /**
   * Splits a refund over the order's online payments and writes it down, inside the caller's
   * transaction. Send it with sendRefunds() after the commit.
   */
  async queueRefund(
    tx: TransactionClient,
    order: { id: string; tenantId: string; outletId: string },
    amountPaise: number,
    reason: string,
  ): Promise<void> {
    let left = amountPaise;
    for (const { reference, remainingPaise } of await this.refundable(tx, order.id)) {
      const part = Math.min(left, remainingPaise);
      if (part <= 0) continue;
      await tx.gatewayRefund.create({
        data: {
          tenantId: order.tenantId,
          outletId: order.outletId,
          orderId: order.id,
          gatewayPaymentId: reference,
          amountPaise: part,
          reason,
        },
      });
      left -= part;
    }
    if (left > 0) throw new BadRequestException('That is more than was paid online');
  }

  /** What is left to refund on each gateway payment of an order */
  async refundable(
    db: Tx,
    orderId: string,
  ): Promise<{ reference: string; remainingPaise: number }[]> {
    const [payments, refunds] = await Promise.all([
      db.payment.findMany({
        where: { orderId, kind: 'PAYMENT', method: 'ONLINE' },
        orderBy: { createdAt: 'asc' },
      }),
      db.gatewayRefund.findMany({ where: { orderId, unneeded: false } }),
    ]);
    return payments
      .filter((p) => p.reference)
      .map((p) => ({
        reference: p.reference!,
        remainingPaise:
          p.amountPaise -
          refunds
            .filter((r) => r.gatewayPaymentId === p.reference)
            .reduce((sum, r) => sum + r.amountPaise, 0),
      }));
  }

  /** Sends refunds that are due. Never throws; what fails is tried again by the payments job. */
  async sendRefunds(where: { orderId?: string } = {}): Promise<void> {
    const due = await this.prisma.db.gatewayRefund.findMany({
      where: { ...where, status: 'PENDING', nextAttemptAt: { lte: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });
    for (const refund of due) {
      try {
        await this.sendRefund(refund);
      } catch (error) {
        this.logger.error({ err: error, refund: refund.id }, 'Refund failed');
      }
    }
  }

  private async sendRefund(refund: GatewayRefund): Promise<void> {
    const db = this.prisma.db;
    const attempts = refund.attempts + 1;
    // 1, 2, 4 … minutes, at most 6 hours. Also claims it, so two workers don't send it together.
    const wait = Math.min(2 ** refund.attempts, 360) * 60_000;
    const claimed = await db.gatewayRefund.updateMany({
      where: { id: refund.id, status: 'PENDING', attempts: refund.attempts },
      data: { attempts, nextAttemptAt: new Date(Date.now() + wait) },
    });
    if (!claimed.count) return;
    try {
      const { api } = await this.provider({ evenIfOff: true });
      if (refund.gatewayRefundId) {
        await this.refundChanged(refund.id, await api.refundStatus(refund.gatewayRefundId));
        return;
      }
      const sent = await api.refund({
        paymentId: refund.gatewayPaymentId,
        amountPaise: refund.amountPaise,
        idempotencyKey: refund.id,
      });
      await db.gatewayRefund.update({
        where: { id: refund.id },
        data: { gatewayRefundId: sent.id, lastError: null },
      });
      await this.refundChanged(refund.id, sent.status);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      await db.gatewayRefund.update({
        where: { id: refund.id },
        data: { lastError: message.slice(0, 300) },
      });
      // Already accepted refunds only wait for the bank: keep asking
      if (!refund.gatewayRefundId && attempts >= MAX_REFUND_ATTEMPTS) {
        await this.refundChanged(refund.id, 'failed');
      }
      this.logger.warn(`Refund ${refund.id} (try ${attempts}): ${message}`);
    }
  }

  /** From the gateway's answer or webhook. A failed refund needs a person: the order is flagged. */
  async refundChanged(id: string, state: GatewayRefundState): Promise<void> {
    if (state === 'pending') return;
    const db = this.prisma.db;
    const changed = await db.gatewayRefund.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: state === 'processed' ? 'PROCESSED' : 'FAILED' },
    });
    if (!changed.count || state === 'processed') return;
    const refund = await db.gatewayRefund.findFirstOrThrow({ where: { id } });
    await this.flag(
      db,
      refund.orderId,
      `The online refund of ₹${(refund.amountPaise / 100).toFixed(2)} for ${refund.gatewayPaymentId} failed; refund the customer another way`,
    );
  }

  /** Marks an order for a manager to look at; it shows as "Check" on the orders board. */
  async flag(db: Tx, orderId: string, message: string): Promise<boolean> {
    const order = await db.order.findFirstOrThrow({
      where: { id: orderId },
      select: { syncConflict: true },
    });
    if (order.syncConflict?.includes(message)) return false;
    await db.order.update({
      where: { id: orderId },
      data: { syncConflict: [order.syncConflict, message].filter(Boolean).join('. ') },
    });
    await this.audit.record(
      {
        action: 'payment.alert',
        entity: 'order',
        entityId: orderId,
        after: { message },
      },
      db as TransactionClient,
    );
    return true;
  }
}
