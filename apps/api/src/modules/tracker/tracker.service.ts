import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import {
  ORDER_STATUS_LABELS,
  PICKUP_TTL_MS,
  parsePickupRef,
  type BoardEntryDto,
  type OrderDto,
  type PickupCheckDto,
  type TrackerDto,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { RateLimiterService } from '../../common/security/rate-limiter.service';
import { OrdersService } from '../orders/orders.service';
import { PrismaService } from '../prisma/prisma.service';
import { PickupService } from './pickup.service';

/** Customer tracker, TV board and handover at the counter (TASKS P4-03…P4-05). */
@Injectable()
export class TrackerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pickup: PickupService,
    private readonly orders: OrdersService,
    private readonly limiter: RateLimiterService,
  ) {}

  /** Short codes could be guessed, so lookups by code are limited per address (TC-SEC-04). */
  async track(ref: string): Promise<TrackerDto> {
    const { ip } = requestContext.require();
    await this.limiter.consume(
      parsePickupRef(ref)?.kind === 'token'
        ? { key: `track:token:${ip}`, limit: 300, windowSeconds: 60 }
        : { key: `track:code:${ip}`, limit: 30, windowSeconds: 60 },
    );
    return this.pickup.toTrackerDto(await this.pickup.find(ref));
  }

  /** Codes being prepared or waiting, oldest first. Orders for a table are served, not called. */
  async board(): Promise<BoardEntryDto[]> {
    const orders = await this.prisma.db.order.findMany({
      where: {
        outletId: this.orders.outletId(),
        tableId: null,
        pickupCode: { not: null },
        status: { in: ['PLACED', 'ACCEPTED', 'PREPARING', 'READY'] },
        createdAt: { gt: new Date(Date.now() - PICKUP_TTL_MS) },
      },
      select: { pickupCode: true, status: true, statusChangedAt: true },
      // Newest first, so codes nobody collected can't push new orders off the list
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return orders.reverse().map((o) => ({
      code: o.pickupCode!,
      status: o.status,
      statusChangedAt: o.statusChangedAt.toISOString(),
    }));
  }

  async verify(ref: string): Promise<PickupCheckDto> {
    const found = await this.pickup.find(ref);
    if (found.outletId !== this.orders.outletId()) {
      throw new ConflictException(`This order is for ${found.outlet.name}, not this outlet`);
    }
    return this.check(found.id);
  }

  async handover(orderId: string, override: boolean): Promise<OrderDto> {
    const { ready, canOverride, order } = await this.check(orderId);
    if (!ready && !override) {
      throw new ConflictException(
        `This order isn’t ready yet (${ORDER_STATUS_LABELS[order.status].toLowerCase()})`,
      );
    }
    if (!ready && !canOverride) {
      throw new ForbiddenException('Only a manager can hand over an order that isn’t ready');
    }
    try {
      return await this.orders.handover(orderId);
    } catch (error) {
      // Someone else handed it over a moment ago: say who, instead of "changed meanwhile"
      if (error instanceof ConflictException) await this.check(orderId);
      throw error;
    }
  }

  /** The order for the counter; refuses one that was collected or cancelled (TC-TRK-09). */
  private async check(orderId: string): Promise<PickupCheckDto> {
    const order = await this.orders.get(orderId);
    if (order.status === 'COMPLETED' || order.status === 'REFUNDED') {
      const collected = order.history.findLast((h) => h.to === 'COMPLETED');
      const time = new Date(collected?.at ?? order.statusChangedAt).toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
      });
      throw new ConflictException(
        `Already collected at ${time}${collected?.userName ? ` by ${collected.userName}` : ''}`,
      );
    }
    if (order.status === 'CANCELLED') throw new ConflictException('This order was cancelled');
    if (order.status === 'PENDING_PAYMENT') {
      throw new ConflictException('This order isn’t paid yet');
    }
    return {
      order,
      balancePaise: order.balancePaise,
      ready: order.status === 'READY',
      canOverride: !!requestContext.require().permissions?.has('tracker.override_ready'),
    };
  }
}
