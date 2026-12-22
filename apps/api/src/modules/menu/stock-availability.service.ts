import { Injectable } from '@nestjs/common';
import { stockOut, type RecipeBook, type StockOnHand } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { MenuCacheService } from './menu-cache.service';

export interface OutletStock {
  book: RecipeBook;
  onHand: StockOnHand;
}

const NOTHING: StockOnHand = new Map();

/**
 * What the ingredients on hand allow (TASKS P6-06). Nothing is stored: sold-out by stock is worked
 * out from recipes (cached with the menu) and current levels, so it can never be out of date.
 */
@Injectable()
export class StockAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: MenuCacheService,
  ) {}

  /** All recipes; empty when the café's plan has no inventory. */
  book(): Promise<RecipeBook> {
    return this.cache.getOrLoad(requestContext.require().tenantId!, 'recipes', () => this.load());
  }

  async forOutlet(outletId: string): Promise<OutletStock> {
    const book = await this.book();
    if (!Object.keys(book.items).length) return { book, onHand: NOTHING };
    return { book, onHand: (await this.levels(outletId)).get(outletId) ?? NOTHING };
  }

  /** Item id → outlets where not one portion can be made */
  async outByItem(): Promise<Map<string, string[]>> {
    const book = await this.book();
    const result = new Map<string, string[]>();
    const itemIds = Object.keys(book.items);
    if (!itemIds.length) return result;
    for (const [outletId, onHand] of await this.levels()) {
      for (const id of itemIds) {
        if (stockOut(book, onHand, id).item) result.set(id, [...(result.get(id) ?? []), outletId]);
      }
    }
    return result;
  }

  private async levels(outletId?: string): Promise<Map<string, Map<string, number>>> {
    const rows = await this.prisma.db.stockLevel.findMany({
      where: { outletId, tracked: true },
      select: { outletId: true, ingredientId: true, quantity: true },
    });
    const byOutlet = new Map<string, Map<string, number>>();
    for (const row of rows) {
      if (!byOutlet.has(row.outletId)) byOutlet.set(row.outletId, new Map());
      byOutlet.get(row.outletId)!.set(row.ingredientId, Number(row.quantity));
    }
    return byOutlet;
  }

  private async load(): Promise<RecipeBook> {
    const db = this.prisma.db;
    const book: RecipeBook = { items: {}, variants: {}, modifiers: {} };
    const tenantId = requestContext.require().tenantId!;
    const inPlan = await db.planFeature.findFirst({
      where: { feature: 'inventory', plan: { tenants: { some: { id: tenantId } } } },
      select: { feature: true },
    });
    if (!inPlan) return book;

    const lines = await db.recipeLine.findMany();
    if (!lines.length) return book;
    const itemLines = new Map<string, { ingredientId: string; quantity: number }[]>();
    for (const line of lines) {
      const part = { ingredientId: line.ingredientId, quantity: Number(line.quantity) };
      if (line.menuItemId) {
        itemLines.set(line.menuItemId, [...(itemLines.get(line.menuItemId) ?? []), part]);
      } else if (line.variantId) {
        (book.variants[line.variantId] ??= []).push(part);
      } else {
        (book.modifiers[line.modifierId!] ??= []).push({
          ...part,
          replacesIngredientId: line.replacesIngredientId,
        });
      }
    }
    // Archived items too: a register that was offline may still have sold one
    const items = await db.menuItem.findMany({
      select: {
        id: true,
        name: true,
        variants: { where: { archivedAt: null }, select: { id: true } },
        modifierGroups: {
          where: { modifierGroup: { archivedAt: null } },
          select: {
            modifierGroup: {
              select: { modifiers: { where: { archivedAt: null }, select: { id: true } } },
            },
          },
        },
      },
    });
    for (const item of items) {
      const variantIds = item.variants.map((v) => v.id);
      const modifierIds = item.modifierGroups
        .flatMap((g) => g.modifierGroup.modifiers.map((m) => m.id))
        .filter((id) => book.modifiers[id]);
      const own = itemLines.get(item.id) ?? [];
      if (own.length || modifierIds.length || variantIds.some((id) => book.variants[id])) {
        book.items[item.id] = { name: item.name, lines: own, variantIds, modifierIds };
      }
    }
    return book;
  }
}
