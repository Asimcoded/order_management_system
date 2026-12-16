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
  openingHours: Partial<
    Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', { open: string; close: string }[]>
  >;
  isActive: boolean;
}

export interface PosDeviceDto {
  id: string;
  name: string;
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
