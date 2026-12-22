import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { STOCK_EVENTS } from '@brewops/shared';
import type {
  AvailabilityInput,
  MenuItemDto,
  MenuItemInput,
  OutletOverrideInput,
  PermissionKey,
  UpdateMenuItemInput,
  VariantInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { ENV, type Env } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { EventsService, rooms } from '../realtime/events.service';
import { MenuCacheService } from './menu-cache.service';
import { ignoresStock, isSoldOut, requirePermission } from './menu-rules';
import { ITEM_INCLUDE, toItemDto, type ItemRow } from './menu.mappers';
import { StockAvailabilityService } from './stock-availability.service';

const DUPLICATE = 'This category already has an item with this name';

@Injectable()
export class ItemsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: MenuCacheService,
    private readonly events: EventsService,
    private readonly resolver: PermissionResolverService,
    private readonly stock: StockAvailabilityService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async list(filter: { categoryId?: string; archived?: boolean }): Promise<MenuItemDto[]> {
    const items = await this.prisma.db.menuItem.findMany({
      where: {
        categoryId: filter.categoryId,
        archivedAt: filter.archived ? { not: null } : null,
      },
      include: ITEM_INCLUDE,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });
    return this.dtos(items);
  }

  async get(id: string): Promise<MenuItemDto> {
    return (await this.dtos([await this.find(id, { archived: 'any' })]))[0]!;
  }

  async create(input: MenuItemInput): Promise<MenuItemDto> {
    await this.checkReferences(input);
    const tenantId = requestContext.require().tenantId!;
    const { variants, modifierGroupIds, ...fields } = input;
    const item = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const created = await tx.menuItem.create({
            data: { tenantId, ...fields, sortOrder: await nextSortOrder(tx, input.categoryId) },
          });
          await syncVariants(tx, tenantId, created.id, variants, []);
          await syncGroups(tx, tenantId, created.id, modifierGroupIds);
          return created;
        }),
      DUPLICATE,
    );
    const dto = await this.get(item.id);
    await this.changed('menu.item.create', item.id, undefined, dto);
    return dto;
  }

  /**
   * Partial update. Prices, cost and tax class also need “Manage pricing”. Sizes in `variants`
   * replace the current ones (keep one by sending its id); missing ones are archived.
   */
  async update(id: string, patch: UpdateMenuItemInput): Promise<MenuItemDto> {
    const existing = await this.find(id);
    const before = (await this.dtos([existing]))[0]!;
    const tenantId = requestContext.require().tenantId!;
    await this.checkReferences(patch);

    if (patch.variants) {
      const known = new Set(existing.variants.map((v) => v.id));
      if (patch.variants.some((v) => v.id && !known.has(v.id))) {
        throw new BadRequestException('Unknown size for this item');
      }
    }
    if (pricingChanged(existing, patch))
      requirePermission('menu.manage_pricing', 'Changing prices or tax');

    const price = patch.pricePaise ?? existing.pricePaise;
    for (const v of patch.variants ?? existing.variants) {
      if (price + v.priceDeltaPaise < 0) {
        throw new BadRequestException(`Size “${v.name}” would cost less than ₹0`);
      }
    }

    const { variants, modifierGroupIds, ...fields } = patch;
    await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const moved = fields.categoryId && fields.categoryId !== existing.categoryId;
          await tx.menuItem.update({
            where: { id },
            data: {
              ...fields,
              ...(moved ? { sortOrder: await nextSortOrder(tx, fields.categoryId!) } : {}),
            },
          });
          if (variants) await syncVariants(tx, tenantId, id, variants, existing.variants);
          if (modifierGroupIds) await syncGroups(tx, tenantId, id, modifierGroupIds);
        }),
      DUPLICATE,
    );
    const after = await this.get(id);
    await this.changed('menu.item.update', id, before, after);
    return after;
  }

  async reorder(categoryId: string, ids: string[]): Promise<MenuItemDto[]> {
    const found = await this.prisma.db.menuItem.count({
      where: { id: { in: ids }, categoryId, archivedAt: null },
    });
    if (found !== ids.length) throw new BadRequestException('Unknown item in the list');
    await this.prisma.transaction(async (tx) => {
      for (const [index, itemId] of ids.entries()) {
        await tx.menuItem.update({ where: { id: itemId }, data: { sortOrder: index } });
      }
    });
    await this.changed('menu.item.reorder', null, undefined, { categoryId, ids });
    return this.list({ categoryId });
  }

  /**
   * “Delete” archives: the item leaves every menu but stays in the database, because past
   * orders and invoices refer to it (TC-MENU-03). It can be restored.
   */
  async archive(id: string): Promise<void> {
    const item = await this.find(id);
    await this.prisma.db.menuItem.update({ where: { id }, data: { archivedAt: new Date() } });
    await this.changed('menu.item.archive', id, { name: item.name }, undefined);
  }

  async restore(id: string): Promise<MenuItemDto> {
    const item = await this.find(id, { archived: 'only' });
    const category = await this.prisma.db.category.findFirst({
      where: { id: item.categoryId, archivedAt: null },
    });
    if (!category) throw new ConflictException('Restore its category first, or move the item');
    await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) =>
          tx.menuItem.update({
            where: { id },
            data: { archivedAt: null, sortOrder: await nextSortOrder(tx, item.categoryId) },
          }),
        ),
      DUPLICATE,
    );
    await this.changed('menu.item.restore', id, undefined, { name: item.name });
    return this.get(id);
  }

  /**
   * Sold out / back on (TASKS P2-04). With an outlet: only that outlet. Without: every outlet,
   * which also clears outlets' own switches so the whole café follows it. Switched on although
   * stock says it can't be made: that choice wins until it can be made again (TC-STK-08).
   */
  async setAvailability(ids: string[], input: AvailabilityInput): Promise<MenuItemDto[]> {
    await this.checkOutletScope(input.outletId, 'menu.toggle_availability');
    const items = await this.prisma.db.menuItem.findMany({
      where: { id: { in: ids }, archivedAt: null },
      include: ITEM_INCLUDE,
    });
    if (items.length !== new Set(ids).size) throw new NotFoundException('Menu item not found');
    const tenantId = requestContext.require().tenantId!;
    const out = await this.stock.outByItem();

    await this.prisma.transaction(async (tx) => {
      if (input.outletId) {
        for (const item of items) {
          const ignoreStock = input.isAvailable && !!out.get(item.id)?.includes(input.outletId);
          await tx.outletMenuOverride.upsert({
            where: { outletId_menuItemId: { outletId: input.outletId, menuItemId: item.id } },
            create: {
              tenantId,
              outletId: input.outletId,
              menuItemId: item.id,
              isAvailable: input.isAvailable,
              ignoreStock,
            },
            update: { isAvailable: input.isAvailable, ignoreStock },
          });
        }
      } else {
        await tx.menuItem.updateMany({
          where: { id: { in: ids } },
          data: { isAvailable: input.isAvailable },
        });
        await tx.outletMenuOverride.updateMany({
          where: { menuItemId: { in: ids } },
          data: { isAvailable: null, ignoreStock: false },
        });
        for (const menuItemId of input.isAvailable ? ids : []) {
          for (const outletId of out.get(menuItemId) ?? []) {
            await tx.outletMenuOverride.upsert({
              where: { outletId_menuItemId: { outletId, menuItemId } },
              create: { tenantId, outletId, menuItemId, ignoreStock: true },
              update: { ignoreStock: true },
            });
          }
        }
      }
      for (const item of items) {
        await this.audit.record(
          {
            action: input.isAvailable ? 'menu.item.back_on' : 'menu.item.sold_out',
            entity: 'menu_item',
            entityId: item.id,
            after: { name: item.name, outletId: input.outletId ?? 'all' },
          },
          tx,
        );
      }
    });
    await this.cache.invalidate(tenantId);

    const updated = await this.prisma.db.menuItem.findMany({
      where: { id: { in: ids } },
      include: ITEM_INCLUDE,
    });
    const outlets = input.outletId
      ? [input.outletId]
      : (
          await this.prisma.db.outlet.findMany({ where: { isActive: true }, select: { id: true } })
        ).map((o) => o.id);
    for (const item of updated) {
      for (const outletId of outlets) {
        await this.events.publish(rooms.outletStock(outletId), STOCK_EVENTS.availability, {
          menuItemId: item.id,
          outletId,
          isAvailable:
            !isSoldOut(item, outletId) &&
            (ignoresStock(item, outletId) || !out.get(item.id)?.includes(outletId)),
        });
      }
    }
    return this.dtos(updated);
  }

  /** One outlet's own price (TC-MENU-08) and/or sold-out switch; nulls follow the menu. */
  async setOverride(
    id: string,
    outletId: string,
    input: OutletOverrideInput,
  ): Promise<MenuItemDto> {
    await this.checkOutletScope(outletId, 'menu.manage_pricing');
    const item = await this.find(id);
    const tenantId = requestContext.require().tenantId!;
    const before = item.overrides.find((o) => o.outletId === outletId) ?? null;
    if (input.pricePaise === null && input.isAvailable === null) {
      await this.prisma.db.outletMenuOverride.deleteMany({ where: { outletId, menuItemId: id } });
    } else {
      await this.prisma.db.outletMenuOverride.upsert({
        where: { outletId_menuItemId: { outletId, menuItemId: id } },
        create: { tenantId, outletId, menuItemId: id, ...input },
        update: input,
      });
    }
    await this.changed('menu.item.outlet_override', id, before, { outletId, ...input });
    return this.get(id);
  }

  /**
   * Who may act on one outlet, or on every outlet (outletId null)? The route already checked the
   * permission for the outlet being worked in; another outlet (or all of them) is checked here
   * against the person's roles there. A POS (PIN session) can only ever change its own outlet.
   */
  private async checkOutletScope(outletId: string | null, permission: PermissionKey) {
    const ctx = requestContext.require();
    if (ctx.lockedOutletId && outletId !== ctx.lockedOutletId) {
      throw new ForbiddenException('This POS can only change its own outlet');
    }
    if (outletId) {
      const outlet = await this.prisma.db.outlet.findFirst({
        where: { id: outletId, isActive: true },
      });
      if (!outlet) throw new BadRequestException('Unknown outlet');
    }
    if ((outletId ?? null) === (ctx.outletId ?? null)) return;
    const there = await this.resolver.resolve({
      userId: ctx.userId!,
      tenantId: ctx.tenantId!,
      outletId,
    });
    if (!there.permissions.includes(permission)) {
      throw new ForbiddenException(
        outletId
          ? 'You can’t change this for that outlet'
          : 'You can only change this for your own outlet',
      );
    }
  }

  private async checkReferences(input: {
    categoryId?: string;
    taxClassId?: string;
    modifierGroupIds?: string[];
  }) {
    const db = this.prisma.db;
    if (input.categoryId) {
      const category = await db.category.findFirst({
        where: { id: input.categoryId, archivedAt: null },
      });
      if (!category) throw new BadRequestException('Unknown category');
    }
    if (input.taxClassId) {
      const tax = await db.taxClass.findFirst({ where: { id: input.taxClassId, isActive: true } });
      if (!tax) throw new BadRequestException('Unknown tax class');
    }
    if (input.modifierGroupIds?.length) {
      const found = await db.modifierGroup.count({
        where: { id: { in: input.modifierGroupIds }, archivedAt: null },
      });
      if (found !== input.modifierGroupIds.length)
        throw new BadRequestException('Unknown add-on group');
    }
  }

  private async find(id: string, opts: { archived: 'no' | 'only' | 'any' } = { archived: 'no' }) {
    const archivedAt = { no: null, only: { not: null }, any: undefined }[opts.archived];
    const item = await this.prisma.db.menuItem.findFirst({
      where: { id, archivedAt },
      include: ITEM_INCLUDE,
    });
    if (!item) throw new NotFoundException('Menu item not found');
    return item;
  }

  private async dtos(items: ItemRow[]): Promise<MenuItemDto[]> {
    const out = await this.stock.outByItem();
    return items.map((i) => toItemDto(i, this.env.MEDIA_PUBLIC_URL, out.get(i.id) ?? []));
  }

  private async changed(action: string, entityId: string | null, before: unknown, after: unknown) {
    await this.audit.record({ action, entity: 'menu_item', entityId, before, after });
    await this.cache.invalidate(requestContext.require().tenantId!);
  }
}

async function nextSortOrder(tx: TransactionClient, categoryId: string): Promise<number> {
  const last = await tx.menuItem.aggregate({
    where: { categoryId, archivedAt: null },
    _max: { sortOrder: true },
  });
  return (last._max.sortOrder ?? -1) + 1;
}

/** Did the patch change anything that “Manage pricing” guards? */
function pricingChanged(existing: ItemRow, patch: UpdateMenuItemInput): boolean {
  if (patch.pricePaise !== undefined && patch.pricePaise !== existing.pricePaise) return true;
  if (patch.costPaise !== undefined && (patch.costPaise ?? null) !== existing.costPaise)
    return true;
  if (patch.taxClassId !== undefined && patch.taxClassId !== existing.taxClassId) return true;
  if (!patch.variants) return false;
  const deltas = new Map(existing.variants.map((v) => [v.id, v.priceDeltaPaise]));
  return patch.variants.some((v) =>
    v.id ? deltas.get(v.id) !== v.priceDeltaPaise : v.priceDeltaPaise !== 0,
  );
}

async function syncVariants(
  tx: TransactionClient,
  tenantId: string,
  menuItemId: string,
  variants: VariantInput[],
  existing: { id: string }[],
) {
  const keep = new Set(variants.flatMap((v) => (v.id ? [v.id] : [])));
  const removed = existing.filter((v) => !keep.has(v.id)).map((v) => v.id);
  if (removed.length) {
    await tx.itemVariant.updateMany({
      where: { id: { in: removed } },
      data: { archivedAt: new Date() },
    });
  }
  for (const [sortOrder, v] of variants.entries()) {
    const data = {
      name: v.name,
      priceDeltaPaise: v.priceDeltaPaise,
      isAvailable: v.isAvailable,
      sortOrder,
    };
    if (v.id) await tx.itemVariant.update({ where: { id: v.id }, data });
    else await tx.itemVariant.create({ data: { tenantId, menuItemId, ...data } });
  }
}

async function syncGroups(
  tx: TransactionClient,
  tenantId: string,
  menuItemId: string,
  groupIds: string[],
) {
  await tx.menuItemModifierGroup.deleteMany({ where: { menuItemId } });
  if (groupIds.length) {
    await tx.menuItemModifierGroup.createMany({
      data: groupIds.map((modifierGroupId, sortOrder) => ({
        tenantId,
        menuItemId,
        modifierGroupId,
        sortOrder,
      })),
    });
  }
}
