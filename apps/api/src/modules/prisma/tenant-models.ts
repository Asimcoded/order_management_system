/**
 * Prisma models that belong to a café. Every query on these is automatically limited to the
 * current café (application layer) AND protected by PostgreSQL Row-Level Security (database layer).
 *
 * When adding a model with a tenant_id column:
 *   1. add it here,
 *   2. add its table to the RLS policy loop in a new migration,
 *   3. the tenant-isolation test suite will then cover it.
 */
export const TENANT_MODELS: ReadonlySet<string> = new Set([
  'Outlet',
  'User',
  'Role',
  'UserRole',
  'TaxClass',
  'AuditLog',
  'AuthSession',
  'PosDevice',
  'UserToken',
  'Category',
  'MenuItem',
  'ItemVariant',
  'ModifierGroup',
  'Modifier',
  'MenuItemModifierGroup',
  'OutletMenuOverride',
  'DiningTable',
  'Order',
  'OrderItem',
  'OrderItemModifier',
  'OrderStatusHistory',
  'OrderCounter',
  'Payment',
  'Shift',
  'ShiftCashMovement',
  'InvoiceSeries',
  'Invoice',
  'InvoiceLine',
  'CreditNote',
  'TenantPaymentConfig',
  'Customer',
  'CustomerSession',
  'PaymentIntent',
  'GatewayRefund',
  'WebhookEvent',
  'Notification',
]);
