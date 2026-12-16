import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { PublicMenuDto } from '@brewops/shared';
import { z } from 'zod';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';
import { Public } from '../rbac/access.decorators';
import { PublicMenuService } from './public-menu.service';

const slugSchema = z.string().regex(/^[a-z0-9-]{1,60}$/);
const customerChannel = z.enum(['ONLINE', 'TABLE']).default('ONLINE');

export interface PublicOutletDto {
  name: string;
  slug: string;
  city: string;
  acceptsOnlineOrders: boolean;
}

/** What the café's website and table QR pages read. The café comes from the hostname. */
@ApiTags('public')
@Controller('public')
export class PublicMenuController {
  constructor(
    private readonly menu: PublicMenuService,
    private readonly prisma: PrismaService,
  ) {}

  @Public()
  @Get('outlets')
  async outlets(): Promise<PublicOutletDto[]> {
    requireCafeHost();
    return this.prisma.db.outlet.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { name: true, slug: true, city: true, acceptsOnlineOrders: true },
    });
  }

  @Public()
  @Get('outlets/:outlet/menu')
  menuOf(
    @Param('outlet', new ZodValidationPipe(slugSchema)) outlet: string,
    @Query('channel', new ZodValidationPipe(customerChannel))
    channel: 'ONLINE' | 'TABLE' = 'ONLINE',
  ): Promise<PublicMenuDto> {
    return this.menu.forHost(outlet, channel);
  }

  /** Where a table QR code leads: /{outlet}/t/{code} */
  @Public()
  @Get('tables/:code')
  async table(
    @Param('code', new ZodValidationPipe(z.string().regex(/^[a-z0-9]{6,16}$/))) code: string,
  ): Promise<{ table: string; outlet: { name: string; slug: string } }> {
    requireCafeHost();
    const table = await this.prisma.db.diningTable.findFirst({
      where: { code, isActive: true, outlet: { isActive: true } },
      include: { outlet: { select: { name: true, slug: true } } },
    });
    if (!table) throw new NotFoundException('Table not found');
    return { table: table.name, outlet: table.outlet };
  }
}

function requireCafeHost() {
  const ctx = requestContext.require();
  if (ctx.hostKind !== 'tenant' || !ctx.tenantId) throw new NotFoundException('Unknown café');
}
