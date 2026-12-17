import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { PermissionDto, RoleDto, RoleInput } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import {
  OWNER_ROLE_CODE,
  PLATFORM_OWNER_ROLE_CODE,
  PermissionResolverService,
} from './permission-resolver.service';

/**
 * Roles for the realm of the signed-in user (TASKS P1-09):
 * café users manage their café's roles; platform users manage platform roles.
 */
export function realmOf() {
  const ctx = requestContext.require();
  return ctx.isPlatform
    ? ({ kind: 'platform', scope: 'PLATFORM', where: { tenantId: null }, tenantId: null } as const)
    : ({ kind: 'tenant', scope: 'TENANT', where: {}, tenantId: ctx.tenantId! } as const);
}

export function isSystemOwnerRole(role: { isSystem: boolean; code: string | null }): boolean {
  return role.isSystem && (role.code === OWNER_ROLE_CODE || role.code === PLATFORM_OWNER_ROLE_CODE);
}

const roleInclude = {
  permissions: { select: { permission: { select: { key: true } } } },
  _count: { select: { userRoles: true } },
} as const;

@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly resolver: PermissionResolverService,
  ) {}

  /** Permissions that can be put into roles here: right scope, active, and in the café's plan. */
  async assignablePermissions(): Promise<PermissionDto[]> {
    const realm = realmOf();
    const ctx = requestContext.require();
    const perms = await this.prisma.db.permission.findMany({
      where: {
        scope: realm.scope,
        isActive: true,
        ...(realm.kind === 'tenant' ? { feature: { in: [...(ctx.planFeatures ?? [])] } } : {}),
      },
      orderBy: [{ module: 'asc' }, { key: 'asc' }],
    });
    return perms.map((p) => ({
      id: p.id,
      key: p.key,
      module: p.module,
      scope: p.scope,
      feature: p.feature,
      label: p.label,
      description: p.description,
      isSystem: p.isSystem,
      isActive: p.isActive,
    }));
  }

  async list(): Promise<RoleDto[]> {
    const roles = await this.prisma.db.role.findMany({
      where: realmOf().where,
      include: roleInclude,
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });
    return roles.map(toDto);
  }

  async get(id: string): Promise<RoleDto> {
    return toDto(await this.find(id));
  }

  async create(input: RoleInput): Promise<RoleDto> {
    const realm = realmOf();
    const permissions = await this.checkPermissions(input.permissions, input.permissions);
    const role = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const created = await tx.role.create({
            data: {
              tenantId: realm.tenantId,
              name: input.name,
              description: input.description ?? null,
              maxDiscountBp: input.maxDiscountBp ?? null,
            },
          });
          await this.replacePermissions(tx, created.id, permissions);
          await this.audit.record(
            {
              action: 'role.create',
              entity: 'role',
              entityId: created.id,
              after: { name: created.name, permissions: input.permissions },
            },
            tx,
          );
          return created;
        }),
      'A role with this name already exists',
    );
    await this.resolver.invalidateTenant(realm.tenantId);
    return this.get(role.id);
  }

  async update(id: string, input: Partial<RoleInput>): Promise<RoleDto> {
    const realm = realmOf();
    const existing = await this.find(id);
    const before = existing.permissions.map((p) => p.permission.key).sort();

    if (existing.isSystem) {
      const renamed = input.name !== undefined && input.name !== existing.name;
      const changed =
        input.permissions !== undefined &&
        JSON.stringify([...new Set(input.permissions)].sort()) !== JSON.stringify(before);
      if (renamed || changed) {
        throw new ConflictException(
          'This is a system role: it always has every permission and can’t be renamed',
        );
      }
    }

    let permissions: { id: string; key: string }[] | undefined;
    if (input.permissions) {
      const next = new Set(input.permissions);
      const changedKeys = [
        ...input.permissions.filter((k) => !before.includes(k)),
        ...before.filter((k) => !next.has(k)),
      ];
      permissions = await this.checkPermissions(input.permissions, changedKeys);
    }

    await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          await tx.role.update({
            where: { id },
            data: {
              name: input.name,
              description:
                input.description === undefined ? undefined : (input.description ?? null),
              maxDiscountBp: input.maxDiscountBp,
            },
          });
          if (permissions) await this.replacePermissions(tx, id, permissions);
          await this.audit.record(
            {
              action: 'role.update',
              entity: 'role',
              entityId: id,
              before: {
                name: existing.name,
                permissions: before,
                maxDiscountBp: existing.maxDiscountBp,
              },
              after: {
                name: input.name ?? existing.name,
                maxDiscountBp:
                  input.maxDiscountBp === undefined ? existing.maxDiscountBp : input.maxDiscountBp,
                permissions: permissions ? permissions.map((p) => p.key).sort() : before,
              },
            },
            tx,
          );
        }),
      'A role with this name already exists',
    );
    await this.resolver.invalidateTenant(realm.tenantId);
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    const realm = realmOf();
    const existing = await this.find(id);
    if (existing.isSystem) throw new ConflictException('System roles can’t be deleted');
    if (existing._count.userRoles > 0) {
      throw new ConflictException('This role is still given to users. Change their roles first.');
    }
    this.assertCanChange(existing.permissions.map((p) => p.permission.key));
    await this.prisma.transaction(async (tx) => {
      await tx.role.delete({ where: { id } });
      await this.audit.record(
        {
          action: 'role.delete',
          entity: 'role',
          entityId: id,
          before: {
            name: existing.name,
            permissions: existing.permissions.map((p) => p.permission.key),
          },
        },
        tx,
      );
    });
    await this.resolver.invalidateTenant(realm.tenantId);
  }

  private async find(id: string) {
    const role = await this.prisma.db.role.findFirst({
      where: { id, ...realmOf().where },
      include: roleInclude,
    });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  /**
   * Every key must exist, be active, belong to this realm's scope (TC-RBAC-10) and be in the plan.
   * The user may only add or remove permissions they hold themselves — no privilege escalation
   * (TC-RBAC-07). The Owner holds everything.
   */
  private async checkPermissions(keys: string[], changedKeys: string[]) {
    const realm = realmOf();
    const ctx = requestContext.require();
    const unique = [...new Set(keys)];
    const found = await this.prisma.db.permission.findMany({
      where: { key: { in: unique }, isActive: true },
      select: { id: true, key: true, scope: true, feature: true },
    });
    const byKey = new Map(found.map((p) => [p.key, p]));
    const unknown = unique.filter((k) => !byKey.has(k));
    if (unknown.length) throw new BadRequestException(`Unknown permission: ${unknown.join(', ')}`);

    const wrongScope = found.filter((p) => p.scope !== realm.scope);
    if (wrongScope.length) {
      throw new BadRequestException(
        realm.kind === 'tenant'
          ? `Platform permissions can’t be given to café roles: ${wrongScope.map((p) => p.key).join(', ')}`
          : `Café permissions can’t be given to platform roles: ${wrongScope.map((p) => p.key).join(', ')}`,
      );
    }
    if (realm.kind === 'tenant') {
      const notInPlan = found.filter((p) => !ctx.planFeatures?.has(p.feature));
      if (notInPlan.length) {
        throw new BadRequestException(
          `Not in your plan: ${notInPlan.map((p) => p.key).join(', ')}`,
        );
      }
    }
    this.assertCanChange(changedKeys);
    return found.map((p) => ({ id: p.id, key: p.key }));
  }

  private assertCanChange(keys: string[]): void {
    const ctx = requestContext.require();
    if (ctx.isOwner) return;
    const notHeld = [...new Set(keys)].filter((k) => !ctx.permissions?.has(k));
    if (notHeld.length) {
      throw new ForbiddenException({
        error: 'Forbidden',
        message: 'You can only give or take away permissions that you have yourself',
        details: { notHeld },
      });
    }
  }

  private async replacePermissions(
    tx: TransactionClient,
    roleId: string,
    permissions: { id: string }[],
  ): Promise<void> {
    await tx.rolePermission.deleteMany({ where: { roleId } });
    if (permissions.length) {
      await tx.rolePermission.createMany({
        data: permissions.map((p) => ({ roleId, permissionId: p.id })),
      });
    }
  }
}

function toDto(role: {
  id: string;
  code: string | null;
  name: string;
  description: string | null;
  isSystem: boolean;
  maxDiscountBp: number | null;
  permissions: { permission: { key: string } }[];
  _count: { userRoles: number };
}): RoleDto {
  return {
    id: role.id,
    code: role.code,
    name: role.name,
    description: role.description,
    isSystem: role.isSystem,
    permissions: role.permissions.map((p) => p.permission.key).sort(),
    maxDiscountBp: role.maxDiscountBp,
    userCount: role._count.userRoles,
  };
}
