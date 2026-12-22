import type { MeDto } from '@brewops/shared';

export interface NavItem {
  href: string;
  label: string;
  permission: string;
}

const CAFE_NAV: NavItem[] = [
  { href: '/home', label: 'Home', permission: 'dashboard.view' },
  { href: '/pos', label: 'POS', permission: 'pos.access' },
  { href: '/orders', label: 'Orders', permission: 'orders.view' },
  { href: '/kitchen', label: 'Kitchen', permission: 'kitchen.view' },
  { href: '/pickup', label: 'Pickup', permission: 'tracker.verify_pickup' },
  { href: '/board', label: 'Pickup board (TV)', permission: 'tracker.board_view' },
  { href: '/shifts', label: 'Shifts', permission: 'reports.staff' },
  { href: '/menu', label: 'Menu', permission: 'menu.view' },
  { href: '/stock', label: 'Stock', permission: 'stock.view_live' },
  { href: '/website', label: 'Website', permission: 'settings.view' },
  { href: '/users', label: 'Staff', permission: 'users.view' },
  { href: '/roles', label: 'Roles & permissions', permission: 'roles.view' },
  { href: '/settings/outlets', label: 'Outlets & GST', permission: 'settings.view' },
  { href: '/settings/tables', label: 'Tables & QR', permission: 'settings.view' },
  {
    href: '/settings/payments',
    label: 'Online payments',
    permission: 'settings.payment_gateway',
  },
  { href: '/settings/devices', label: 'POS devices', permission: 'devices.manage' },
  { href: '/audit', label: 'Audit log', permission: 'audit.view' },
];

const PLATFORM_NAV: NavItem[] = [
  { href: '/platform/cafes', label: 'Cafés', permission: 'platform.tenants.view' },
  { href: '/platform/plans', label: 'Plans', permission: 'platform.tenants.view' },
  {
    href: '/platform/permissions',
    label: 'Permission catalog',
    permission: 'platform.permissions.manage',
  },
  { href: '/roles', label: 'Team roles', permission: 'platform.users.manage' },
  { href: '/users', label: 'Team', permission: 'platform.users.manage' },
  { href: '/audit', label: 'Audit log', permission: 'platform.tenants.view' },
];

/** Navigation the user is allowed to see — links they can't use are never shown. */
export function navFor(me: MeDto): NavItem[] {
  const items = me.user.isPlatform ? PLATFORM_NAV : CAFE_NAV;
  return items.filter((item) => me.permissions.includes(item.permission));
}

/** Where to land after signing in: the first screen the user can use. */
export function homeFor(me: MeDto): string {
  return navFor(me)[0]?.href ?? '/no-access';
}

/** Full-screen pages (POS, kitchen display, pickup TV board): no sidebar, they have their own top bar */
export const FULL_SCREEN = ['/pos', '/kitchen', '/board'];

/** Pages shared by both levels need a different permission on each. */
export function realmPermission(
  me: MeDto | null,
  rule: { tenant: string; platform: string },
): string {
  return me?.user.isPlatform ? rule.platform : rule.tenant;
}

/** Where "back" goes from a full-screen page: the first ordinary page the user can open */
export function backHref(me: MeDto | null): string | null {
  if (!me) return null;
  return navFor(me).find((item) => !FULL_SCREEN.includes(item.href))?.href ?? null;
}
