import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { TaxClassDto, TaxClassInput, UpdateTaxClassInput } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { MenuCacheService } from './menu-cache.service';
import { toTaxClassDto } from './menu.mappers';

const DUPLICATE = 'There is already a tax class with this name';

/** GST rates items are billed at (e.g. 5% restaurant service, SAC 996331). */
@Injectable()
export class TaxClassesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: MenuCacheService,
  ) {}

  async list(): Promise<TaxClassDto[]> {
    const rows = await this.prisma.db.taxClass.findMany({
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
    return rows.map(toTaxClassDto);
  }

  async create(input: TaxClassInput): Promise<TaxClassDto> {
    const created = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          if (input.isDefault) await tx.taxClass.updateMany({ data: { isDefault: false } });
          return tx.taxClass.create({ data: { tenantId: '', ...input } });
        }),
      DUPLICATE,
    );
    await this.audit.record({
      action: 'tax_class.create',
      entity: 'tax_class',
      entityId: created.id,
      after: input,
    });
    return toTaxClassDto(created);
  }

  async update(id: string, patch: UpdateTaxClassInput): Promise<TaxClassDto> {
    const existing = await this.prisma.db.taxClass.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Tax class not found');
    if (patch.isActive === false) {
      const used = await this.prisma.db.menuItem.count({
        where: { taxClassId: id, archivedAt: null },
      });
      if (used)
        throw new ConflictException(
          `${used} menu item${used === 1 ? '' : 's'} still use this tax class`,
        );
      if (existing.isDefault) throw new ConflictException('Choose another default tax class first');
    }
    const updated = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          if (patch.isDefault)
            await tx.taxClass.updateMany({
              where: { id: { not: id } },
              data: { isDefault: false },
            });
          return tx.taxClass.update({ where: { id }, data: patch });
        }),
      DUPLICATE,
    );
    await this.audit.record({
      action: 'tax_class.update',
      entity: 'tax_class',
      entityId: id,
      before: toTaxClassDto(existing),
      after: toTaxClassDto(updated),
    });
    await this.cache.invalidate(requestContext.require().tenantId!);
    return toTaxClassDto(updated);
  }
}
