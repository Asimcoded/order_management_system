import {
  ForbiddenException,
  Inject,
  Injectable,
  NestMiddleware,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { requestContext, type RequestContext } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { resolveHost } from './tenant-host';

/** Development/test only: lets curl, Swagger and tests pick a café without DNS. */
export const DEV_TENANT_HEADER = 'x-tenant';

@Injectable()
export class TenantContextMiddleware implements NestMiddleware {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
  ) {}

  async use(req: Request, _res: Response, next: NextFunction): Promise<void> {
    const requestId = String((req as Request & { id?: unknown }).id ?? randomUUID());
    // req.hostname honours X-Forwarded-Host only from proxies allowed by TRUST_PROXY.
    let resolution = resolveHost(req.hostname ?? '', this.env.BASE_DOMAIN);

    const devTenant = req.header(DEV_TENANT_HEADER);
    if (devTenant && this.env.NODE_ENV !== 'production' && resolution.kind === 'root') {
      resolution = { kind: 'tenant', slug: devTenant.toLowerCase() };
    }

    const ctx: RequestContext = {
      requestId,
      hostKind: 'root',
      isPlatform: false,
      ip: req.ip,
      userAgent: req.header('user-agent')?.slice(0, 300),
    };

    if (resolution.kind === 'unknown') {
      throw new NotFoundException('Unknown café');
    }

    if (resolution.kind === 'platform') {
      // Platform mode (isPlatform) is switched on only after a platform user authenticates (Phase 1).
      ctx.hostKind = 'platform';
    }

    if (resolution.kind === 'tenant') {
      // tenants is the registry itself and is not row-level protected.
      const tenant = await this.prisma.db.tenant.findUnique({
        where: { slug: resolution.slug },
        select: { id: true, slug: true, status: true },
      });
      if (!tenant) throw new NotFoundException('Unknown café');
      if (tenant.status === 'SUSPENDED') {
        throw new ForbiddenException('This café is temporarily unavailable');
      }
      ctx.hostKind = 'tenant';
      ctx.tenantId = tenant.id;
      ctx.tenantSlug = tenant.slug;
    }

    requestContext.run(ctx, () => next());
  }
}
