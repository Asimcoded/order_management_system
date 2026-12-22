/** Response shapes shared by the API and the dashboard. Dates are ISO strings. */
import type { PermissionScope, PlanFeature } from './permissions';

export type HostKind = 'tenant' | 'platform' | 'root';
export type GstRegistrationType = 'REGULAR' | 'COMPOSITION' | 'UNREGISTERED';
export type UserStatus = 'INVITED' | 'ACTIVE' | 'DEACTIVATED';

/** GET /context — what this hostname is, before anyone signs in. */
export interface HostContextDto {
  hostKind: HostKind;
  tenant: { slug: string; name: string; logoUrl: string | null } | null;
}

export interface OutletSummaryDto {
  id: string;
  name: string;
  slug: string;
  city: string;
}

/** POST /auth/login, /auth/pin-login, /auth/refresh */
export interface AuthTokenDto {
  accessToken: string;
  /** Seconds until the access token expires */
  expiresIn: number;
}

/** GET /auth/me */
export interface MeDto {
  user: { id: string; name: string; email: string | null; isPlatform: boolean };
  tenant: { id: string; slug: string; name: string; planFeatures: PlanFeature[] } | null;
  /** Outlets the user has any role in (all outlets if they have an all-outlet role) */
  outlets: OutletSummaryDto[];
  /** Outlet the current session is locked to (PIN sessions), otherwise null */
  lockedOutletId: string | null;
  /** Effective permissions for the outlet in X-Outlet-Id (or all-outlet roles if none) */
  permissions: string[];
  isOwner: boolean;
}

export interface PermissionDto {
  id: string;
  key: string;
  module: string;
  scope: PermissionScope;
  feature: string;
  label: string;
  description: string;
  isSystem: boolean;
  isActive: boolean;
}

export interface RoleDto {
  id: string;
  code: string | null;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
  /** Largest bill discount without a manager (basis points); null = no limit */
  maxDiscountBp: number | null;
  userCount: number;
}

export interface UserRoleDto {
  roleId: string;
  roleName: string;
  outletId: string | null;
  outletName: string | null;
}

export interface UserDto {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: UserStatus;
  hasPassword: boolean;
  hasPin: boolean;
  pinLocked: boolean;
  lastLoginAt: string | null;
  roles: UserRoleDto[];
}

export interface OutletDto {
  id: string;
  name: string;
  slug: string;
  legalName: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  stateCode: string;
  pincode: string;
  phone: string | null;
  gstin: string | null;
  gstRegistrationType: GstRegistrationType;
  fssaiNo: string | null;
  pricesIncludeTax: boolean;
  invoicePrefix: string;
  serviceChargeEnabled: boolean;
  serviceChargeBp: number;
  acceptsOnlineOrders: boolean;
  acceptsTableOrders: boolean;
  autoAcceptOnline: boolean;
  openingHours: Partial<
    Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', { open: string; close: string }[]>
  >;
  isActive: boolean;
}

export interface PosDeviceDto {
  id: string;
  name: string;
  /** Register code (T1, T2 …), printed in offline bill numbers */
  code: string;
  outletId: string;
  outletName: string;
  lastSeenAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface PinUserDto {
  id: string;
  name: string;
  locked: boolean;
}

export interface AuditLogDto {
  id: string;
  action: string;
  entity: string;
  entityId: string | null;
  userId: string | null;
  userName: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  createdAt: string;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PlanDto {
  id: string;
  code: string;
  name: string;
  isInternal: boolean;
  features: PlanFeature[];
  tenantCount: number;
}

export interface TenantSummaryDto {
  id: string;
  slug: string;
  name: string;
  status: 'TRIAL' | 'ACTIVE' | 'SUSPENDED';
  planCode: string;
  outletCount: number;
  userCount: number;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Menu (Phase 2)
// ---------------------------------------------------------------------------

export interface MenuImageDto {
  thumb: string;
  large: string;
}

export interface TaxClassDto {
  id: string;
  name: string;
  rateBp: number;
  sacHsnCode: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface CategoryDto {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isActive: boolean;
  availableDays: string[];
  availableFrom: string | null;
  availableTo: string | null;
  itemCount: number;
  archivedAt: string | null;
}

export interface VariantDto {
  id: string;
  name: string;
  priceDeltaPaise: number;
  isAvailable: boolean;
}

export interface OutletOverrideDto {
  outletId: string;
  pricePaise: number | null;
  isAvailable: boolean | null;
  /** Sold although stock says it can't be made, until it can again (a manager's choice) */
  ignoreStock: boolean;
}

/** Dashboard view of an item, including internal fields (cost, tax class) */
export interface MenuItemDto {
  id: string;
  categoryId: string;
  name: string;
  description: string | null;
  image: MenuImageDto | null;
  pricePaise: number;
  costPaise: number | null;
  taxClassId: string;
  dietType: 'VEG' | 'EGG' | 'NON_VEG';
  tags: string[];
  allergens: string[];
  channels: ('POS' | 'ONLINE' | 'TABLE')[];
  isAvailable: boolean;
  availableDays: string[];
  availableFrom: string | null;
  availableTo: string | null;
  sortOrder: number;
  variants: VariantDto[];
  modifierGroupIds: string[];
  overrides: OutletOverrideDto[];
  /** Outlets where the ingredients on hand don't make one portion (auto-86) */
  stockOutOutletIds: string[];
  archivedAt: string | null;
}

export interface ModifierDto {
  id: string;
  name: string;
  pricePaise: number;
  isAvailable: boolean;
}

export interface ModifierGroupDto {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  modifiers: ModifierDto[];
  itemCount: number;
}

export interface UploadTicketDto {
  /** PUT the file here with the given headers, then attach `key` to the item */
  uploadUrl: string;
  key: string;
  headers: Record<string, string>;
  expiresAt: string;
}

/** Customer-facing menu: no cost, tax class or other internal fields (TC-MENU-07) */
export interface PublicMenuItemDto {
  id: string;
  name: string;
  description: string | null;
  image: MenuImageDto | null;
  dietType: 'VEG' | 'EGG' | 'NON_VEG';
  tags: string[];
  allergens: string[];
  /** This outlet's price */
  pricePaise: number;
  variants: { id: string; name: string; pricePaise: number; isAvailable: boolean }[];
  modifierGroups: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    modifiers: ModifierDto[];
  }[];
  /** Sold out (switched off) right now */
  soldOut: boolean;
  /** Inside its time window right now */
  availableNow: boolean;
  /** e.g. "07:00–11:00 · mon, tue" */
  schedule: string | null;
}

export interface PublicMenuDto {
  outlet: {
    name: string;
    slug: string;
    city: string;
    pricesIncludeTax: boolean;
    fssaiNo: string | null;
    acceptsOnlineOrders: boolean;
    acceptsTableOrders: boolean;
    /** The café's payment gateway is connected */
    onlinePayments: boolean;
    /** Within its opening hours now */
    open: boolean;
    /** "tomorrow at 8:00 am", when closed */
    opensAt: string | null;
  };
  channel: 'POS' | 'ONLINE' | 'TABLE';
  categories: {
    id: string;
    name: string;
    description: string | null;
    availableNow: boolean;
    schedule: string | null;
    items: PublicMenuItemDto[];
  }[];
  generatedAt: string;
}

/** A checked, priced order line (what an order item snapshots) */
export interface PricedLineDto {
  menuItemId: string;
  variantId: string | null;
  /** "Latte (Medium)" */
  name: string;
  modifiers: { id: string; name: string; pricePaise: number }[];
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  taxRateBp: number;
  sacHsnCode: string;
  pricesIncludeTax: boolean;
}

export interface DiningTableDto {
  id: string;
  outletId: string;
  name: string;
  code: string;
  seats: number | null;
  isActive: boolean;
  /** Address printed in the QR code */
  url: string;
}
