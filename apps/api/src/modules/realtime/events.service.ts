import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../redis/redis.module';

/** Redis channel for a room; the Socket.IO gateway (TASKS P3-05) relays these to browsers. */
export const roomChannel = (room: string) => `rt:${room}`;

export const rooms = {
  /** Admin + kitchen screens: stock and availability (PROJECT_PLAN §3) */
  outletStock: (outletId: string) => `outlet:${outletId}:stock`,
};

export interface RealtimeMessage<T = unknown> {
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
    const message: RealtimeMessage<T> = { event, data, at: new Date().toISOString() };
    try {
      await this.redis.publish(roomChannel(room), JSON.stringify(message));
    } catch (error) {
      this.logger.warn(`Could not publish ${event} to ${room}: ${String(error)}`);
    }
  }
}

@Global()
@Module({ providers: [EventsService], exports: [EventsService] })
export class RealtimeModule {}
