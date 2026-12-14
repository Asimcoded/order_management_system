import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context, available anywhere in the call chain without passing it around.
 * Set by TenantContextMiddleware; read by the Prisma tenant extension, logging and auditing.
 */
export interface RequestContext {
  requestId: string;
  /** Which kind of host the request came in on */
  hostKind: 'tenant' | 'platform' | 'root';
  /** Café being served (from the hostname). Undefined on root/platform hosts. */
  tenantId?: string;
  tenantSlug?: string;
  /**
   * True only after a platform user is authenticated (Phase 1).
   * Turns off tenant scoping and lets RLS show all cafés.
   */
  isPlatform: boolean;
  userId?: string;
  outletId?: string;
  /** Set while inside PrismaService.transaction(): tenant settings are already applied. */
  inTransaction?: boolean;
}

const storage = new AsyncLocalStorage<RequestContext>();

export const requestContext = {
  /**
   * Run `fn` with `context`. Note: Prisma queries are lazy and only execute when awaited,
   * so await them inside `fn` (`run(ctx, async () => await db.x.findMany())`), not after.
   */
  run<T>(context: RequestContext, fn: () => T): T {
    return storage.run(context, fn);
  },
  get(): RequestContext | undefined {
    return storage.getStore();
  },
};
