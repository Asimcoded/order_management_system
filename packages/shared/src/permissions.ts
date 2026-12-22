/**
 * Permission catalog — the single source of truth for every permission the code checks.
 * It is synced into the `permissions` table on every deploy/seed (see PROJECT_PLAN §5.3).
 * Platform admins can change labels/descriptions in the UI, but never the keys.
 */

export type PermissionScope = 'PLATFORM' | 'TENANT';

/** Modules a café's plan can include. `core` is in every plan. */
export const PLAN_FEATURES = [
  'core',
  'online_ordering',
  'inventory',
  'reports_advanced',
  'delivery',
] as const;
export type PlanFeature = (typeof PLAN_FEATURES)[number];

interface PermissionDef {
  module: string;
  scope: PermissionScope;
  label: string;
  description: string;
  /** Plan feature required for this permission to take effect. Defaults to `core`. */
  feature?: PlanFeature;
}

const t = (
  module: string,
  label: string,
  description: string,
  feature?: PlanFeature,
): PermissionDef => ({ module, scope: 'TENANT', label, description, feature });

const p = (module: string, label: string, description: string): PermissionDef => ({
  module,
  scope: 'PLATFORM',
  label,
  description,
});

export const PERMISSIONS = {
  // Dashboard
  'dashboard.view': t('dashboard', 'View dashboard', 'See the home dashboard and today’s summary'),

  // Orders
  'orders.view': t('orders', 'View orders', 'See orders for the current outlet'),
  'orders.create': t('orders', 'Create orders', 'Take new orders'),
  'orders.update_status': t('orders', 'Update order status', 'Move orders through their stages'),
  'orders.accept_online': t(
    'orders',
    'Accept online orders',
    'Accept or reject new website and table orders (rejecting refunds them)',
  ),
  'orders.cancel': t('orders', 'Cancel orders', 'Cancel an order with a reason'),
  'orders.refund': t('orders', 'Refund orders', 'Issue full or partial refunds'),
  'orders.apply_discount': t('orders', 'Apply discounts', 'Give discounts up to the role limit'),
  'orders.view_all_outlets': t('orders', 'View all outlets', 'See orders from every outlet'),

  // POS
  'pos.access': t('pos', 'Use POS', 'Open the point-of-sale screen'),
  'pos.open_shift': t('pos', 'Open shift', 'Start a cash shift'),
  'pos.close_shift': t('pos', 'Close shift', 'Count cash and close a shift'),
  'pos.cash_in_out': t('pos', 'Cash in / out', 'Add or remove cash from the drawer'),

  // Payments
  'payments.collect_cash': t('payments', 'Collect cash', 'Accept cash payments'),
  'payments.collect_online': t('payments', 'Collect online', 'Accept UPI / card payments'),
  'payments.refund': t('payments', 'Refund payments', 'Send money back to customers'),
  'payments.view': t('payments', 'View payments', 'See payment records'),

  // Tracker
  'tracker.verify_pickup': t(
    'tracker',
    'Verify pickup',
    'Scan or type a pickup code and hand over',
  ),
  'tracker.override_ready': t(
    'tracker',
    'Hand over early',
    'Hand over an order the kitchen has not marked ready',
  ),
  'tracker.board_view': t('tracker', 'Pickup board', 'Show the Preparing / Ready TV board'),

  // Kitchen
  'kitchen.view': t('kitchen', 'View kitchen screen', 'See kitchen tickets'),
  'kitchen.update_status': t('kitchen', 'Update tickets', 'Start, bump and complete tickets'),

  // Menu
  'menu.view': t('menu', 'View menu', 'See menu items and prices'),
  'menu.create': t('menu', 'Create menu items', 'Add categories, items and add-ons'),
  'menu.update': t('menu', 'Edit menu items', 'Change items, descriptions and images'),
  'menu.delete': t('menu', 'Archive menu items', 'Remove items from the menu'),
  'menu.toggle_availability': t('menu', 'Mark sold out', 'Turn items on or off'),
  'menu.manage_pricing': t('menu', 'Manage pricing', 'Change prices and tax classes'),

  // Inventory
  'inventory.view': t('inventory', 'View inventory', 'See ingredients and recipes', 'inventory'),
  'inventory.create': t('inventory', 'Add ingredients', 'Create ingredients', 'inventory'),
  'inventory.update': t('inventory', 'Edit ingredients', 'Change ingredients', 'inventory'),
  'inventory.adjust_stock': t('inventory', 'Adjust stock', 'Wastage and stock counts', 'inventory'),
  'inventory.manage_recipes': t('inventory', 'Manage recipes', 'Edit recipes', 'inventory'),
  'inventory.manage_suppliers': t('inventory', 'Manage suppliers', 'Edit suppliers', 'inventory'),
  'inventory.purchase_orders': t(
    'inventory',
    'Purchase orders',
    'Create and receive POs',
    'inventory',
  ),

  // Stock
  'stock.view_live': t('stock', 'View live stock', 'See real-time stock levels', 'inventory'),
  'stock.receive_alerts': t('stock', 'Stock alerts', 'Get low-stock alerts', 'inventory'),

  // Customers
  'customers.view': t('customers', 'View customers', 'See customer details'),
  'customers.manage': t('customers', 'Manage customers', 'Edit and delete customer data'),

  // Reports
  'reports.sales': t('reports', 'Sales reports', 'Sales, items and payment reports'),
  'reports.inventory': t('reports', 'Inventory reports', 'Stock usage and variance', 'inventory'),
  'reports.staff': t('reports', 'Staff reports', 'Shift and cashier reports'),
  'reports.gst': t('reports', 'GST reports', 'Sales register and GST return data'),
  'reports.export': t('reports', 'Export reports', 'Download CSV / Excel / PDF'),

  // Users
  'users.view': t('users', 'View users', 'See staff accounts'),
  'users.create': t('users', 'Create users', 'Add staff and assign roles'),
  'users.update': t('users', 'Edit users', 'Change staff details, roles and PINs'),
  'users.deactivate': t('users', 'Deactivate users', 'Block staff from signing in'),

  // Roles
  'roles.view': t('roles', 'View roles', 'See roles and their permissions'),
  'roles.manage': t('roles', 'Manage roles', 'Create roles and choose their permissions'),

  // Settings
  'settings.view': t('settings', 'View settings', 'See café and outlet settings'),
  'settings.payment_gateway': t(
    'settings',
    'Payment gateway',
    'Connect the café’s Razorpay account and change its keys',
  ),
  'settings.update': t('settings', 'Edit settings', 'Change GST, hours, receipts and more'),
  'outlets.manage': t('settings', 'Manage outlets', 'Add and edit outlets'),
  'devices.manage': t('settings', 'Manage POS devices', 'Register and remove POS tablets'),

  // Audit
  'audit.view': t('audit', 'View audit log', 'See who changed what'),

  // Platform (never assignable to café roles)
  'platform.tenants.view': p('platform', 'View cafés', 'See all cafés on the platform'),
  'platform.tenants.manage': p('platform', 'Manage cafés', 'Create, suspend and reactivate cafés'),
  'platform.plans.manage': p('platform', 'Manage plans', 'Edit plans and their features'),
  'platform.permissions.manage': p('platform', 'Manage permissions', 'Edit the permission catalog'),
  'platform.users.manage': p(
    'platform',
    'Manage platform team',
    'Add platform staff and their roles',
  ),
  'platform.impersonate': p('platform', 'Support access', 'Time-limited, audited access to a café'),
  'platform.usage.view': p('platform', 'View usage', 'Platform-wide usage and health'),
} as const satisfies Record<string, PermissionDef>;

export type PermissionKey = keyof typeof PERMISSIONS;

export interface PermissionCatalogEntry extends PermissionDef {
  key: PermissionKey;
  feature: PlanFeature;
}

export const PERMISSION_CATALOG: readonly PermissionCatalogEntry[] = (
  Object.entries(PERMISSIONS) as [PermissionKey, PermissionDef][]
).map(([key, def]) => ({ key, ...def, feature: def.feature ?? 'core' }));

export const TENANT_PERMISSION_KEYS: readonly PermissionKey[] = PERMISSION_CATALOG.filter(
  (perm) => perm.scope === 'TENANT',
).map((perm) => perm.key);

export const PLATFORM_PERMISSION_KEYS: readonly PermissionKey[] = PERMISSION_CATALOG.filter(
  (perm) => perm.scope === 'PLATFORM',
).map((perm) => perm.key);

export function isPermissionKey(value: string): value is PermissionKey {
  return Object.prototype.hasOwnProperty.call(PERMISSIONS, value);
}

// ---------------------------------------------------------------------------
// Role templates
// ---------------------------------------------------------------------------

export interface RoleTemplate {
  /** Stable code used to find the template again (e.g. when upgrading templates). */
  code: string;
  name: string;
  description: string;
  /** System roles cannot be deleted, renamed or stripped. */
  isSystem: boolean;
  permissions: readonly PermissionKey[];
  /** Largest bill discount (basis points) without a manager; undefined = no limit */
  maxDiscountBp?: number;
}

const allTenant = TENANT_PERMISSION_KEYS;

/** Copied into every new café, then editable by the café owner (except system roles). */
export const CAFE_ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    code: 'owner',
    name: 'Owner',
    description: 'Full access to everything in the café’s plan',
    isSystem: true,
    permissions: allTenant,
  },
  {
    code: 'admin',
    name: 'Admin',
    description: 'Everything the owner can do, except changing the owner',
    isSystem: false,
    permissions: allTenant,
  },
  {
    code: 'manager',
    name: 'Manager',
    description: 'Runs the outlet: orders, menu, stock, staff and reports',
    isSystem: false,
    maxDiscountBp: 2500,
    permissions: [
      'dashboard.view',
      'orders.view',
      'orders.create',
      'orders.update_status',
      'orders.accept_online',
      'orders.cancel',
      'orders.refund',
      'orders.apply_discount',
      'pos.access',
      'pos.open_shift',
      'pos.close_shift',
      'pos.cash_in_out',
      'payments.collect_cash',
      'payments.collect_online',
      'payments.refund',
      'payments.view',
      'tracker.verify_pickup',
      'tracker.override_ready',
      'tracker.board_view',
      'kitchen.view',
      'kitchen.update_status',
      'menu.view',
      'menu.create',
      'menu.update',
      'menu.delete',
      'menu.toggle_availability',
      'menu.manage_pricing',
      'inventory.view',
      'inventory.create',
      'inventory.update',
      'inventory.adjust_stock',
      'inventory.manage_recipes',
      'inventory.manage_suppliers',
      'inventory.purchase_orders',
      'stock.view_live',
      'stock.receive_alerts',
      'customers.view',
      'reports.sales',
      'reports.inventory',
      'reports.staff',
      'reports.gst',
      'reports.export',
      'users.view',
      'roles.view',
      'settings.view',
      'devices.manage',
      'audit.view',
    ],
  },
  {
    code: 'cashier',
    name: 'Cashier',
    description: 'Takes orders and payments at the counter',
    isSystem: false,
    maxDiscountBp: 1000,
    permissions: [
      'pos.access',
      'pos.open_shift',
      'pos.close_shift',
      'orders.view',
      'orders.create',
      'orders.accept_online',
      'orders.apply_discount',
      'payments.collect_cash',
      'payments.collect_online',
      'tracker.verify_pickup',
      'menu.view',
    ],
  },
  {
    code: 'barista',
    name: 'Barista / Kitchen',
    description: 'Prepares orders and marks items sold out',
    isSystem: false,
    permissions: [
      'kitchen.view',
      'kitchen.update_status',
      'orders.view',
      'menu.view',
      'menu.toggle_availability',
      'stock.view_live',
      'tracker.board_view',
    ],
  },
  {
    code: 'store_keeper',
    name: 'Store Keeper',
    description: 'Manages ingredients, suppliers and stock',
    isSystem: false,
    permissions: [
      'inventory.view',
      'inventory.create',
      'inventory.update',
      'inventory.adjust_stock',
      'inventory.manage_recipes',
      'inventory.manage_suppliers',
      'inventory.purchase_orders',
      'stock.view_live',
      'stock.receive_alerts',
      'reports.inventory',
    ],
  },
];

export const PLATFORM_ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    code: 'platform_super_admin',
    name: 'Platform Super Admin',
    description: 'Full control of the platform',
    isSystem: true,
    permissions: PLATFORM_PERMISSION_KEYS,
  },
  {
    code: 'platform_support',
    name: 'Platform Support',
    description: 'Helps cafés; time-limited, audited access',
    isSystem: false,
    permissions: ['platform.tenants.view', 'platform.impersonate', 'platform.usage.view'],
  },
];
