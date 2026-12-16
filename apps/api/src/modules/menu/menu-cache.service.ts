import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../redis/redis.module';

const CACHE_TTL_SECONDS = 600;
const versionKey = (tenantId: string) => `menuver:${tenantId}`;

/**
 * Cached menu reads (TASKS P2-05). Every change bumps the café's menu version, which is part of
 * the cache key, so the very next read on any API instance rebuilds from the database.
 */
@Injectable()
export class MenuCacheService {
  private readonly logger = new Logger(MenuCacheService.name);

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async invalidate(tenantId: string): Promise<void> {
    try {
      await this.redis.incr(versionKey(tenantId));
    } catch (error) {
      this.logger.warn(`Could not invalidate the menu cache: ${String(error)}`);
    }
  }

  /** Cached JSON value; falls back to `load` (uncached) if Redis is unavailable. */
  async getOrLoad<T>(tenantId: string, name: string, load: () => Promise<T>): Promise<T> {
    let key: string;
    try {
      const version = (await this.redis.get(versionKey(tenantId))) ?? '0';
      key = `menu:${tenantId}:${version}:${name}`;
      const hit = await this.redis.get(key);
      if (hit) return JSON.parse(hit) as T;
    } catch {
      return load();
    }
    const value = await load();
    await this.redis
      .set(key, JSON.stringify(value), 'EX', CACHE_TTL_SECONDS)
      .catch(() => undefined);
    return value;
  }
}
