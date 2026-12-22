import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import type { OrderDto } from '@brewops/shared';
import { requestContext, runAsPlatform, runAsTenant } from '../../common/context/request-context';
import { isUniqueViolation } from '../../common/prisma-errors';
import { ENV, type Env } from '../../config/env';
import { JobsService } from '../jobs/jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { SmsService, type SmsTemplate } from './sms.service';

const JOB = 'notify';
/** A message nobody managed to send within this time is no longer useful */
const STALE_MS = 60 * 60 * 1000;

/**
 * Messages to customers (TASKS P5-10). A message is a row first, then a background job with
 * retries, so a slow or broken SMS provider never holds up an order (TC-NOT-01).
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly jobs: JobsService,
    private readonly sms: SmsService,
  ) {
    jobs.handle<{ tenantId: string; id: string }>(JOB, (data, attempt) =>
      runAsTenant(data.tenantId, () => this.deliver(data.id, attempt.last)),
    );
    jobs.every('notify.sweep', 2 * 60_000, () => this.requeue());
  }

  /** Tells the customer what matters about their order, once per kind. Never throws. */
  async orderChanged(order: OrderDto): Promise<void> {
    if (!order.customerPhone) return;
    try {
      const { tenantId, tenantSlug } = requestContext.require();
      const online = order.channel !== 'POS';
      const wasPlaced = order.history.some((h) => h.to === 'PLACED');
      let template: SmsTemplate;
      if (online && ['PLACED', 'ACCEPTED'].includes(order.status)) template = 'ORDER_CONFIRMED';
      else if (order.status === 'READY' && !order.tableName) template = 'ORDER_READY';
      else if (online && order.status === 'CANCELLED' && wasPlaced) template = 'ORDER_CANCELLED';
      else return;

      const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
        where: { id: tenantId! },
        select: { name: true, slug: true },
      });
      const website = this.env.WEB_URL_TEMPLATE.replace('{sub}', tenantSlug ?? tenant.slug);
      const last = {
        OTP: '',
        ORDER_CONFIRMED: `${website.replace(/\/+$/, '')}/track/${order.pickupCode}`,
        ORDER_READY: order.pickupCode ?? '',
        ORDER_CANCELLED:
          order.refundedPaise > 0 ? 'Your refund is on its way.' : 'You were not charged.',
      }[template];
      await this.queue({
        template,
        recipient: order.customerPhone,
        variables: [tenant.name, `#${order.number}`, last],
        orderId: order.id,
      });
    } catch (error) {
      this.logger.error({ err: error }, 'Could not queue a message');
    }
  }

  /**
   * `marketing`: offers are only sent to customers who agreed to them (TC-NOT-02); messages about
   * their own order always are.
   */
  async queue(message: {
    template: SmsTemplate;
    recipient: string;
    variables: string[];
    orderId?: string;
    marketing?: boolean;
  }): Promise<string | null> {
    const tenantId = requestContext.require().tenantId!;
    if (message.marketing) {
      const agreed = await this.prisma.db.customer.findFirst({
        where: { phone: message.recipient, marketingConsentAt: { not: null }, deletedAt: null },
        select: { id: true },
      });
      if (!agreed) return null;
    }
    try {
      const { id } = await this.prisma.db.notification.create({ data: { tenantId, ...message } });
      await this.jobs.add(JOB, id, { tenantId, id });
      return id;
    } catch (error) {
      if (isUniqueViolation(error)) return null; // already told
      throw error;
    }
  }

  private async deliver(id: string, last: boolean): Promise<void> {
    const db = this.prisma.db;
    const message = await db.notification.findFirst({ where: { id, status: 'QUEUED' } });
    if (!message?.recipient) return;
    try {
      await this.sms.send(message.recipient, message.template as SmsTemplate, message.variables);
    } catch (error) {
      await db.notification.updateMany({
        where: { id },
        data: {
          attempts: { increment: 1 },
          lastError: error instanceof Error ? error.message.slice(0, 300) : 'Unknown error',
          ...(last ? { status: 'FAILED' as const } : {}),
        },
      });
      throw error;
    }
    await db.notification.updateMany({
      where: { id },
      data: { status: 'SENT', sentAt: new Date(), attempts: { increment: 1 }, lastError: null },
    });
  }

  /** Messages whose job got lost (Redis restarted) are queued again; hours-old ones are dropped. */
  private async requeue(): Promise<void> {
    await runAsPlatform(async () => {
      const db = this.prisma.db;
      const now = Date.now();
      await db.notification.updateMany({
        where: { status: 'QUEUED', createdAt: { lt: new Date(now - STALE_MS) } },
        data: { status: 'FAILED', lastError: 'Not sent in time' },
      });
      const waiting = await db.notification.findMany({
        where: { status: 'QUEUED', createdAt: { lt: new Date(now - 2 * 60_000) } },
        select: { id: true, tenantId: true },
        take: 500,
      });
      for (const { id, tenantId } of waiting) await this.jobs.add(JOB, id, { tenantId, id });
    });
  }
}

@Global()
@Module({
  providers: [SmsService, NotificationsService],
  exports: [SmsService, NotificationsService],
})
export class NotificationsModule {}
