import type { PermissionCatalogEntry } from '@brewops/shared';
import type { PrismaClient } from '../../generated/prisma/client';

/** The delegates the sync needs; satisfied by the plain client (seed) and the app's client. */
export type CatalogSyncDb = Pick<PrismaClient, 'permission' | 'role' | 'rolePermission'>;

export interface CatalogSyncResult {
  synced: number;
  deactivated: number;
  systemRoleGrants: number;
}

/**
 * Brings the `permissions` table in line with the code catalog (TASKS P1-02, TC-RBAC-14):
 *  - new keys are added, existing keys get their module/scope/feature from code,
 *  - labels and descriptions edited by platform admins are kept,
 *  - keys removed from code are marked inactive (never deleted — roles keep their history),
 *  - system roles (café Owner, Platform Super Admin) get every active permission of their scope.
 *
 * Needs platform-wide access (runs as the schema owner in the seed, in platform mode in the API).
 */
export async function syncPermissionCatalog(
  db: CatalogSyncDb,
  catalog: readonly PermissionCatalogEntry[],
): Promise<CatalogSyncResult> {
  for (const perm of catalog) {
    await db.permission.upsert({
      where: { key: perm.key },
      create: {
        key: perm.key,
        module: perm.module,
        scope: perm.scope,
        feature: perm.feature,
        label: perm.label,
        description: perm.description,
        isSystem: true,
      },
      update: { module: perm.module, scope: perm.scope, feature: perm.feature, isActive: true },
    });
  }

  const removed = await db.permission.updateMany({
    where: { isSystem: true, isActive: true, key: { notIn: catalog.map((p) => p.key) } },
    data: { isActive: false },
  });

  let systemRoleGrants = 0;
  for (const [code, scope] of [
    ['owner', 'TENANT'],
    ['platform_super_admin', 'PLATFORM'],
  ] as const) {
    const [roles, perms] = await Promise.all([
      db.role.findMany({ where: { code, isSystem: true }, select: { id: true } }),
      db.permission.findMany({ where: { scope, isActive: true }, select: { id: true } }),
    ]);
    if (!roles.length || !perms.length) continue;
    const created = await db.rolePermission.createMany({
      data: roles.flatMap((role) => perms.map((p) => ({ roleId: role.id, permissionId: p.id }))),
      skipDuplicates: true,
    });
    systemRoleGrants += created.count;
  }

  return { synced: catalog.length, deactivated: removed.count, systemRoleGrants };
}
