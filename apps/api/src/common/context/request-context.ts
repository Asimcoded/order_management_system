import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Per-request context, available anywhere in the call chain without passing it around.
 * Created by TenantContextMiddleware (host → café); completed by AuthGuard (who is calling).
 * Read by the Prisma tenant extension, auditing and services.
 */
export interface RequestContext {
  requestId: string;
  /** Which kind of host the request came in on */
  hostKind: 'tenant' | 'platform' | 'root';
  /** Café being served (from the hostname). Undefined on root/platform hosts. */
  tenantId?: string;
  tenantSlug?: string;
  /**
   * True only for an authenticated platform user on the admin host (or inside runAsPlatform).
   * Turns off tenant scoping and lets RLS show all cafés — platform code must filter explicitly.
   */
  isPlatform: boolean;
  ip?: string;
  userAgent?: string;

  // --- Set by AuthGuard for signed-in requests ---
  userId?: string;
  sessionId?: string;
  /** Outlet the request acts on (X-Outlet-Id, or the POS device's outlet for PIN sessions) */
  outletId?: string;
  /** Set for PIN sessions: the POS device's outlet, which the session can never leave */
  lockedOutletId?: string;
  /** Set for PIN sessions: the POS device (register) signed in on */
  deviceId?: string;
  /** Effective permissions for this user in this outlet, already limited to the café's plan */
  permissions?: ReadonlySet<string>;
  planFeatures?: ReadonlySet<string>;
  /** Holds the system role (café Owner or Platform Super Admin) */
  isOwner?: boolean;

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
  /** The current context; throws if code runs outside a request. */
  require(): RequestContext {
    const ctx = storage.getStore();
    if (!ctx) throw new Error('No request context');
    return ctx;
  },
};

/**
 * Runs `fn` with platform-wide database access (no café filter, RLS platform mode).
 * Only for code that must look across cafés *before* a platform user is known — signing in on
 * the admin host, the permission catalog sync, creating a café — and that filters explicitly
 * (e.g. `tenantId: null`). Never call it with input-controlled filters you have not checked.
 */
export function runAsPlatform<T>(fn: () => Promise<T>): Promise<T> {
  const current = storage.getStore();
  const ctx: RequestContext = {
    requestId: current?.requestId ?? 'system',
    hostKind: current?.hostKind ?? 'platform',
    ip: current?.ip,
    userAgent: current?.userAgent,
    userId: current?.userId,
    isPlatform: true,
  };
  return storage.run(ctx, async () => await fn());
}

/** Runs `fn` as a specific café (background jobs, platform actions on one café, tests). */
export function runAsTenant<T>(
  tenantId: string,
  fn: () => Promise<T>,
  /** Needed by code that builds links or works in one outlet */
  where: Pick<RequestContext, 'tenantSlug' | 'outletId'> = {},
): Promise<T> {
  const current = storage.getStore();
  const ctx: RequestContext = {
    requestId: current?.requestId ?? 'system',
    hostKind: 'tenant',
    tenantId,
    ...where,
    ip: current?.ip,
    userAgent: current?.userAgent,
    userId: current?.userId,
    isPlatform: false,
  };
  return storage.run(ctx, async () => await fn());
}
