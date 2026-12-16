import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS } from '../../modules/redis/redis.module';

export interface RateLimit {
  /** Key name, e.g. `login:ip:1.2.3.4` */
  key: string;
  limit: number;
  windowSeconds: number;
}

/**
 * Fixed-window counters in Redis, shared by every API instance (TASKS P1-05).
 * Used on login, PIN, password reset and (Phase 5) OTP.
 */
@Injectable()
export class RateLimiterService {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Counts one attempt; throws 429 with Retry-After once a limit is exceeded. */
  async consume(...limits: RateLimit[]): Promise<void> {
    for (const limit of limits) {
      const key = `rl:${limit.key}`;
      const [[, count], [, ttl]] = (await this.redis.multi().incr(key).ttl(key).exec()) as [
        [null, number],
        [null, number],
      ];
      if (ttl < 0) await this.redis.expire(key, limit.windowSeconds);
      if (count > limit.limit) {
        const retryAfter = ttl > 0 ? ttl : limit.windowSeconds;
        throw new HttpException(
          {
            error: 'Too Many Requests',
            message: 'Too many attempts. Please wait a moment and try again.',
            details: { retryAfter },
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  /** Whether a limit is already used up, without counting (e.g. to skip sending an email). */
  async isExhausted(limit: RateLimit): Promise<boolean> {
    const count = Number((await this.redis.get(`rl:${limit.key}`)) ?? 0);
    return count >= limit.limit;
  }
}
