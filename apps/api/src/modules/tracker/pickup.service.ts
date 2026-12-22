import { GoneException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  PICKUP_TTL_MS,
  generatePickupCode,
  parsePickupRef,
  type TrackerDto,
} from '@brewops/shared';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { requestContext } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const PICKUP_SELECT = {
  id: true,
  outletId: true,
  pickupCode: true,
  type: true,
  status: true,
  createdAt: true,
  statusChangedAt: true,
  totalPaise: true,
  paidPaise: true,
  items: { select: { quantity: true } },
  outlet: { select: { name: true } },
  tenant: { select: { name: true, paymentConfig: { select: { isActive: true } } } },
} satisfies Prisma.OrderSelect;
export type PickupOrder = Prisma.OrderGetPayload<{ select: typeof PICKUP_SELECT }>;

type Signable = { id: string; outletId: string; pickupCode: string | null; createdAt: Date };

const ID_BYTES = 16;
const EXPIRY_BYTES = 4;
const SIGNED_BYTES = ID_BYTES + EXPIRY_BYTES;
const MAC_BYTES = 16;

/** Pickup codes and the signed tokens in pickup QR codes (TASKS P4-01, P4-02). */
@Injectable()
export class PickupService {
  private readonly keys: (string | Buffer)[];

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
  ) {
    this.keys = env.TRACKER_SIGNING_KEYS.length
      ? env.TRACKER_SIGNING_KEYS
      : [createHmac('sha256', env.JWT_ACCESS_SECRET).update('pickup-qr').digest()];
  }

  newCode(): string {
    return generatePickupCode((max) => randomInt(max));
  }

  /**
   * A code no other order of the café has that day. Unique per café (not only per outlet), so a
   * code alone finds the order on the tracker page and a wrong outlet can be named at the counter.
   */
  async freeCode(businessDate: Date): Promise<string> {
    for (let attempt = 0; attempt < 20; attempt++) {
      const code = this.newCode();
      if (!(await this.isTaken(businessDate, code))) return code;
    }
    throw new Error('No free pickup code found');
  }

  async isTaken(businessDate: Date, pickupCode: string): Promise<boolean> {
    return !!(await this.prisma.db.order.findFirst({
      where: { businessDate, pickupCode },
      select: { id: true },
    }));
  }

  /** order id + expiry + HMAC(order id, expiry, outlet, code) */
  token(order: Signable): string {
    const signed = Buffer.alloc(SIGNED_BYTES);
    signed.write(order.id.replace(/-/g, ''), 'hex');
    signed.writeUInt32BE(Math.floor((order.createdAt.getTime() + PICKUP_TTL_MS) / 1000), ID_BYTES);
    return Buffer.concat([signed, this.mac(this.keys[0]!, signed, order)]).toString('base64url');
  }

  /** The tracker page on the café's website; this is what the QR contains. */
  trackUrl(order: Signable): string | null {
    const slug = requestContext.require().tenantSlug;
    if (!order.pickupCode || !slug) return null;
    const website = this.env.WEB_URL_TEMPLATE.replace('{sub}', slug).replace(/\/+$/, '');
    return `${website}/track/${this.token(order)}`;
  }

  /** Finds an order by typed code, token or scanned link. */
  async find(input: string): Promise<PickupOrder> {
    const ref = parsePickupRef(input);
    if (!ref) throw new NotFoundException('Invalid code');
    if (ref.kind === 'token') return this.byToken(ref.value);
    const order = await this.prisma.db.order.findFirst({
      where: {
        pickupCode: ref.value,
        createdAt: { gt: new Date(Date.now() - PICKUP_TTL_MS) },
      },
      orderBy: { createdAt: 'desc' },
      select: PICKUP_SELECT,
    });
    if (!order) throw new NotFoundException('No recent order has this code');
    return order;
  }

  async byToken(token: string): Promise<PickupOrder> {
    const invalid = () => new NotFoundException('Invalid code');
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.length !== SIGNED_BYTES + MAC_BYTES) throw invalid();
    const signed = bytes.subarray(0, SIGNED_BYTES);
    const id = signed
      .toString('hex', 0, ID_BYTES)
      .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    const order = await this.prisma.db.order.findFirst({ where: { id }, select: PICKUP_SELECT });
    if (!order) throw invalid();
    const mac = bytes.subarray(SIGNED_BYTES);
    if (!this.keys.some((key) => timingSafeEqual(mac, this.mac(key, signed, order)))) {
      throw invalid();
    }
    if (signed.readUInt32BE(ID_BYTES) * 1000 < Date.now()) {
      throw new GoneException('This code has expired');
    }
    return order;
  }

  /** No customer name, phone, items or prices: anyone holding the code can see this. */
  toTrackerDto(order: PickupOrder): TrackerDto {
    return {
      code: order.pickupCode!,
      token: this.token(order),
      cafeName: order.tenant.name,
      outletName: order.outlet.name,
      status: order.status,
      type: order.type,
      itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
      canPay:
        order.totalPaise > order.paidPaise &&
        !['CANCELLED', 'REFUNDED'].includes(order.status) &&
        !!order.tenant.paymentConfig?.isActive,
      createdAt: order.createdAt.toISOString(),
      statusChangedAt: order.statusChangedAt.toISOString(),
    };
  }

  private mac(key: string | Buffer, signed: Buffer, order: Signable): Buffer {
    return createHmac('sha256', key)
      .update(signed)
      .update(`${order.outletId}:${order.pickupCode}`)
      .digest()
      .subarray(0, MAC_BYTES);
  }
}
