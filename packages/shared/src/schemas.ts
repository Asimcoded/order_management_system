/**
 * Request schemas shared by the API (validation) and the dashboard (forms),
 * so both always apply exactly the same rules.
 */
import { z } from 'zod';
import {
  FSSAI_PATTERN,
  GSTIN_PROBLEM_MESSAGES,
  INVOICE_PREFIX_MAX_LENGTH,
  INVOICE_PREFIX_PATTERN,
  PINCODE_PATTERN,
  gstinProblem,
  isGstStateCode,
} from './gst';
import { PLAN_FEATURES } from './permissions';
import { isValidTenantSlug } from './tenancy';

const trimmed = (max = 200) => z.string().trim().min(1, 'Required').max(max);
const optionalText = (max = 200) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v ? v : undefined))
    .optional();

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email'));

/** Indian mobile numbers, stored as +91XXXXXXXXXX. */
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^(\+91)?[6-9][0-9]{9}$/, 'Enter a 10-digit Indian mobile number'))
  .transform((v) => (v.startsWith('+91') ? v : `+91${v}`));

export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128, 'Use at most 128 characters');

export const pinSchema = z.string().regex(/^[0-9]{4,6}$/, 'PIN must be 4 to 6 digits');

export const uuidSchema = z.uuid();

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const loginSchema = z.object({
  email: emailSchema,
  // No length rules on login: never reveal password policy details to someone guessing.
  password: z.string().min(1, 'Required').max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const pinLoginSchema = z.object({ userId: uuidSchema, pin: pinSchema });
export type PinLoginInput = z.infer<typeof pinLoginSchema>;

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const setPasswordSchema = z.object({
  token: z.string().min(20).max(200),
  password: passwordSchema,
});
export type SetPasswordInput = z.infer<typeof setPasswordSchema>;

export const registerDeviceSchema = z.object({
  outletId: uuidSchema,
  name: trimmed(60),
});

// ---------------------------------------------------------------------------
// Roles & users
// ---------------------------------------------------------------------------

export const permissionKeySchema = z
  .string()
  .regex(/^[a-z_]+(\.[a-z_]+)+$/, 'Invalid permission key');

export const roleSchema = z.object({
  name: trimmed(60),
  description: optionalText(200),
  permissions: z.array(permissionKeySchema).max(500),
  /** Largest bill discount without a manager (basis points, 1000 = 10%); null = no limit */
  maxDiscountBp: z.number().int().min(0).max(10_000).nullable().optional(),
});
export type RoleInput = z.infer<typeof roleSchema>;
export const updateRoleSchema = roleSchema.partial();

export const roleAssignmentSchema = z.object({
  roleId: uuidSchema,
  /** null = every outlet */
  outletId: uuidSchema.nullable(),
});
export type RoleAssignment = z.infer<typeof roleAssignmentSchema>;

export const createUserSchema = z
  .object({
    name: trimmed(100),
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    pin: pinSchema.optional(),
    roles: z.array(roleAssignmentSchema).min(1, 'Give the user at least one role').max(50),
  })
  .refine((u) => u.email || u.pin, {
    message: 'Add an email (to sign in with a password) or a PIN (for the POS)',
    path: ['email'],
  });
export type CreateUserInput = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  name: trimmed(100).optional(),
  email: emailSchema.nullable().optional(),
  phone: phoneSchema.nullable().optional(),
});

export const setRolesSchema = z.object({
  roles: z.array(roleAssignmentSchema).min(1).max(50),
});

export const setPinSchema = z.object({ pin: pinSchema });

// ---------------------------------------------------------------------------
// Outlets (GST settings)
// ---------------------------------------------------------------------------

export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const timeOfDay = z.string().regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use HH:MM (24-hour)');

/** Up to 3 opening periods per day; a day that's missing or empty is closed. close < open = past midnight. */
export const openingHoursSchema = z.partialRecord(
  z.enum(WEEKDAYS),
  z.array(z.object({ open: timeOfDay, close: timeOfDay })).max(3),
);
export type OpeningHours = z.infer<typeof openingHoursSchema>;

const outletFields = {
  name: trimmed(80),
  legalName: trimmed(200),
  addressLine1: trimmed(200),
  addressLine2: optionalText(200),
  city: trimmed(80),
  stateCode: z.string().refine(isGstStateCode, 'Choose a state'),
  pincode: z.string().trim().regex(PINCODE_PATTERN, 'Enter a 6-digit PIN code'),
  phone: phoneSchema.optional(),
  gstRegistrationType: z.enum(['REGULAR', 'COMPOSITION', 'UNREGISTERED']),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => (v ? v : undefined))
    .optional(),
  fssaiNo: z
    .string()
    .trim()
    .regex(FSSAI_PATTERN, 'FSSAI number is 14 digits')
    .optional()
    .or(z.literal('').transform(() => undefined)),
  pricesIncludeTax: z.boolean(),
  invoicePrefix: z
    .string()
    .trim()
    .toUpperCase()
    .regex(
      INVOICE_PREFIX_PATTERN,
      `Use 1–${INVOICE_PREFIX_MAX_LENGTH} letters or digits, so invoice numbers stay within 16 characters`,
    ),
  serviceChargeEnabled: z.boolean().default(false),
  serviceChargeBp: z.number().int().min(0).max(2000).default(0),
  acceptsOnlineOrders: z.boolean().default(false),
  /** Customers order from the table's QR code */
  acceptsTableOrders: z.boolean().default(false),
  /** Website and table orders go straight to the kitchen, without someone accepting them */
  autoAcceptOnline: z.boolean().default(false),
  openingHours: openingHoursSchema.default({}),
};

type OutletShape = {
  gstRegistrationType?: 'REGULAR' | 'COMPOSITION' | 'UNREGISTERED';
  gstin?: string;
  stateCode?: string;
};

/** GSTIN rules that depend on several fields (TC-GST-13, TC-GST-14). */
function checkOutletGst(outlet: OutletShape, ctx: z.RefinementCtx): void {
  const registered = outlet.gstRegistrationType && outlet.gstRegistrationType !== 'UNREGISTERED';
  if (registered && !outlet.gstin) {
    ctx.addIssue({ code: 'custom', path: ['gstin'], message: 'GSTIN is required when registered' });
    return;
  }
  if (outlet.gstRegistrationType === 'UNREGISTERED' && outlet.gstin) {
    ctx.addIssue({
      code: 'custom',
      path: ['gstin'],
      message: 'Remove the GSTIN or change the registration type',
    });
    return;
  }
  if (!outlet.gstin) return;
  const problem = gstinProblem(outlet.gstin);
  if (problem) {
    ctx.addIssue({ code: 'custom', path: ['gstin'], message: GSTIN_PROBLEM_MESSAGES[problem] });
    return;
  }
  if (outlet.stateCode && outlet.gstin.slice(0, 2) !== outlet.stateCode) {
    ctx.addIssue({
      code: 'custom',
      path: ['gstin'],
      message: 'GSTIN belongs to a different state than the outlet address',
    });
  }
}

export const outletSchema = z.object(outletFields).superRefine(checkOutletGst);
export type OutletInput = z.infer<typeof outletSchema>;
export const updateOutletSchema = z.object(outletFields).partial().superRefine(checkOutletGst);

// ---------------------------------------------------------------------------
// Platform
// ---------------------------------------------------------------------------

export const tenantSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isValidTenantSlug, 'Use 3–30 lowercase letters, digits or hyphens (not a reserved name)');

export const createTenantSchema = z.object({
  name: trimmed(100),
  slug: tenantSlugSchema,
  planCode: trimmed(40),
  owner: z.object({ name: trimmed(100), email: emailSchema }),
  outlet: outletSchema,
});
export type CreateTenantInput = z.infer<typeof createTenantSchema>;

export const planFeaturesSchema = z.object({
  features: z
    .array(z.enum(PLAN_FEATURES))
    .refine((f) => f.includes('core'), 'Every plan includes core'),
});

export const updatePermissionSchema = z.object({
  label: trimmed(80).optional(),
  description: trimmed(300).optional(),
  isActive: z.boolean().optional(),
});

export const createCustomPermissionSchema = z.object({
  key: z
    .string()
    .regex(
      /^custom\.[a-z_]+(\.[a-z_]+)*$/,
      'Custom permission keys look like custom.module.action',
    ),
  module: trimmed(40),
  label: trimmed(80),
  description: trimmed(300),
  feature: z.enum(PLAN_FEATURES).default('core'),
});

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export const auditQuerySchema = z.object({
  entity: z.string().max(60).optional(),
  action: z.string().max(60).optional(),
  userId: uuidSchema.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
  cursor: uuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
