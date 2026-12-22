import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../redis/redis.module';

/** Redis pub/sub channel for a room; every API instance relays it to its own sockets. */
export const roomChannel = (room: string) => `rt:${room}`;
/** Recent events of a room, so a screen that reconnects can catch up (TASKS P3-05). */
export const roomStream = (room: string) => `rts:${room}`;
const STREAM_MAX_LENGTH = 1000;
const STREAM_TTL_SECONDS = 24 * 60 * 60;

export const rooms = {
  /** POS, kitchen, live board: order.created / status_changed / paid (PROJECT_PLAN §3) */
  outletOrders: (outletId: string) => `outlet:${outletId}:orders`,
  /** Pickup TV board: codes only */
  outletBoard: (outletId: string) => `outlet:${outletId}:board`,
  /** The customer's tracker page */
  order: (orderId: string) => `order:${orderId}`,
  /** Admin + kitchen screens: stock and availability */
  outletStock: (outletId: string) => `outlet:${outletId}:stock`,
};

export interface RealtimeMessage<T = unknown> {
  /** Stream id: pass it back as `since` after a reconnect */
  id: string;
  event: string;
  data: T;
  at: string;
}

/** Publishes live events. Failures are logged, never thrown: the change itself already happened. */
@Injectable()
export class EventsService {
  private readonly logger = new Logger(EventsService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async publish<T>(room: string, event: string, data: T): Promise<void> {
    const at = new Date().toISOString();
    try {
      const body = JSON.stringify({ event, data, at });
      const stream = roomStream(room);
      const id = await this.redis.xadd(stream, 'MAXLEN', '~', STREAM_MAX_LENGTH, '*', 'm', body);
      await this.redis.expire(stream, STREAM_TTL_SECONDS);
      const message: RealtimeMessage<T> = { id: id!, event, data, at };
      await this.redis.publish(roomChannel(room), JSON.stringify(message));
    } catch (error) {
      this.logger.warn(`Could not publish ${event} to ${room}: ${String(error)}`);
    }
  }

  /**
   * Events after `lastId`, oldest first. Null when `lastId` is older than what is kept:
   * the screen must then reload instead of replaying.
   */
  async since(room: string, lastId: string): Promise<RealtimeMessage[] | null> {
    if (!/^\d+-\d+$/.test(lastId)) return null;
    const stream = roomStream(room);
    const [first] = await this.redis.xrange(stream, '-', '+', 'COUNT', 1);
    if (first && compareIds(first[0], lastId) > 0) return null;
    const entries = await this.redis.xrange(stream, `(${lastId}`, '+', 'COUNT', 500);
    return entries.map(([id, fields]) => {
      const parsed = JSON.parse(fields[1] ?? '{}') as Omit<RealtimeMessage, 'id'>;
      return { id, ...parsed };
    });
  }

  /** The newest event id of a room (a screen starts listening from here). */
  async latestId(room: string): Promise<string | null> {
    const [last] = await this.redis.xrevrange(roomStream(room), '+', '-', 'COUNT', 1);
    return last?.[0] ?? null;
  }
}

function compareIds(a: string, b: string): number {
  const [am, as] = a.split('-').map(BigInt) as [bigint, bigint];
  const [bm, bs] = b.split('-').map(BigInt) as [bigint, bigint];
  return am === bm ? Number(as - bs) : am > bm ? 1 : -1;
}
