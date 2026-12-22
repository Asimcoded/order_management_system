import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  UNIT_LABELS,
  baseUnitOf,
  toBaseQuantity,
  type IngredientDto,
  type IngredientInput,
  type ItemRecipeInput,
  type ModifierRecipeInput,
  type RecipeOverviewDto,
  type SupplierDto,
  type SupplierInput,
  type Unit,
  type UpdateIngredientInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import type { Ingredient, Supplier } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { StockAvailabilityService } from '../menu/stock-availability.service';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from './stock.service';

const DUPLICATE_INGREDIENT = 'There is already an ingredient with this name';
const DUPLICATE_SUPPLIER = 'There is already a supplier with this name';

export const toIngredientDto = (i: Ingredient): IngredientDto => ({
  id: i.id,
  name: i.name,
  unit: i.unit,
  reorderLevel: Number(i.reorderLevel),
  costPaise: Number(i.costPaise),
  archivedAt: i.archivedAt?.toISOString() ?? null,
});

export const toSupplierDto = (s: Supplier): SupplierDto => ({
  id: s.id,
  name: s.name,
  phone: s.phone,
  email: s.email,
  gstin: s.gstin,
  notes: s.notes,
});

/** Ingredients, recipes and suppliers of a café (TASKS P6-01…P6-03, P6-07). */
@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly stock: StockService,
    private readonly availability: StockAvailabilityService,
  ) {}

  // --- Ingredients ---

  async ingredients(archived = false): Promise<IngredientDto[]> {
    const rows = await this.prisma.db.ingredient.findMany({
      where: { archivedAt: archived ? { not: null } : null },
      orderBy: { name: 'asc' },
    });
    return rows.map(toIngredientDto);
  }

  async createIngredient(input: IngredientInput): Promise<IngredientDto> {
    const tenantId = requestContext.require().tenantId!;
    const row = await conflictOnDuplicate(
      () => this.prisma.db.ingredient.create({ data: { tenantId, ...input } }),
      DUPLICATE_INGREDIENT,
    );
    const dto = toIngredientDto(row);
    await this.record('ingredient.create', 'ingredient', row.id, undefined, dto);
    return dto;
  }

  async updateIngredient(id: string, input: UpdateIngredientInput): Promise<IngredientDto> {
    const before = toIngredientDto(await this.ingredient(id));
    const { row, low } = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const updated = await tx.ingredient.update({ where: { id }, data: input });
          return { row: updated, low: await this.stock.markLow(tx, [id], null) };
        }),
      DUPLICATE_INGREDIENT,
    );
    for (const level of low) await this.stock.alertLow(level.outletId, [level]);
    const dto = toIngredientDto(row);
    await this.record('ingredient.update', 'ingredient', id, before, dto);
    return dto;
  }

  /** Archived, not deleted: the stock history refers to it. */
  async archiveIngredient(id: string): Promise<void> {
    const { name } = await this.ingredient(id);
    const used = await this.prisma.db.recipeLine.findMany({
      where: { OR: [{ ingredientId: id }, { replacesIngredientId: id }] },
      include: {
        menuItem: { select: { name: true } },
        variant: { select: { name: true, menuItem: { select: { name: true } } } },
        modifier: { select: { name: true } },
      },
      take: 4,
    });
    if (used.length) {
      const names = used.map(
        (l) =>
          l.menuItem?.name ??
          l.modifier?.name ??
          `${l.variant!.menuItem.name} (${l.variant!.name})`,
      );
      throw new ConflictException(
        `${name} is still in the recipe of ${names.join(', ')}. Take it out there first.`,
      );
    }
    await this.prisma.db.ingredient.update({ where: { id }, data: { archivedAt: new Date() } });
    await this.record('ingredient.archive', 'ingredient', id, { name }, undefined);
  }

  async restoreIngredient(id: string): Promise<IngredientDto> {
    const archived = { id, archivedAt: { not: null } };
    if (!(await this.prisma.db.ingredient.findFirst({ where: archived }))) {
      throw new NotFoundException('Ingredient not found');
    }
    const row = await conflictOnDuplicate(
      () => this.prisma.db.ingredient.update({ where: { id }, data: { archivedAt: null } }),
      DUPLICATE_INGREDIENT,
    );
    await this.record('ingredient.restore', 'ingredient', id, undefined, { name: row.name });
    return toIngredientDto(row);
  }

  private async ingredient(id: string): Promise<Ingredient> {
    const row = await this.prisma.db.ingredient.findFirst({ where: { id, archivedAt: null } });
    if (!row) throw new NotFoundException('Ingredient not found');
    return row;
  }

  /** Amounts as people enter them → base unit, with the ingredient (0.2 l → 200 ml, TC-STK-01). */
  async toBase<T extends { ingredientId: string; quantity: number; unit: Unit }>(
    lines: readonly T[],
  ): Promise<(T & { base: number; ingredient: Ingredient })[]> {
    const rows = await this.prisma.db.ingredient.findMany({
      where: { id: { in: lines.map((l) => l.ingredientId) }, archivedAt: null },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return lines.map((line) => {
      const ingredient = byId.get(line.ingredientId);
      if (!ingredient) throw new BadRequestException('Unknown ingredient');
      if (baseUnitOf(line.unit) !== ingredient.unit) {
        throw new BadRequestException(
          `${ingredient.name} is kept in ${UNIT_LABELS[ingredient.unit]}, not ${UNIT_LABELS[line.unit]}`,
        );
      }
      return { ...line, base: toBaseQuantity(line.quantity, line.unit), ingredient };
    });
  }

  // --- Recipes ---

  async recipes(): Promise<RecipeOverviewDto> {
    const live = { archivedAt: null };
    const [book, items, modifiers] = await Promise.all([
      this.availability.book(),
      this.prisma.db.menuItem.findMany({
        where: { ...live, category: live },
        include: {
          category: { select: { name: true } },
          variants: { where: live, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] },
        },
        orderBy: [{ category: { sortOrder: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.db.modifier.findMany({
        where: { ...live, group: live },
        include: { group: { select: { name: true } } },
        orderBy: [{ group: { name: 'asc' } }, { sortOrder: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return {
      book,
      items: items.map((i) => ({
        id: i.id,
        name: i.name,
        category: i.category.name,
        pricePaise: i.pricePaise,
        variants: i.variants.map((v) => ({
          id: v.id,
          name: v.name,
          priceDeltaPaise: v.priceDeltaPaise,
        })),
      })),
      modifiers: modifiers.map((m) => ({ id: m.id, name: m.name, group: m.group.name })),
    };
  }

  /** Replaces the recipe of an item and its sizes. */
  async setItemRecipe(menuItemId: string, input: ItemRecipeInput): Promise<RecipeOverviewDto> {
    const item = await this.prisma.db.menuItem.findFirst({
      where: { id: menuItemId, archivedAt: null },
      include: { variants: { where: { archivedAt: null } } },
    });
    if (!item) throw new NotFoundException('Menu item not found');
    const known = new Set(item.variants.map((v) => v.id));
    if (input.variants.some((v) => !known.has(v.variantId))) {
      throw new BadRequestException('Unknown size for this item');
    }
    const tenantId = requestContext.require().tenantId!;
    const own = await this.toBase(input.lines);
    const sizes = await Promise.all(
      input.variants.map(async (v) => ({ id: v.variantId, lines: await this.toBase(v.lines) })),
    );
    await this.prisma.transaction(async (tx) => {
      await tx.recipeLine.deleteMany({
        where: { OR: [{ menuItemId }, { variantId: { in: [...known] } }] },
      });
      await tx.recipeLine.createMany({
        data: [
          ...own.map((l) => ({
            tenantId,
            menuItemId,
            ingredientId: l.ingredientId,
            quantity: l.base,
          })),
          ...sizes.flatMap((size) =>
            size.lines.map((l) => ({
              tenantId,
              variantId: size.id,
              ingredientId: l.ingredientId,
              quantity: l.base,
            })),
          ),
        ],
      });
      await this.audit.record(
        {
          action: 'recipe.update',
          entity: 'menu_item',
          entityId: menuItemId,
          after: { name: item.name, ...input },
        },
        tx,
      );
    });
    await this.stock.recipesChanged();
    return this.recipes();
  }

  async setModifierRecipe(
    modifierId: string,
    input: ModifierRecipeInput,
  ): Promise<RecipeOverviewDto> {
    const modifier = await this.prisma.db.modifier.findFirst({
      where: { id: modifierId, archivedAt: null },
    });
    if (!modifier) throw new NotFoundException('Add-on not found');
    const lines = await this.toBase(input.lines);
    const replaced = lines.flatMap((l) => (l.replacesIngredientId ? [l.replacesIngredientId] : []));
    const found = await this.prisma.db.ingredient.findMany({
      where: { id: { in: replaced }, archivedAt: null },
    });
    for (const line of lines) {
      if (!line.replacesIngredientId) continue;
      const other = found.find((i) => i.id === line.replacesIngredientId);
      if (!other) throw new BadRequestException('Unknown ingredient');
      if (other.unit !== line.ingredient.unit) {
        throw new BadRequestException(
          `${line.ingredient.name} can’t replace ${other.name}: one is kept in ${UNIT_LABELS[line.ingredient.unit]}, the other in ${UNIT_LABELS[other.unit]}`,
        );
      }
    }
    const tenantId = requestContext.require().tenantId!;
    await this.prisma.transaction(async (tx) => {
      await tx.recipeLine.deleteMany({ where: { modifierId } });
      await tx.recipeLine.createMany({
        data: lines.map((l) => ({
          tenantId,
          modifierId,
          ingredientId: l.ingredientId,
          quantity: l.replacesIngredientId ? 0 : l.base,
          replacesIngredientId: l.replacesIngredientId,
        })),
      });
      await this.audit.record(
        {
          action: 'recipe.update',
          entity: 'modifier',
          entityId: modifierId,
          after: { name: modifier.name, ...input },
        },
        tx,
      );
    });
    await this.stock.recipesChanged();
    return this.recipes();
  }

  // --- Suppliers ---

  async suppliers(): Promise<SupplierDto[]> {
    const rows = await this.prisma.db.supplier.findMany({
      where: { archivedAt: null },
      orderBy: { name: 'asc' },
    });
    return rows.map(toSupplierDto);
  }

  async saveSupplier(id: string | null, input: SupplierInput): Promise<SupplierDto> {
    const tenantId = requestContext.require().tenantId!;
    if (id && !(await this.prisma.db.supplier.findFirst({ where: { id, archivedAt: null } }))) {
      throw new NotFoundException('Supplier not found');
    }
    const row = await conflictOnDuplicate(
      () =>
        id
          ? this.prisma.db.supplier.update({ where: { id }, data: input })
          : this.prisma.db.supplier.create({ data: { tenantId, ...input } }),
      DUPLICATE_SUPPLIER,
    );
    await this.record(
      id ? 'supplier.update' : 'supplier.create',
      'supplier',
      row.id,
      undefined,
      input,
    );
    return toSupplierDto(row);
  }

  async archiveSupplier(id: string): Promise<void> {
    const { count } = await this.prisma.db.supplier.updateMany({
      where: { id, archivedAt: null },
      data: { archivedAt: new Date() },
    });
    if (!count) throw new NotFoundException('Supplier not found');
    await this.record('supplier.archive', 'supplier', id, undefined, undefined);
  }

  private record(
    action: string,
    entity: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    return this.audit.record({ action, entity, entityId, before, after });
  }
}

/** The outlet this request works in */
export function currentOutlet(): string {
  const ctx = requestContext.require();
  const outletId = ctx.lockedOutletId ?? ctx.outletId;
  if (!outletId) throw new BadRequestException('Choose an outlet (X-Outlet-Id)');
  return outletId;
}
