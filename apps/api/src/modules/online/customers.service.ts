import {
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  OTP_LENGTH,
  OTP_MAX_WRONG,
  OTP_TTL_SECONDS,
  type CustomerDto,
  type CustomerOrderDto,
  type CustomerUpdateInput,
  type OtpVerifyInput,
} from '@brewops/shared';
import type Redis from 'ioredis';
import { createHmac, randomInt } from 'node:crypto';
import { requestContext } from '../../common/context/request-context';
import { randomToken, safeEqual, sha256 } from '../../common/security/crypto';
import { RateLimiterService } from '../../common/security/rate-limiter.service';
import { ENV, type Env } from '../../config/env';
import type { Customer } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { SmsService } from '../notifications/sms.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';
import { PickupService } from '../tracker/pickup.service';

const SESSION_MS = 60 * 24 * 60 * 60 * 1000;
const QUARTER_HOUR = 15 * 60;
const WRONG_CODE = 'That code is wrong or has expired. Ask for a new one.';
/** Signed trackers work this long */
const DAY_MS = 24 * 60 * 60 * 1000;

/** Customers of a café: phone sign-in by SMS code, their orders and their data (TASKS P5-01, P5-12). */
@Injectable()
export class CustomersService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    private readonly sms: SmsService,
    private readonly audit: AuditService,
    private readonly pickup: PickupService,
  ) {}

  // -------------------------------------------------------------------------
  // Sign-in
  // -------------------------------------------------------------------------

  /** Same answer whether or not the number has been here before (TC-SEC-03). */
  async sendOtp(phone: string): Promise<void> {
    const { tenantId, ip } = requestContext.require();
    await this.limiter.consume(
      { key: `otp:ip:${ip}`, limit: 20, windowSeconds: QUARTER_HOUR },
      // TC-AUTH-13
      { key: `otp:phone:${tenantId}:${phone}`, limit: 3, windowSeconds: QUARTER_HOUR },
      // A bot with many addresses and numbers can't run up the SMS bill
      { key: `otp:cafe:${tenantId}`, limit: 300, windowSeconds: 60 * 60 },
    );
    const code = String(randomInt(10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
    const key = this.otpKey(phone);
    await this.redis
      .multi()
      .del(key)
      .hset(key, { hash: this.otpHash(phone, code), tries: 0 })
      .expire(key, OTP_TTL_SECONDS)
      .exec();
    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: tenantId! },
      select: { name: true },
    });
    try {
      await this.sms.send(phone, 'OTP', [code, tenant.name]);
    } catch {
      await this.redis.del(key);
      throw new ServiceUnavailableException(
        'We couldn’t send the code. Please try again, or continue without signing in.',
      );
    }
  }

  /** The right code works once; the third wrong one ends it (TC-AUTH-12). Returns the cookie token. */
  async verifyOtp(
    input: OtpVerifyInput,
  ): Promise<{ customer: CustomerDto; token: string; expiresAt: Date }> {
    const { tenantId, ip } = requestContext.require();
    await this.limiter.consume({
      key: `otp:verify:${ip}`,
      limit: 30,
      windowSeconds: QUARTER_HOUR,
    });
    const key = this.otpKey(input.phone);
    const hash = await this.redis.hget(key, 'hash');
    if (!hash) throw new UnauthorizedException(WRONG_CODE);
    // Counted before comparing, so parallel guesses don't get extra tries
    const tries = await this.redis.hincrby(key, 'tries', 1);
    const right = tries <= OTP_MAX_WRONG && safeEqual(hash, this.otpHash(input.phone, input.code));
    if (!right) {
      if (tries >= OTP_MAX_WRONG) await this.redis.del(key);
      throw new UnauthorizedException(WRONG_CODE);
    }
    if (!(await this.redis.del(key))) throw new UnauthorizedException(WRONG_CODE);

    const now = new Date();
    const customer = await this.prisma.db.customer.upsert({
      where: { tenantId_phone: { tenantId: tenantId!, phone: input.phone } },
      create: {
        tenantId: tenantId!,
        phone: input.phone,
        consentAt: now,
        marketingConsentAt: input.marketing ? now : null,
      },
      // Not ticking the box again doesn't withdraw an earlier yes; the account page does
      update: input.marketing ? { marketingConsentAt: now } : {},
    });
    const token = randomToken();
    const expiresAt = new Date(now.getTime() + SESSION_MS);
    await this.prisma.db.customerSession.create({
      data: { tenantId: tenantId!, customerId: customer.id, tokenHash: sha256(token), expiresAt },
    });
    return { customer: toDto(customer), token, expiresAt };
  }

  /** The signed-in customer of this café, if any */
  async bySession(token: string | undefined): Promise<Customer | null> {
    if (!token) return null;
    const session = await this.prisma.db.customerSession.findFirst({
      where: { tokenHash: sha256(token), expiresAt: { gt: new Date() } },
      include: { customer: true },
    });
    return session?.customer ?? null;
  }

  async signOut(token: string | undefined): Promise<void> {
    if (token) {
      await this.prisma.db.customerSession.deleteMany({ where: { tokenHash: sha256(token) } });
    }
  }

  // -------------------------------------------------------------------------
  // Account
  // -------------------------------------------------------------------------

  toDto(customer: Customer): CustomerDto {
    return toDto(customer);
  }

  async update(customer: Customer, input: CustomerUpdateInput): Promise<CustomerDto> {
    const { marketing, ...fields } = input;
    return toDto(
      await this.prisma.db.customer.update({
        where: { id: customer.id },
        data: {
          ...fields,
          ...(marketing === undefined
            ? {}
            : {
                marketingConsentAt: marketing ? (customer.marketingConsentAt ?? new Date()) : null,
              }),
        },
      }),
    );
  }

  async orders(customer: Customer, take = 50): Promise<CustomerOrderDto[]> {
    const orders = await this.prisma.db.order.findMany({
      where: { customerId: customer.id },
      orderBy: { createdAt: 'desc' },
      take,
      include: ORDER_INCLUDE,
    });
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      outletName: o.outlet.name,
      outletSlug: o.outlet.slug,
      status: o.status,
      type: o.type,
      createdAt: o.createdAt.toISOString(),
      totalPaise: o.totalPaise,
      refundedPaise: o.refundedPaise,
      invoiceNumber: o.invoice?.number ?? null,
      token:
        o.pickupCode && Date.now() - o.createdAt.getTime() < DAY_MS ? this.pickup.token(o) : null,
      lines: o.items.map((i) => ({
        menuItemId: i.menuItemId,
        variantId: i.variantId,
        modifierIds: i.modifiers.flatMap((m) => (m.modifierId ? [m.modifierId] : [])),
        name: i.name,
        modifiers: i.modifiers.map((m) => m.name),
        quantity: i.quantity,
        unitPricePaise: i.unitPricePaise,
      })),
    }));
  }

  /** Everything stored about the customer, for the DPDP Act's right of access (TC-SEC-10). */
  async export(customer: Customer): Promise<object> {
    const [orders, messages] = await Promise.all([
      this.prisma.db.order.findMany({
        where: this.theirOrders(customer),
        orderBy: { createdAt: 'desc' },
        include: { ...ORDER_INCLUDE, payments: true },
      }),
      this.prisma.db.notification.findMany({
        where: { recipient: customer.phone! },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    await this.audit.record({
      action: 'customer.export',
      entity: 'customer',
      entityId: customer.id,
    });
    return {
      exportedAt: new Date().toISOString(),
      customer: {
        phone: customer.phone,
        name: customer.name,
        email: customer.email,
        agreedToOrderMessagesAt: customer.consentAt,
        agreedToOffersAt: customer.marketingConsentAt,
        createdAt: customer.createdAt,
      },
      orders: orders.map((o) => ({
        number: o.number,
        outlet: o.outlet.name,
        createdAt: o.createdAt,
        status: o.status,
        name: o.customerName,
        phone: o.customerPhone,
        notes: o.notes,
        table: o.tableName,
        invoice: o.invoice?.number ?? null,
        total: o.totalPaise / 100,
        items: o.items.map((i) => ({
          name: i.name,
          addOns: i.modifiers.map((m) => m.name),
          notes: i.notes,
          quantity: i.quantity,
          amount: i.grossPaise / 100,
        })),
        payments: o.payments.map((p) => ({
          kind: p.kind,
          method: p.method,
          amount: p.amountPaise / 100,
          at: p.createdAt,
        })),
      })),
      messages: messages.map((m) => ({ about: m.template, status: m.status, at: m.createdAt })),
    };
  }

  /**
   * Deletes the account: name, phone, email and notes are cleared everywhere. Orders and invoices
   * stay without them, because tax law asks cafés to keep bills (TC-SEC-10).
   */
  async remove(customer: Customer): Promise<void> {
    await this.prisma.transaction(async (tx) => {
      const orders = await tx.order.findMany({
        where: this.theirOrders(customer),
        select: { id: true },
      });
      const ids = orders.map((o) => o.id);
      await tx.orderItem.updateMany({ where: { orderId: { in: ids } }, data: { notes: null } });
      await tx.order.updateMany({
        where: { id: { in: ids } },
        data: { customerName: null, customerPhone: null, customerConsentAt: null, notes: null },
      });
      await tx.notification.updateMany({
        where: { recipient: customer.phone! },
        data: { recipient: '', variables: [] },
      });
      await tx.customerSession.deleteMany({ where: { customerId: customer.id } });
      await tx.customer.update({
        where: { id: customer.id },
        data: {
          phone: null,
          name: null,
          email: null,
          marketingConsentAt: null,
          deletedAt: new Date(),
        },
      });
      await this.audit.record(
        { action: 'customer.delete', entity: 'customer', entityId: customer.id },
        tx,
      );
    });
  }

  /** Signed in or as a guest with the same (now verified) number */
  private theirOrders(customer: Customer) {
    return { OR: [{ customerId: customer.id }, { customerPhone: customer.phone! }] };
  }

  private otpKey(phone: string): string {
    return `otp:${requestContext.require().tenantId}:${phone}`;
  }

  /** Six digits are quickly guessed from a plain hash, so it is keyed */
  private otpHash(phone: string, code: string): string {
    return createHmac('sha256', this.env.JWT_ACCESS_SECRET)
      .update(`otp:${this.otpKey(phone)}:${code}`)
      .digest('hex');
  }
}

const ORDER_INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' as const }, include: { modifiers: true } },
  outlet: { select: { name: true, slug: true } },
  invoice: { select: { number: true } },
};

const toDto = (c: Customer): CustomerDto => ({
  id: c.id,
  name: c.name,
  phone: c.phone!,
  email: c.email,
  marketing: !!c.marketingConsentAt,
});
