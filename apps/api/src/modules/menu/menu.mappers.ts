import type { CategoryDto, MenuItemDto, ModifierGroupDto, TaxClassDto } from '@brewops/shared';
import type { Prisma } from '../../generated/prisma/client';
import { imageUrls } from './menu-rules';

export const ITEM_INCLUDE = {
  variants: { where: { archivedAt: null }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
  modifierGroups: { orderBy: { sortOrder: 'asc' }, select: { modifierGroupId: true } },
  overrides: {
    select: { outletId: true, pricePaise: true, isAvailable: true, ignoreStock: true },
  },
} satisfies Prisma.MenuItemInclude;

export type ItemRow = Prisma.MenuItemGetPayload<{ include: typeof ITEM_INCLUDE }>;
type CategoryRow = Prisma.CategoryGetPayload<object>;
type TaxClassRow = Prisma.TaxClassGetPayload<object>;

export const GROUP_INCLUDE = {
  modifiers: { where: { archivedAt: null }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
  _count: { select: { items: true } },
} satisfies Prisma.ModifierGroupInclude;
export type GroupRow = Prisma.ModifierGroupGetPayload<{ include: typeof GROUP_INCLUDE }>;

export function toCategoryDto(c: CategoryRow, itemCount: number): CategoryDto {
  return {
    id: c.id,
    name: c.name,
    description: c.description,
    sortOrder: c.sortOrder,
    isActive: c.isActive,
    availableDays: c.availableDays,
    availableFrom: c.availableFrom,
    availableTo: c.availableTo,
    itemCount,
    archivedAt: c.archivedAt?.toISOString() ?? null,
  };
}

export function toItemDto(
  i: ItemRow,
  mediaBase: string | undefined,
  stockOutOutletIds: string[],
): MenuItemDto {
  return {
    id: i.id,
    categoryId: i.categoryId,
    name: i.name,
    description: i.description,
    image: imageUrls(i.imageKey, mediaBase),
    pricePaise: i.pricePaise,
    costPaise: i.costPaise,
    taxClassId: i.taxClassId,
    dietType: i.dietType,
    tags: i.tags,
    allergens: i.allergens,
    channels: i.channels,
    isAvailable: i.isAvailable,
    availableDays: i.availableDays,
    availableFrom: i.availableFrom,
    availableTo: i.availableTo,
    sortOrder: i.sortOrder,
    variants: i.variants.map((v) => ({
      id: v.id,
      name: v.name,
      priceDeltaPaise: v.priceDeltaPaise,
      isAvailable: v.isAvailable,
    })),
    modifierGroupIds: i.modifierGroups.map((g) => g.modifierGroupId),
    overrides: i.overrides,
    stockOutOutletIds,
    archivedAt: i.archivedAt?.toISOString() ?? null,
  };
}

export function toGroupDto(g: GroupRow): ModifierGroupDto {
  return {
    id: g.id,
    name: g.name,
    minSelect: g.minSelect,
    maxSelect: g.maxSelect,
    modifiers: g.modifiers.map((m) => ({
      id: m.id,
      name: m.name,
      pricePaise: m.pricePaise,
      isAvailable: m.isAvailable,
    })),
    itemCount: g._count.items,
  };
}

export function toTaxClassDto(t: TaxClassRow): TaxClassDto {
  return {
    id: t.id,
    name: t.name,
    rateBp: t.rateBp,
    sacHsnCode: t.sacHsnCode,
    isDefault: t.isDefault,
    isActive: t.isActive,
  };
}
