import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CategoryDto, CategoryInput, UpdateCategoryInput } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { MenuCacheService } from './menu-cache.service';
import { toCategoryDto } from './menu.mappers';

const DUPLICATE = 'There is already a category with this name';

@Injectable()
export class CategoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: MenuCacheService,
  ) {}

  async list(archived = false): Promise<CategoryDto[]> {
    const db = this.prisma.db;
    const [categories, counts] = await Promise.all([
      db.category.findMany({
        where: { archivedAt: archived ? { not: null } : null },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
      db.menuItem.groupBy({ by: ['categoryId'], where: { archivedAt: null }, _count: true }),
    ]);
    const count = new Map(counts.map((c) => [c.categoryId, c._count]));
    return categories.map((c) => toCategoryDto(c, count.get(c.id) ?? 0));
  }

  async create(input: CategoryInput): Promise<CategoryDto> {
    const last = await this.prisma.db.category.aggregate({
      where: { archivedAt: null },
      _max: { sortOrder: true },
    });
    const created = await conflictOnDuplicate(
      () =>
        this.prisma.db.category.create({
          data: { tenantId: '', ...input, sortOrder: (last._max.sortOrder ?? -1) + 1 },
        }),
      DUPLICATE,
    );
    await this.changed('menu.category.create', created.id, undefined, input);
    return toCategoryDto(created, 0);
  }

  async update(id: string, patch: UpdateCategoryInput): Promise<CategoryDto> {
    const existing = await this.find(id);
    const updated = await conflictOnDuplicate(
      () => this.prisma.db.category.update({ where: { id }, data: patch }),
      DUPLICATE,
    );
    await this.changed('menu.category.update', id, toCategoryDto(existing, 0), patch);
    const items = await this.prisma.db.menuItem.count({
      where: { categoryId: id, archivedAt: null },
    });
    return toCategoryDto(updated, items);
  }

  /** Sets the order of the listed categories (first = top of the menu). */
  async reorder(ids: string[]): Promise<CategoryDto[]> {
    const found = await this.prisma.db.category.count({
      where: { id: { in: ids }, archivedAt: null },
    });
    if (found !== ids.length) throw new BadRequestException('Unknown category in the list');
    await this.prisma.transaction(async (tx) => {
      for (const [index, id] of ids.entries()) {
        await tx.category.update({ where: { id }, data: { sortOrder: index } });
      }
    });
    await this.changed('menu.category.reorder', null, undefined, { ids });
    return this.list();
  }

  /** Categories are archived, never deleted. Their items must be moved or archived first. */
  async archive(id: string): Promise<void> {
    const category = await this.find(id);
    const items = await this.prisma.db.menuItem.count({
      where: { categoryId: id, archivedAt: null },
    });
    if (items > 0) {
      throw new ConflictException(
        `Move or archive the ${items} item${items === 1 ? '' : 's'} in “${category.name}” first`,
      );
    }
    await this.prisma.db.category.update({ where: { id }, data: { archivedAt: new Date() } });
    await this.changed('menu.category.archive', id, { name: category.name }, undefined);
  }

  async restore(id: string): Promise<CategoryDto> {
    const category = await this.prisma.db.category.findFirst({
      where: { id, archivedAt: { not: null } },
    });
    if (!category) throw new NotFoundException('Archived category not found');
    const last = await this.prisma.db.category.aggregate({
      where: { archivedAt: null },
      _max: { sortOrder: true },
    });
    const restored = await conflictOnDuplicate(
      () =>
        this.prisma.db.category.update({
          where: { id },
          data: { archivedAt: null, sortOrder: (last._max.sortOrder ?? -1) + 1 },
        }),
      DUPLICATE,
    );
    await this.changed('menu.category.restore', id, undefined, { name: category.name });
    return toCategoryDto(restored, 0);
  }

  private async find(id: string) {
    const category = await this.prisma.db.category.findFirst({ where: { id, archivedAt: null } });
    if (!category) throw new NotFoundException('Category not found');
    return category;
  }

  private async changed(action: string, entityId: string | null, before: unknown, after: unknown) {
    await this.audit.record({ action, entity: 'category', entityId, before, after });
    await this.cache.invalidate(requestContext.require().tenantId!);
  }
}
