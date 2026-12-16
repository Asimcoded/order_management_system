import { Controller, Get, NotFoundException } from '@nestjs/common';
import type { HostContextDto } from '@brewops/shared';
import { ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../rbac/access.decorators';
import { requestContext } from '../../common/context/request-context';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('tenancy')
@ApiHeader({
  name: 'X-Tenant',
  required: false,
  description: 'Development only: café slug when calling the API on localhost',
})
@Controller()
export class TenancyController {
  constructor(private readonly prisma: PrismaService) {}

  /** Public: what this address is — a café, the platform admin or the root site (for the dashboard). */
  @Public()
  @Get('context')
  async context(): Promise<HostContextDto> {
    const ctx = requestContext.require();
    if (!ctx.tenantId) return { hostKind: ctx.hostKind, tenant: null };
    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { slug: true, name: true, logoUrl: true },
    });
    return { hostKind: 'tenant', tenant };
  }

  /** Public: the café served on this hostname (used by the website and dashboard to brand themselves). */
  @Public()
  @Get('tenant')
  @ApiOkResponse({ description: 'Public information about the current café' })
  async current() {
    const ctx = requestContext.get();
    if (!ctx?.tenantId) throw new NotFoundException('No café on this address');

    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: {
        slug: true,
        name: true,
        logoUrl: true,
        brandColors: true,
        currency: true,
        timezone: true,
      },
    });
    const outlets = await this.prisma.db.outlet.findMany({
      where: { isActive: true },
      select: { id: true, name: true, slug: true, city: true },
      orderBy: { name: 'asc' },
    });
    return { ...tenant, outlets };
  }
}
