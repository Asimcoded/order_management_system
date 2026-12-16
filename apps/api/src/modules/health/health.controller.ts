import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { Public } from '../rbac/access.decorators';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';

type Check = 'up' | 'down';

async function check(fn: () => Promise<unknown>, timeoutMs = 2000): Promise<Check> {
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return 'up';
  } catch {
    return 'down';
  }
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** Used by uptime monitoring and the deploy smoke test (TC-DEP-01). */
  @Public()
  @Get()
  async health(@Res({ passthrough: true }) res: Response) {
    const [db, redis] = await Promise.all([
      check(() => this.prisma.db.$queryRaw`SELECT 1`),
      check(() => this.redis.ping()),
    ]);
    const ok = db === 'up' && redis === 'up';
    res.status(ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);
    return {
      status: ok ? 'ok' : 'degraded',
      checks: { db, redis },
      time: new Date().toISOString(),
    };
  }
}
