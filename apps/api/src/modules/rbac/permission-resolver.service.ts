import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import Redis from 'ioredis';
import { runAsPlatform } from '../../common/context/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';

export interface EffectivePermissions {
  permissions: string[];
  planFeatures: string[];
  isOwner: boolean;
}

export const OWNER_ROLE_CODE = 'owner';
export const PLATFORM_OWNER_ROLE_CODE = 'platform_super_admin';

const CACHE_TTL_SECONDS = 600;
const GLOBAL_VERSION_KEY = 'permver:global';
const tenantVersionKey = (tenantId: string | null) => `permver:t:${tenantId ?? 'platform'}`;

/**
 * Effective permissions (TASKS P1-07):
 *   union of the user's roles that apply to this outlet (outlet roles + all-outlet roles)
 *   ∩ active permissions ∩ the café plan's features.
 *
 * Results are cached in Redis under a key that contains two version counters — one per café and
 * one global. Any change to roles, role permissions, user roles, plans or the catalog bumps a
 * counter, so every API instance stops using old entries on the very next request (TC-RBAC-03).
 */
@Injectable()
export class PermissionResolverService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async resolve(input: {
    userId: string;
    tenantId: string | null;
    outletId: string | null;
  }): Promise<EffectivePermissions> {
    const [tenantVer, globalVer] = await this.redis.mget(
      tenantVersionKey(input.tenantId),
      GLOBAL_VERSION_KEY,
    );
    const key = `perms:${input.tenantId ?? 'platform'}:${tenantVer ?? 0}:${globalVer ?? 0}:${input.userId}:${input.outletId ?? 'all'}`;
    const cached = await this.redis.get(key);
    if (cached) return JSON.parse(cached) as EffectivePermissions;

    const result = input.tenantId
      ? await this.computeForCafe(input.userId, input.tenantId, input.outletId)
      : await this.computeForPlatform(input.userId);
    await this.redis.set(key, JSON.stringify(result), 'EX', CACHE_TTL_SECONDS);
    return result;
  }

  /** Call after changing roles, role permissions or user roles of one café (or the platform: null). */
  async invalidateTenant(tenantId: string | null): Promise<void> {
    await this.redis.incr(tenantVersionKey(tenantId));
  }

  /** Call after changing plans, plan features or the permission catalog. */
  async invalidateAll(): Promise<void> {
    await this.redis.incr(GLOBAL_VERSION_KEY);
  }

  private async computeForCafe(
    userId: string,
    tenantId: string,
    outletId: string | null,
  ): Promise<EffectivePermissions> {
    const db = this.prisma.db;
    if (outletId) {
      const outlet = await db.outlet.findFirst({
        where: { id: outletId, isActive: true },
        select: { id: true },
      });
      if (!outlet) throw new ForbiddenException('Unknown or inactive outlet');
    }

    const [tenant, userRoles] = await Promise.all([
      db.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { plan: { select: { features: { select: { feature: true } } } } },
      }),
      db.userRole.findMany({
        where: { userId, OR: [{ outletId: null }, ...(outletId ? [{ outletId }] : [])] },
        select: {
          role: {
            select: {
              code: true,
              isSystem: true,
              permissions: {
                select: { permission: { select: { key: true, scope: true, isActive: true } } },
              },
            },
          },
        },
      }),
    ]);

    const planFeatures = tenant.plan.features.map((f) => f.feature);
    const isOwner = userRoles.some((ur) => ur.role.isSystem && ur.role.code === OWNER_ROLE_CODE);

    // The Owner always has every active café permission in the plan, including ones added later.
    const granted = isOwner
      ? await db.permission.findMany({
          where: { scope: 'TENANT', isActive: true, feature: { in: planFeatures } },
          select: { key: true },
        })
      : await this.permissionsForKeys(
          userRoles.flatMap((ur) =>
            ur.role.permissions
              .filter((rp) => rp.permission.isActive && rp.permission.scope === 'TENANT')
              .map((rp) => rp.permission.key),
          ),
          planFeatures,
        );

    return {
      permissions: [...new Set(granted.map((p) => p.key))].sort(),
      planFeatures,
      isOwner,
    };
  }

  private permissionsForKeys(keys: string[], planFeatures: string[]) {
    if (!keys.length) return Promise.resolve([]);
    return this.prisma.db.permission.findMany({
      where: { key: { in: [...new Set(keys)] }, feature: { in: planFeatures } },
      select: { key: true },
    });
  }

  private computeForPlatform(userId: string): Promise<EffectivePermissions> {
    return runAsPlatform(async () => {
      const db = this.prisma.db;
      const userRoles = await db.userRole.findMany({
        where: { userId, tenantId: null },
        select: {
          role: {
            select: {
              code: true,
              isSystem: true,
              tenantId: true,
              permissions: {
                select: { permission: { select: { key: true, scope: true, isActive: true } } },
              },
            },
          },
        },
      });
      const platformRoles = userRoles.filter((ur) => ur.role.tenantId === null);
      const isOwner = platformRoles.some(
        (ur) => ur.role.isSystem && ur.role.code === PLATFORM_OWNER_ROLE_CODE,
      );
      const keys = isOwner
        ? (
            await db.permission.findMany({
              where: { scope: 'PLATFORM', isActive: true },
              select: { key: true },
            })
          ).map((p) => p.key)
        : platformRoles.flatMap((ur) =>
            ur.role.permissions
              .filter((rp) => rp.permission.isActive && rp.permission.scope === 'PLATFORM')
              .map((rp) => rp.permission.key),
          );
      return { permissions: [...new Set(keys)].sort(), planFeatures: [], isOwner };
    });
  }
}
