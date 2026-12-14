import { Controller, Get, NotFoundException } from '@nestjs/common';
import { ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { requestContext } from '../../common/context/request-context';
import { PrismaService } from '../prisma/prisma.service';

@ApiTags('tenancy')
@ApiHeader({
  name: 'X-Tenant',
  required: false,
  description: 'Development only: café slug when calling the API on localhost',
})
@Controller('tenant')
export class TenancyController {
  constructor(private readonly prisma: PrismaService) {}

  /** Public: the café served on this hostname (used by the website and dashboard to brand themselves). */
  @Get()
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
