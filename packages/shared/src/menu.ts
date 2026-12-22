import { z } from 'zod';
import { toIstParts } from './time';

/** Menu rules shared by the API, dashboard, POS and website (PROJECT_PLAN §6, TASKS P2). */

export const DIET_TYPES = ['VEG', 'EGG', 'NON_VEG'] as const;
export type DietType = (typeof DIET_TYPES)[number];
export const DIET_LABELS: Record<DietType, string> = { VEG: 'Veg', EGG: 'Egg', NON_VEG: 'Non-veg' };

export const MENU_CHANNELS = ['POS', 'ONLINE', 'TABLE'] as const;
export type MenuChannel = (typeof MENU_CHANNELS)[number];
export const CHANNEL_LABELS: Record<MenuChannel, string> = {
  POS: 'Counter (POS)',
  ONLINE: 'Online orders',
  TABLE: 'Table QR',
};

/** The 14 allergens most menus list (FSSAI labelling + common practice). */
export const ALLERGENS = [
  'gluten',
  'milk',
  'egg',
  'peanuts',
  'tree nuts',
  'soy',
  'sesame',
  'mustard',
  'fish',
  'shellfish',
  'celery',
  'sulphites',
  'lupin',
  'molluscs',
] as const;

export const MENU_WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
export type MenuWeekday = (typeof MENU_WEEKDAYS)[number];

/** Images: what may be uploaded, and the sizes stored (TASKS P2-03, TC-MENU-04). */
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** GST rates in basis points (500 = 5%). Restaurant service is 5% (SAC 996331). */
export const GST_RATES_BP: readonly number[] = [0, 25, 300, 500, 1200, 1800, 2800, 4000];

/** Tax classes every new café starts with (owners can add more). */
export const DEFAULT_TAX_CLASSES = [
  { name: 'GST 5% (restaurant service)', rateBp: 500, sacHsnCode: '996331', isDefault: true },
  { name: 'Exempt', rateBp: 0, sacHsnCode: '996331', isDefault: false },
] as const;

/** Highest price accepted anywhere on the menu: ₹1,00,000 */
export const MAX_PRICE_PAISE = 1_00_000_00;

export interface MenuSchedule {
  /** Empty = every day */
  availableDays: readonly string[];
  /** HH:MM IST; both set or both empty. A window may cross midnight (22:00–02:00). */
  availableFrom: string | null;
  availableTo: string | null;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Is `at` inside the schedule (IST)? A window that crosses midnight belongs to the day it starts. */
export function isWithinSchedule(schedule: MenuSchedule, at: Date): boolean {
  const { hour, minute, dayOfWeek } = toIstParts(at);
  const now = hour * 60 + minute;
  const days = schedule.availableDays;
  const dayAllowed = (offset: number) =>
    days.length === 0 || days.includes(MENU_WEEKDAYS[(dayOfWeek + 7 + offset) % 7]!);

  if (!schedule.availableFrom || !schedule.availableTo) return dayAllowed(0);
  const from = minutes(schedule.availableFrom);
  const to = minutes(schedule.availableTo);
  if (from === to) return dayAllowed(0);
  if (from < to) return dayAllowed(0) && now >= from && now < to;
  // Crosses midnight: evening part belongs to today, early-morning part to yesterday
  return (now >= from && dayAllowed(0)) || (now < to && dayAllowed(-1));
}

export function describeSchedule(schedule: MenuSchedule): string | null {
  const parts: string[] = [];
  if (schedule.availableFrom && schedule.availableTo) {
    parts.push(`${schedule.availableFrom}–${schedule.availableTo}`);
  }
  if (schedule.availableDays.length) {
    parts.push(MENU_WEEKDAYS.filter((d) => schedule.availableDays.includes(d)).join(', '));
  }
  return parts.length ? parts.join(' · ') : null;
}

// ---------------------------------------------------------------------------
// Input schemas
// ---------------------------------------------------------------------------

const name = (max: number) => z.string().trim().min(1, 'Required').max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable()
    .optional();
const paise = z.number().int('Whole paise only').min(0).max(MAX_PRICE_PAISE);
const timeOfDay = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');

/** Base field rules without defaults, so partial updates never reset what they leave out. */
const scheduleBase = {
  availableDays: z
    .array(z.enum(MENU_WEEKDAYS))
    .max(7)
    .transform((days) => MENU_WEEKDAYS.filter((d) => days.includes(d))),
  availableFrom: timeOfDay.nullable(),
  availableTo: timeOfDay.nullable(),
};
const scheduleDefaults = {
  availableDays: scheduleBase.availableDays.default([]),
  availableFrom: scheduleBase.availableFrom.default(null),
  availableTo: scheduleBase.availableTo.default(null),
};

function checkSchedule(
  value: { availableFrom?: string | null; availableTo?: string | null },
  ctx: z.RefinementCtx,
) {
  if (value.availableFrom === undefined && value.availableTo === undefined) return;
  if (!value.availableFrom !== !value.availableTo) {
    ctx.addIssue({
      code: 'custom',
      path: [value.availableFrom ? 'availableTo' : 'availableFrom'],
      message: 'Set both the start and end time, or neither',
    });
  }
}

const categoryBase = {
  name: name(60),
  description: optionalText(200),
  isActive: z.boolean(),
  ...scheduleBase,
};
export const categorySchema = z
  .object({ ...categoryBase, isActive: categoryBase.isActive.default(true), ...scheduleDefaults })
  .superRefine(checkSchedule);
export type CategoryInput = z.infer<typeof categorySchema>;
export const updateCategorySchema = z.object(categoryBase).partial().superRefine(checkSchedule);
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;

export const variantSchema = z.object({
  /** Existing variant to keep; omit for a new one */
  id: z.uuid().optional(),
  name: name(30),
  priceDeltaPaise: z.number().int().min(-MAX_PRICE_PAISE).max(MAX_PRICE_PAISE).default(0),
  isAvailable: z.boolean().default(true),
});
export type VariantInput = z.infer<typeof variantSchema>;

const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) =>
  new Set(items.map((i) => key(i).toLowerCase())).size === items.length;

const itemBase = {
  categoryId: z.uuid(),
  name: name(80),
  description: optionalText(500),
  pricePaise: paise,
  costPaise: paise.nullable().optional(),
  taxClassId: z.uuid(),
  dietType: z.enum(DIET_TYPES),
  tags: z
    .array(z.string().trim().toLowerCase().min(1).max(30))
    .max(10)
    .transform((tags) => [...new Set(tags)]),
  allergens: z
    .array(z.enum(ALLERGENS))
    .max(ALLERGENS.length)
    .transform((a) => [...new Set(a)]),
  channels: z
    .array(z.enum(MENU_CHANNELS))
    .min(1, 'Choose at least one place to sell it')
    .transform((c) => MENU_CHANNELS.filter((ch) => c.includes(ch))),
  ...scheduleBase,
  variants: z
    .array(variantSchema)
    .max(10)
    .refine((v) => uniqueBy(v, (x) => x.name), 'Each size needs a different name'),
  modifierGroupIds: z
    .array(z.uuid())
    .max(10)
    .refine((ids) => new Set(ids).size === ids.length, 'A group is listed twice'),
};

/** Checks what the input itself contains; the API re-checks prices against the stored item. */
export function checkItemPrices(
  value: { pricePaise?: number; variants?: { priceDeltaPaise: number }[] },
  ctx: z.RefinementCtx,
) {
  if (value.pricePaise === undefined || !value.variants) return;
  value.variants.forEach((v, i) => {
    if (value.pricePaise! + v.priceDeltaPaise < 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['variants', i, 'priceDeltaPaise'],
        message: 'This size would cost less than ₹0',
      });
    }
  });
}

export const menuItemSchema = z
  .object({
    ...itemBase,
    dietType: itemBase.dietType.default('VEG'),
    tags: itemBase.tags.default([]),
    allergens: itemBase.allergens.default([]),
    channels: itemBase.channels.default([...MENU_CHANNELS]),
    ...scheduleDefaults,
    variants: itemBase.variants.default([]),
    modifierGroupIds: itemBase.modifierGroupIds.default([]),
  })
  .superRefine((v, ctx) => {
    checkSchedule(v, ctx);
    checkItemPrices(v, ctx);
  });
export type MenuItemInput = z.infer<typeof menuItemSchema>;
export const updateMenuItemSchema = z
  .object(itemBase)
  .partial()
  .superRefine((v, ctx) => {
    checkSchedule(v, ctx);
    checkItemPrices(v, ctx);
  });
export type UpdateMenuItemInput = z.infer<typeof updateMenuItemSchema>;

export const modifierSchema = z.object({
  id: z.uuid().optional(),
  name: name(40),
  pricePaise: paise.default(0),
  isAvailable: z.boolean().default(true),
});

export const modifierGroupSchema = z
  .object({
    name: name(40),
    minSelect: z.number().int().min(0).max(10).default(0),
    maxSelect: z.number().int().min(1).max(20).default(1),
    modifiers: z
      .array(modifierSchema)
      .min(1, 'Add at least one option')
      .max(30)
      .refine((m) => uniqueBy(m, (x) => x.name), 'Each option needs a different name'),
  })
  .superRefine((g, ctx) => {
    if (g.minSelect > g.maxSelect) {
      ctx.addIssue({ code: 'custom', path: ['minSelect'], message: 'Minimum is above maximum' });
    }
    if (g.minSelect > g.modifiers.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['minSelect'],
        message: 'Minimum is more than the number of options',
      });
    }
  });
export type ModifierGroupInput = z.infer<typeof modifierGroupSchema>;

export const reorderSchema = z.object({
  ids: z
    .array(z.uuid())
    .min(1)
    .max(500)
    .refine((ids) => new Set(ids).size === ids.length, 'An id is listed twice'),
});

/** Sold out / back on: for one outlet (outletId) or every outlet (outletId null). */
export const availabilitySchema = z.object({
  isAvailable: z.boolean(),
  outletId: z.uuid().nullable().default(null),
});
export type AvailabilityInput = z.infer<typeof availabilitySchema>;

export const bulkAvailabilitySchema = availabilitySchema.extend({
  itemIds: z.array(z.uuid()).min(1).max(500),
});

/** One outlet's own price / availability; null = same as the menu. */
export const outletOverrideSchema = z.object({
  pricePaise: paise.nullable(),
  isAvailable: z.boolean().nullable(),
});
export type OutletOverrideInput = z.infer<typeof outletOverrideSchema>;

export const taxClassSchema = z.object({
  name: name(60),
  rateBp: z
    .number()
    .int()
    .refine((r) => GST_RATES_BP.includes(r), 'Use a GST rate: 0, 0.25, 3, 5, 12, 18, 28 or 40%'),
  sacHsnCode: z.string().regex(/^[0-9]{4,8}$/, 'SAC/HSN code is 4–8 digits'),
  isDefault: z.boolean().default(false),
});
export type TaxClassInput = z.infer<typeof taxClassSchema>;
export const updateTaxClassSchema = z
  .object({
    name: taxClassSchema.shape.name,
    rateBp: taxClassSchema.shape.rateBp,
    sacHsnCode: taxClassSchema.shape.sacHsnCode,
    isDefault: z.boolean(),
    isActive: z.boolean(),
  })
  .partial();
export type UpdateTaxClassInput = z.infer<typeof updateTaxClassSchema>;

export const uploadRequestSchema = z.object({
  contentType: z.enum(IMAGE_CONTENT_TYPES, 'Use a JPG, PNG or WebP image'),
  size: z
    .number()
    .int()
    .min(1)
    .max(IMAGE_MAX_BYTES, `Images can be at most ${IMAGE_MAX_BYTES / 1024 / 1024} MB`),
});
export type UploadRequestInput = z.infer<typeof uploadRequestSchema>;

export const attachImageSchema = z.object({ uploadKey: z.string().min(1).max(200) });

/** A line someone wants to order, checked and priced by the API (TC-MENU-02, 05, 06). */
export const MAX_LINE_QUANTITY = 99;

export const cartLineSchema = z.object({
  menuItemId: z.uuid(),
  variantId: z.uuid().nullable().default(null),
  modifierIds: z
    .array(z.uuid())
    .max(30)
    .default([])
    .refine((ids) => new Set(ids).size === ids.length, 'An option is chosen twice'),
  quantity: z.number().int().min(1).max(MAX_LINE_QUANTITY).default(1),
});
export type CartLineInput = z.infer<typeof cartLineSchema>;

export const quoteSchema = z.object({
  outletId: z.uuid().optional(),
  channel: z.enum(MENU_CHANNELS).default('POS'),
  lines: z.array(cartLineSchema).min(1).max(100),
});

const tableBase = {
  name: name(20),
  seats: z.number().int().min(1).max(50).nullable(),
  isActive: z.boolean(),
};
export const tableSchema = z.object({
  ...tableBase,
  seats: tableBase.seats.default(null),
  isActive: tableBase.isActive.default(true),
});
export type TableInput = z.infer<typeof tableSchema>;
export const updateTableSchema = z.object(tableBase).partial();

/** "Add tables T1–T10" */
export const bulkTablesSchema = z
  .object({
    prefix: z.string().trim().max(10).default('T'),
    from: z.number().int().min(1).max(999),
    to: z.number().int().min(1).max(999),
    seats: z.number().int().min(1).max(50).nullable().default(null),
  })
  .refine((v) => v.to >= v.from && v.to - v.from < 100, 'Add up to 100 tables at a time');
