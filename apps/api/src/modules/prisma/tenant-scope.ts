/**
 * Pure functions that force a tenant filter into Prisma query arguments.
 * Kept separate from the extension so they can be unit-tested without a database.
 */

export class TenantContextMissingError extends Error {
  override name = 'TenantContextMissingError';
  constructor(model: string, operation: string) {
    super(
      `Refusing ${model}.${operation}: no café (tenant) in the request context. ` +
        'Tenant-scoped data can only be read or written while serving a café or as an authenticated platform admin.',
    );
  }
}

export class TenantScopeViolationError extends Error {
  override name = 'TenantScopeViolationError';
}

type Args = Record<string, unknown> | undefined;

const WHERE_OPERATIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
]);

const CREATE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn']);

function withTenantData(data: unknown, tenantId: string): Record<string, unknown> {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new TenantScopeViolationError('Expected an object for create data');
  }
  const record = data as Record<string, unknown>;
  if ('tenant' in record) {
    throw new TenantScopeViolationError(
      'Use the scalar tenantId (set automatically) instead of `tenant: { connect }` on tenant-scoped models',
    );
  }
  // tenantId is always overwritten: a café can never write rows into another café.
  return { ...record, tenantId };
}

/** Returns new args with the tenant filter/value applied. Never mutates the input. */
export function scopeArgs(operation: string, args: Args, tenantId: string): Args {
  const base = { ...(args ?? {}) };

  if (WHERE_OPERATIONS.has(operation)) {
    return { ...base, where: { ...((base.where as object | undefined) ?? {}), tenantId } };
  }

  if (CREATE_OPERATIONS.has(operation)) {
    const data = base.data;
    return {
      ...base,
      data: Array.isArray(data)
        ? data.map((row) => withTenantData(row, tenantId))
        : withTenantData(data, tenantId),
    };
  }

  if (operation === 'upsert') {
    return {
      ...base,
      where: { ...((base.where as object | undefined) ?? {}), tenantId },
      create: withTenantData(base.create, tenantId),
    };
  }

  throw new TenantScopeViolationError(
    `Operation "${operation}" is not supported on tenant-scoped models`,
  );
}
