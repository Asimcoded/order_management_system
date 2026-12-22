import { z } from 'zod';
import { GSTIN_PROBLEM_MESSAGES, gstinProblem } from './gst';
import { MAX_PRICE_PAISE } from './menu';
import { phoneSchema } from './schemas';

/**
 * Inventory and live stock rules shared by the API and dashboard (PROJECT_PLAN §7.5, TASKS P6).
 * Quantities are stored in a base unit (g, ml or pieces) with at most 3 decimals.
 */

// ---------------------------------------------------------------------------
// Units (TASKS P6-02)
// ---------------------------------------------------------------------------

export const BASE_UNITS = ['G', 'ML', 'PCS'] as const;
export type BaseUnit = (typeof BASE_UNITS)[number];
export const UNITS = ['KG', 'G', 'L', 'ML', 'PCS'] as const;
export type Unit = (typeof UNITS)[number];

const UNIT_INFO: Record<Unit, { base: BaseUnit; factor: number; label: string }> = {
  KG: { base: 'G', factor: 1000, label: 'kg' },
  G: { base: 'G', factor: 1, label: 'g' },
  L: { base: 'ML', factor: 1000, label: 'l' },
  ML: { base: 'ML', factor: 1, label: 'ml' },
  PCS: { base: 'PCS', factor: 1, label: 'pcs' },
};
export const UNIT_LABELS = Object.fromEntries(UNITS.map((u) => [u, UNIT_INFO[u].label])) as Record<
  Unit,
  string
>;

/** Units an ingredient can be entered in, biggest first: G → kg, g */
export const unitsFor = (base: BaseUnit): Unit[] => UNITS.filter((u) => UNIT_INFO[u].base === base);
export const baseUnitOf = (unit: Unit): BaseUnit => UNIT_INFO[unit].base;
export const unitFactor = (unit: Unit): number => UNIT_INFO[unit].factor;

/** Keeps floating-point dust out: quantities have at most 3 decimals */
export const roundQuantity = (value: number): number => Math.round(value * 1000) / 1000 || 0;

/** 0.2 l → 200 (ml) (TC-STK-01) */
export const toBaseQuantity = (quantity: number, unit: Unit): number =>
  roundQuantity(quantity * UNIT_INFO[unit].factor);

/** The unit people would use for this amount: 1200 g → kg, 200 ml → ml */
export function displayUnit(quantity: number, base: BaseUnit): Unit {
  return Math.abs(quantity) >= 1000 ? unitsFor(base)[0]! : base;
}

/** 1200 G → "1.2 kg" */
export function formatQuantity(quantity: number, base: BaseUnit): string {
  const unit = displayUnit(quantity, base);
  const value = roundQuantity(quantity / UNIT_INFO[unit].factor);
  return `${value.toLocaleString('en-IN', { maximumFractionDigits: 3 })} ${UNIT_INFO[unit].label}`;
}

// ---------------------------------------------------------------------------
// Recipes (TASKS P6-03, P6-04, P6-06)
// ---------------------------------------------------------------------------

export interface RecipePart {
  ingredientId: string;
  /** In the ingredient's base unit */
  quantity: number;
}
export interface ModifierRecipePart extends RecipePart {
  /** Oat milk replaces milk: it uses as much as the item would have used of this ingredient */
  replacesIngredientId: string | null;
}

/** Every recipe of a café. Items without any recipe are left out. */
export interface RecipeBook {
  items: Record<
    string,
    { name: string; lines: RecipePart[]; variantIds: string[]; modifierIds: string[] }
  >;
  /** A size's line takes the place of the item's line for the same ingredient (0 = not used) */
  variants: Record<string, RecipePart[]>;
  modifiers: Record<string, ModifierRecipePart[]>;
}

export interface PortionOf {
  menuItemId: string;
  variantId?: string | null;
  modifierIds?: readonly string[];
}

/** What one portion uses, per ingredient (TC-STK-02, TC-STK-05). */
export function portion(book: RecipeBook, line: PortionOf): Map<string, number> {
  const uses = new Map<string, number>();
  for (const part of book.items[line.menuItemId]?.lines ?? []) {
    uses.set(part.ingredientId, part.quantity);
  }
  for (const part of (line.variantId && book.variants[line.variantId]) || []) {
    uses.set(part.ingredientId, part.quantity);
  }
  const extras = (line.modifierIds ?? []).flatMap((id) => book.modifiers[id] ?? []);
  const add = (id: string, quantity: number) =>
    uses.set(id, roundQuantity((uses.get(id) ?? 0) + quantity));
  // Additions first, so a swap (decaf) also covers the extra shot
  for (const extra of extras) {
    if (!extra.replacesIngredientId) add(extra.ingredientId, extra.quantity);
  }
  for (const extra of extras) {
    const replaced = extra.replacesIngredientId && uses.get(extra.replacesIngredientId);
    if (!replaced) continue;
    uses.delete(extra.replacesIngredientId!);
    add(extra.ingredientId, replaced);
  }
  for (const [id, quantity] of uses) if (quantity <= 0) uses.delete(id);
  return uses;
}

/** What a whole order uses, per ingredient */
export function usageOf(
  book: RecipeBook,
  lines: readonly (PortionOf & { quantity: number })[],
): Map<string, number> {
  const total = new Map<string, number>();
  for (const line of lines) {
    for (const [id, quantity] of portion(book, line)) {
      total.set(id, roundQuantity((total.get(id) ?? 0) + quantity * line.quantity));
    }
  }
  return total;
}

/** Quantity on hand per ingredient. Ingredients never counted at the outlet are left out. */
export type StockOnHand = ReadonlyMap<string, number>;

/** Ingredients whose stock isn't recorded don't hold anything back */
export const covers = (stock: StockOnHand, uses: ReadonlyMap<string, number>): boolean =>
  [...uses].every(([id, quantity]) => (stock.get(id) ?? Infinity) >= quantity);

export interface StockOut {
  /** Not one portion can be made */
  item: boolean;
  variants: string[];
  modifiers: string[];
}

/** Which parts of an item can't be made with what is on hand (auto-86, TC-STK-07). */
export function stockOut(book: RecipeBook, stock: StockOnHand, menuItemId: string): StockOut {
  const item = book.items[menuItemId];
  if (!item) return { item: false, variants: [], modifiers: [] };
  const can = (variantId: string | null, modifierIds: string[] = []) =>
    covers(stock, portion(book, { menuItemId, variantId, modifierIds }));
  const sizes: (string | null)[] = item.variantIds.length ? item.variantIds : [null];
  const makeable = sizes.filter((size) => can(size));
  if (!makeable.length) return { item: true, variants: item.variantIds, modifiers: [] };
  return {
    item: false,
    variants: item.variantIds.filter((id) => !makeable.includes(id)),
    modifiers: item.modifierIds.filter((id) => !makeable.some((size) => can(size, [id]))),
  };
}

/** Cost of one portion in paise, from the ingredients' average cost */
export function portionCostPaise(
  uses: ReadonlyMap<string, number>,
  costOf: (ingredientId: string) => number,
): number {
  let cost = 0;
  for (const [id, quantity] of uses) cost += quantity * costOf(id);
  return Math.round(cost);
}

/**
 * New average cost after a delivery (TC-STK-09). Stock at or below zero has no value left, so
 * the delivery's price takes over.
 */
export function weightedAverageCost(
  onHand: number,
  costPaise: number,
  received: number,
  receivedCostPaise: number,
): number {
  const before = Math.max(onHand, 0);
  if (before + received <= 0) return costPaise;
  const average = (before * costPaise + received * receivedCostPaise) / (before + received);
  return Math.round(average * 10_000) / 10_000;
}

export type StockStatus = 'OK' | 'LOW' | 'OUT' | 'NOT_COUNTED';
export function stockStatus(level: {
  tracked: boolean;
  quantity: number;
  reorderLevel: number;
}): StockStatus {
  if (!level.tracked) return 'NOT_COUNTED';
  if (level.quantity <= 0) return 'OUT';
  return level.quantity <= level.reorderLevel ? 'LOW' : 'OK';
}

// ---------------------------------------------------------------------------
// Movements, purchase orders, transfers
// ---------------------------------------------------------------------------

export const STOCK_REASONS = [
  'OPENING',
  'SALE',
  'RETURN',
  'PURCHASE',
  'WASTAGE',
  'ADJUSTMENT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
] as const;
export type StockReason = (typeof STOCK_REASONS)[number];
export const STOCK_REASON_LABELS: Record<StockReason, string> = {
  OPENING: 'Opening stock',
  SALE: 'Sold',
  RETURN: 'Order cancelled',
  PURCHASE: 'Bought',
  WASTAGE: 'Wastage',
  ADJUSTMENT: 'Stock count',
  TRANSFER_OUT: 'Sent to another outlet',
  TRANSFER_IN: 'Received from another outlet',
};

export const PO_STATUSES = [
  'DRAFT',
  'SENT',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED',
] as const;
export type PurchaseOrderStatus = (typeof PO_STATUSES)[number];
export const PO_STATUS_LABELS: Record<PurchaseOrderStatus, string> = {
  DRAFT: 'Draft',
  SENT: 'Sent',
  PARTIALLY_RECEIVED: 'Partly received',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

export type TransferStatus = 'IN_TRANSIT' | 'RECEIVED' | 'CANCELLED';
export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  IN_TRANSIT: 'On the way',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

/** Socket.IO events of the outlet's stock room */
export const STOCK_EVENTS = {
  /** Levels moved: screens showing stock reload */
  changed: 'stock.changed',
  /** An ingredient fell to its reorder level (once until restocked) */
  low: 'stock.low',
  availability: 'menu_item.availability_changed',
} as const;
export interface LowStockEvent {
  outletId: string;
  ingredients: { id: string; name: string }[];
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const MAX_QUANTITY = 1_000_000;
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .default(null);
const required = (max: number) => z.string().trim().min(1, 'Required').max(max);
const quantity = z
  .number()
  .min(0, 'Can’t be negative')
  .max(MAX_QUANTITY, 'That is too much')
  .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, 'At most 3 decimals');
const positive = quantity.refine((v) => v > 0, 'Must be more than 0');
const paise = z.number().int('Whole paise only').min(0).max(MAX_PRICE_PAISE);
const unit = z.enum(UNITS);

const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) =>
  new Set(items.map(key)).size === items.length;
const linesOf = <T extends z.ZodType<{ ingredientId: string }>>(line: T, max = 300) =>
  z
    .array(line)
    .min(1, 'Add at least one ingredient')
    .max(max)
    .refine((lines) => uniqueBy(lines, (l) => l.ingredientId), 'Each ingredient only once');

export const ingredientSchema = z.object({
  name: required(60),
  /** Kept as it is after creation: every quantity is stored in it */
  unit: z.enum(BASE_UNITS),
  /** Warn at or below this much (base unit); 0 = never */
  reorderLevel: quantity.default(0),
});
export type IngredientInput = z.infer<typeof ingredientSchema>;
export const updateIngredientSchema = z
  .object({ name: required(60), reorderLevel: quantity })
  .partial();
export type UpdateIngredientInput = z.infer<typeof updateIngredientSchema>;

const recipeLine = z.object({ ingredientId: z.uuid(), quantity: positive, unit });
/** A size may say 0: this size doesn't use it */
const variantLine = z.object({ ingredientId: z.uuid(), quantity, unit });
const recipeLines = <T extends z.ZodType<{ ingredientId: string }>>(line: T) =>
  z
    .array(line)
    .max(40)
    .refine((lines) => uniqueBy(lines, (l) => l.ingredientId), 'Each ingredient only once');

export const itemRecipeSchema = z.object({
  lines: recipeLines(recipeLine),
  variants: z
    .array(z.object({ variantId: z.uuid(), lines: recipeLines(variantLine) }))
    .max(20)
    .default([]),
});
export type ItemRecipeInput = z.infer<typeof itemRecipeSchema>;

export const modifierRecipeSchema = z.object({
  lines: recipeLines(
    z
      .object({
        ingredientId: z.uuid(),
        quantity: quantity.default(0),
        unit,
        replacesIngredientId: z.uuid().nullable().default(null),
      })
      .refine((l) => l.replacesIngredientId !== null || l.quantity > 0, {
        path: ['quantity'],
        message: 'Must be more than 0',
      })
      .refine((l) => l.replacesIngredientId !== l.ingredientId, {
        path: ['replacesIngredientId'],
        message: 'An ingredient can’t replace itself',
      }),
  ),
});
export type ModifierRecipeInput = z.infer<typeof modifierRecipeSchema>;

export const supplierSchema = z.object({
  name: required(80),
  phone: phoneSchema.nullable().default(null),
  email: z
    .union([z.email('Enter a valid email'), z.literal('')])
    .nullable()
    .default(null)
    .transform((v) => v || null),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => v || null)
    .nullable()
    .default(null)
    .superRefine((v, ctx) => {
      const problem = v && gstinProblem(v);
      if (problem) ctx.addIssue({ code: 'custom', message: GSTIN_PROBLEM_MESSAGES[problem] });
    }),
  notes: text(300),
});
export type SupplierInput = z.infer<typeof supplierSchema>;

export const purchaseOrderSchema = z.object({
  supplierId: z.uuid(),
  notes: text(300),
  lines: linesOf(
    z.object({
      ingredientId: z.uuid(),
      quantity: positive,
      unit,
      /** Price of one `unit` */
      pricePaise: paise,
    }),
    100,
  ),
});
export type PurchaseOrderInput = z.infer<typeof purchaseOrderSchema>;

export const receiveOrderSchema = z.object({
  /** The order as the screen showed it: a double click never receives twice */
  version: z.number().int().min(0),
  /** Supplier's bill number */
  reference: text(40),
  lines: linesOf(
    z.object({
      ingredientId: z.uuid(),
      quantity: positive,
      unit,
      /** Price of one `unit` if it differs from the order */
      pricePaise: paise.optional(),
    }),
    100,
  ),
});
export type ReceiveOrderInput = z.infer<typeof receiveOrderSchema>;

/** Bought without a purchase order, e.g. milk from the shop next door */
export const stockInSchema = z.object({
  ingredientId: z.uuid(),
  quantity: positive,
  unit,
  /** What the whole amount cost */
  totalPaise: paise,
  note: text(120),
});
export type StockInInput = z.infer<typeof stockInSchema>;

export const WASTAGE_REASONS = [
  'Expired',
  'Spilled',
  'Damaged',
  'Made wrong',
  'Staff use',
] as const;
export const wastageSchema = z.object({
  ingredientId: z.uuid(),
  quantity: positive,
  unit,
  reason: required(120),
});
export type WastageInput = z.infer<typeof wastageSchema>;

const quantityLines = linesOf(z.object({ ingredientId: z.uuid(), quantity: positive, unit }));
export const stockCountSchema = z.object({
  notes: text(300),
  lines: linesOf(z.object({ ingredientId: z.uuid(), quantity, unit })),
});
export type StockCountInput = z.infer<typeof stockCountSchema>;

export const transferSchema = z.object({
  toOutletId: z.uuid(),
  notes: text(300),
  lines: quantityLines,
});
export type TransferInput = z.infer<typeof transferSchema>;
export const receiveTransferSchema = z.object({
  /** What really arrived; an ingredient that is left out arrived in full */
  lines: z
    .array(z.object({ ingredientId: z.uuid(), quantity, unit }))
    .max(300)
    .refine((lines) => uniqueBy(lines, (l) => l.ingredientId), 'Each ingredient only once')
    .default([]),
});
export type ReceiveTransferInput = z.infer<typeof receiveTransferSchema>;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
/** Business days in IST, both included */
export const stockReportSchema = z
  .object({ from: isoDate, to: isoDate })
  .refine((v) => v.from <= v.to, { path: ['to'], message: 'Ends before it starts' });
export type StockReportQuery = z.infer<typeof stockReportSchema>;

export const movementQuerySchema = z.object({
  ingredientId: z.uuid().optional(),
  reason: z.enum(STOCK_REASONS).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type MovementQuery = z.infer<typeof movementQuerySchema>;

// ---------------------------------------------------------------------------
// DTOs (quantities in base units)
// ---------------------------------------------------------------------------

export interface IngredientDto {
  id: string;
  name: string;
  unit: BaseUnit;
  reorderLevel: number;
  /** Average cost of one base unit in paise, 4 decimals */
  costPaise: number;
  archivedAt: string | null;
}

/** Everything the recipe screen needs, also for staff who can't open the menu */
export interface RecipeOverviewDto {
  book: RecipeBook;
  items: {
    id: string;
    name: string;
    category: string;
    pricePaise: number;
    variants: { id: string; name: string; priceDeltaPaise: number }[];
  }[];
  modifiers: { id: string; name: string; group: string }[];
}

export interface StockLevelDto {
  ingredientId: string;
  name: string;
  unit: BaseUnit;
  quantity: number;
  reorderLevel: number;
  /** Sold today (IST), cancelled orders taken off */
  usedToday: number;
  status: StockStatus;
}

export interface StockMovementDto {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: BaseUnit;
  change: number;
  balanceAfter: number;
  reason: StockReason;
  note: string | null;
  refType: string | null;
  refId: string | null;
  userName: string | null;
  createdAt: string;
}

export interface SupplierDto {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  notes: string | null;
}

export interface PurchaseOrderDto {
  id: string;
  /** PO-0007 */
  number: string;
  outletId: string;
  outletName: string;
  outletAddress: string;
  supplier: SupplierDto;
  status: PurchaseOrderStatus;
  version: number;
  notes: string | null;
  createdBy: string | null;
  createdAt: string;
  sentAt: string | null;
  totalPaise: number;
  lines: {
    ingredientId: string;
    name: string;
    /** Unit it was ordered in; quantities here are in it */
    unit: Unit;
    quantity: number;
    received: number;
    pricePaise: number;
    totalPaise: number;
  }[];
}

export interface StockCountDto {
  id: string;
  notes: string | null;
  userName: string | null;
  createdAt: string;
  lines: {
    ingredientId: string;
    name: string;
    unit: BaseUnit;
    expected: number;
    counted: number;
    /** counted − expected, valued at average cost */
    differencePaise: number;
  }[];
}

export interface StockTransferDto {
  id: string;
  status: TransferStatus;
  from: { id: string; name: string };
  to: { id: string; name: string };
  notes: string | null;
  sentBy: string | null;
  createdAt: string;
  receivedAt: string | null;
  lines: {
    ingredientId: string;
    name: string;
    unit: BaseUnit;
    quantity: number;
    received: number | null;
  }[];
}

export interface StockReportRowDto {
  ingredientId: string;
  name: string;
  unit: BaseUnit;
  /** On hand at the start, plus first counts in the period */
  opening: number;
  bought: number;
  /** By recipes: sold minus cancelled */
  used: number;
  wasted: number;
  /** Received minus sent */
  transferred: number;
  /** Stock counts minus what the system expected: negative = missing */
  difference: number;
  closing: number;
  costPaise: number;
  /** `difference` in money */
  differencePaise: number;
}
export interface StockReportDto {
  from: string;
  to: string;
  rows: StockReportRowDto[];
  usedPaise: number;
  wastedPaise: number;
  differencePaise: number;
}
