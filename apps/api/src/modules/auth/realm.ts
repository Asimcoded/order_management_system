import { NotFoundException } from '@nestjs/common';
import { requestContext, runAsPlatform } from '../../common/context/request-context';

/**
 * Café staff sign in on {slug}.yourapp.com, platform staff on admin.yourapp.com.
 * Helpers for code that runs before (or regardless of) who the user is.
 */
export type Realm = 'tenant' | 'platform';

export function currentRealm(): Realm {
  const ctx = requestContext.require();
  if (ctx.hostKind === 'tenant') return 'tenant';
  if (ctx.hostKind === 'platform') return 'platform';
  throw new NotFoundException('Sign in at your café’s own address');
}

/** Extra filter for platform rows: tenant rows are filtered by the tenant extension instead. */
export function realmWhere(realm: Realm = currentRealm()): { tenantId?: null } {
  return realm === 'platform' ? { tenantId: null } : {};
}

/**
 * Runs `fn` with database access for the current realm. On the admin host this switches to
 * platform mode, so callers MUST filter with realmWhere() — every query below does.
 */
export function inRealm<T>(fn: () => Promise<T>): Promise<T> {
  const ctx = requestContext.require();
  if (currentRealm() === 'platform' && !ctx.isPlatform) return runAsPlatform(fn);
  return fn();
}
