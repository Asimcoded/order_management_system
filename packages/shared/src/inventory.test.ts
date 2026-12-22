import { describe, expect, it } from 'vitest';
import {
  formatQuantity,
  itemRecipeSchema,
  modifierRecipeSchema,
  portion,
  portionCostPaise,
  stockOut,
  stockStatus,
  supplierSchema,
  toBaseQuantity,
  usageOf,
  weightedAverageCost,
  type RecipeBook,
} from './inventory';

const book: RecipeBook = {
  items: {
    latte: {
      name: 'Latte',
      lines: [
        { ingredientId: 'coffee', quantity: 18 },
        { ingredientId: 'milk', quantity: 200 },
      ],
      variantIds: ['S', 'L'],
      modifierIds: ['oat', 'shot', 'decaf'],
    },
  },
  variants: {
    L: [
      { ingredientId: 'milk', quantity: 300 },
      { ingredientId: 'cupL', quantity: 1 },
    ],
    S: [{ ingredientId: 'cupS', quantity: 1 }],
  },
  modifiers: {
    oat: [{ ingredientId: 'oatMilk', quantity: 0, replacesIngredientId: 'milk' }],
    shot: [{ ingredientId: 'coffee', quantity: 18, replacesIngredientId: null }],
    decaf: [{ ingredientId: 'decafCoffee', quantity: 0, replacesIngredientId: 'coffee' }],
  },
};
const uses = (variantId: string | null, ...modifierIds: string[]) =>
  Object.fromEntries(portion(book, { menuItemId: 'latte', variantId, modifierIds }));

describe('units (TC-STK-01)', () => {
  it('converts to the base unit without floating-point dust', () => {
    expect(toBaseQuantity(0.2, 'L')).toBe(200);
    expect(toBaseQuantity(1.005, 'KG')).toBe(1005);
    expect(toBaseQuantity(0.1 + 0.2, 'G')).toBe(0.3);
  });
  it('shows amounts the way people say them', () => {
    expect(formatQuantity(1200, 'G')).toBe('1.2 kg');
    expect(formatQuantity(200, 'ML')).toBe('200 ml');
    expect(formatQuantity(-1500, 'ML')).toBe('-1.5 l');
    expect(formatQuantity(1500, 'PCS')).toBe('1,500 pcs');
  });
});

describe('recipes', () => {
  it('lets a size take the place of the item’s amount', () => {
    expect(uses('S')).toEqual({ coffee: 18, milk: 200, cupS: 1 });
    expect(uses('L')).toEqual({ coffee: 18, milk: 300, cupL: 1 });
  });
  it('swaps an ingredient for as much of another (TC-STK-05)', () => {
    expect(uses('L', 'oat')).toEqual({ coffee: 18, oatMilk: 300, cupL: 1 });
  });
  it('swaps the extra shot too, in any order', () => {
    const expected = { decafCoffee: 36, milk: 200, cupS: 1 };
    expect(uses('S', 'decaf', 'shot')).toEqual(expected);
    expect(uses('S', 'shot', 'decaf')).toEqual(expected);
  });
  it('adds up an order, and ignores items without a recipe', () => {
    const total = usageOf(book, [
      { menuItemId: 'latte', variantId: 'S', quantity: 2 },
      { menuItemId: 'latte', variantId: 'L', modifierIds: ['oat'], quantity: 1 },
      { menuItemId: 'muffin', quantity: 5 },
    ]);
    expect(Object.fromEntries(total)).toEqual({
      coffee: 54,
      milk: 400,
      cupS: 2,
      oatMilk: 300,
      cupL: 1,
    });
  });
  it('costs a portion', () => {
    const cost = { coffee: 100, milk: 6, cupS: 250 } as Record<string, number>;
    expect(
      portionCostPaise(portion(book, { menuItemId: 'latte', variantId: 'S' }), (id) => cost[id]!),
    ).toBe(1800 + 1200 + 250);
  });
});

describe('sold out by stock (TC-STK-07)', () => {
  const out = (levels: Record<string, number>) =>
    stockOut(book, new Map(Object.entries(levels)), 'latte');
  it('ignores ingredients nobody has counted', () => {
    expect(out({})).toEqual({ item: false, variants: [], modifiers: [] });
  });
  it('drops the large size first, then the item', () => {
    expect(out({ milk: 300 })).toEqual({ item: false, variants: [], modifiers: [] });
    expect(out({ milk: 299 })).toEqual({ item: false, variants: ['L'], modifiers: [] });
    expect(out({ milk: 199 }).item).toBe(true);
  });
  it('drops an add-on that can’t be made with any size', () => {
    expect(out({ oatMilk: 200 }).modifiers).toEqual([]);
    expect(out({ oatMilk: 199 }).modifiers).toEqual(['oat']);
    expect(out({ coffee: 20 }).modifiers).toEqual(['shot']);
  });
});

describe('costs and levels', () => {
  it('averages by quantity, and starts afresh at zero (TC-STK-09)', () => {
    expect(weightedAverageCost(5000, 6, 5000, 8)).toBe(7);
    expect(weightedAverageCost(0, 6, 5000, 8)).toBe(8);
    expect(weightedAverageCost(-300, 6, 1000, 8)).toBe(8);
  });
  it('names the state of a level', () => {
    const at = (quantity: number, tracked = true) =>
      stockStatus({ tracked, quantity, reorderLevel: 100 });
    expect([at(101), at(100), at(0), at(-5), at(0, false)]).toEqual([
      'OK',
      'LOW',
      'OUT',
      'OUT',
      'NOT_COUNTED',
    ]);
  });
});

describe('requests', () => {
  const id = '01a2808d-c545-76cf-87f1-541e559b7091';
  const other = '01a2808d-c545-76cf-87f1-541e559b7092';
  const line = { ingredientId: id, quantity: 1, unit: 'G' };
  it('refuses the same ingredient twice, and zero except for a size', () => {
    expect(itemRecipeSchema.safeParse({ lines: [line, line] }).success).toBe(false);
    expect(itemRecipeSchema.safeParse({ lines: [{ ...line, quantity: 0 }] }).success).toBe(false);
    const size = { variantId: other, lines: [{ ...line, quantity: 0 }] };
    expect(itemRecipeSchema.safeParse({ lines: [], variants: [size] }).success).toBe(true);
  });
  it('needs an amount unless the add-on replaces something else', () => {
    const swap = { ...line, quantity: 0, replacesIngredientId: other };
    expect(modifierRecipeSchema.safeParse({ lines: [swap] }).success).toBe(true);
    expect(modifierRecipeSchema.safeParse({ lines: [{ ...line, quantity: 0 }] }).success).toBe(
      false,
    );
    expect(
      modifierRecipeSchema.safeParse({ lines: [{ ...swap, replacesIngredientId: id }] }).success,
    ).toBe(false);
  });
  it('checks a supplier’s GSTIN', () => {
    expect(supplierSchema.parse({ name: 'Milk Co', gstin: '' }).gstin).toBeNull();
    expect(supplierSchema.safeParse({ name: 'Milk Co', gstin: '29ABC' }).success).toBe(false);
  });
});
