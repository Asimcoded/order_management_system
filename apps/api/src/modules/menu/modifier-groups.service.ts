import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { ModifierGroupDto, ModifierGroupInput } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { MenuCacheService } from './menu-cache.service';
import { requirePermission } from './menu-rules';
import { GROUP_INCLUDE, toGroupDto } from './menu.mappers';

const DUPLICATE = 'There is already an add-on group with this name';

/** Add-on groups such as "Milk" (choose 0–1), shared by many items. */
@Injectable()
export class ModifierGroupsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: MenuCacheService,
  ) {}

  async list(): Promise<ModifierGroupDto[]> {
    const groups = await this.prisma.db.modifierGroup.findMany({
      where: { archivedAt: null },
      include: GROUP_INCLUDE,
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return groups.map(toGroupDto);
  }

  async create(input: ModifierGroupInput): Promise<ModifierGroupDto> {
    const tenantId = requestContext.require().tenantId!;
    const group = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const created = await tx.modifierGroup.create({
            data: {
              tenantId,
              name: input.name,
              minSelect: input.minSelect,
              maxSelect: input.maxSelect,
            },
          });
          await tx.modifier.createMany({
            data: input.modifiers.map((m, sortOrder) => ({
              tenantId,
              groupId: created.id,
              name: m.name,
              pricePaise: m.pricePaise,
              isAvailable: m.isAvailable,
              sortOrder,
            })),
          });
          return created;
        }),
      DUPLICATE,
    );
    await this.changed('menu.modifier_group.create', group.id, undefined, input);
    return this.get(group.id);
  }

  /** Replaces the group; options missing from `modifiers` are archived. */
  async update(id: string, input: ModifierGroupInput): Promise<ModifierGroupDto> {
    const before = await this.get(id);
    const tenantId = requestContext.require().tenantId!;
    const existing = new Map(before.modifiers.map((m) => [m.id, m]));
    for (const m of input.modifiers) {
      if (m.id && !existing.has(m.id))
        throw new BadRequestException('Unknown option in this group');
    }
    const pricesChanged = input.modifiers.some((m) =>
      m.id ? existing.get(m.id)!.pricePaise !== m.pricePaise : m.pricePaise > 0,
    );
    if (pricesChanged) requirePermission('menu.manage_pricing', 'Changing add-on prices');

    await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          await tx.modifierGroup.update({
            where: { id },
            data: { name: input.name, minSelect: input.minSelect, maxSelect: input.maxSelect },
          });
          const keep = new Set(input.modifiers.flatMap((m) => (m.id ? [m.id] : [])));
          await tx.modifier.updateMany({
            where: { groupId: id, archivedAt: null, id: { notIn: [...keep] } },
            data: { archivedAt: new Date() },
          });
          for (const [sortOrder, m] of input.modifiers.entries()) {
            const data = {
              name: m.name,
              pricePaise: m.pricePaise,
              isAvailable: m.isAvailable,
              sortOrder,
            };
            if (m.id) await tx.modifier.update({ where: { id: m.id }, data });
            else await tx.modifier.create({ data: { tenantId, groupId: id, ...data } });
          }
        }),
      DUPLICATE,
    );
    const after = await this.get(id);
    await this.changed('menu.modifier_group.update', id, before, after);
    return after;
  }

  /** Archives the group and takes it off every item. */
  async archive(id: string): Promise<void> {
    const before = await this.get(id);
    await this.prisma.transaction(async (tx) => {
      await tx.menuItemModifierGroup.deleteMany({ where: { modifierGroupId: id } });
      await tx.modifierGroup.update({ where: { id }, data: { archivedAt: new Date() } });
    });
    await this.changed('menu.modifier_group.archive', id, { name: before.name }, undefined);
  }

  async get(id: string): Promise<ModifierGroupDto> {
    const group = await this.prisma.db.modifierGroup.findFirst({
      where: { id, archivedAt: null },
      include: GROUP_INCLUDE,
    });
    if (!group) throw new NotFoundException('Add-on group not found');
    return toGroupDto(group);
  }

  private async changed(action: string, entityId: string, before: unknown, after: unknown) {
    await this.audit.record({ action, entity: 'modifier_group', entityId, before, after });
    await this.cache.invalidate(requestContext.require().tenantId!);
  }
}
