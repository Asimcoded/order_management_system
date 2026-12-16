import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { CreateUserInput, RoleAssignment, UserDto } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { hashSecret } from '../../common/security/crypto';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { SessionsService } from '../auth/sessions.service';
import { PrismaService } from '../prisma/prisma.service';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { isSystemOwnerRole, realmOf } from '../rbac/roles.service';

const userInclude = {
  roles: {
    select: {
      roleId: true,
      outletId: true,
      role: { select: { name: true, code: true, isSystem: true } },
      outlet: { select: { name: true } },
    },
  },
} as const;

type UserRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: 'INVITED' | 'ACTIVE' | 'DEACTIVATED';
  passwordHash: string | null;
  pinHash: string | null;
  pinLockedUntil: Date | null;
  lastLoginAt: Date | null;
  roles: {
    roleId: string;
    outletId: string | null;
    role: { name: string; code: string | null; isSystem: boolean };
    outlet: { name: string } | null;
  }[];
};

const isOwnerUser = (u: Pick<UserRow, 'roles'>) => u.roles.some((r) => isSystemOwnerRole(r.role));

/** Staff accounts and their roles per outlet (TASKS P1-10). Café or platform team, by realm. */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
    private readonly resolver: PermissionResolverService,
    private readonly auth: AuthService,
  ) {}

  async list(): Promise<UserDto[]> {
    const users = await this.prisma.db.user.findMany({
      where: realmOf().where,
      include: userInclude,
      orderBy: { name: 'asc' },
    });
    return users.map(toDto);
  }

  async get(id: string): Promise<UserDto> {
    return toDto(await this.find(id));
  }

  async create(input: CreateUserInput): Promise<UserDto> {
    const realm = realmOf();
    if (realm.kind === 'platform' && input.pin) {
      throw new BadRequestException('Platform staff sign in with email only');
    }
    if (realm.kind === 'platform' && !input.email) {
      throw new BadRequestException('Platform staff need an email');
    }
    await this.checkAssignments(input.roles);
    const pinHash = input.pin ? await hashSecret(input.pin) : null;

    const user = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const created = await tx.user.create({
            data: {
              tenantId: realm.tenantId,
              name: input.name,
              email: input.email ?? null,
              phone: input.phone ?? null,
              pinHash,
              // With an email they set their own password from the invite; PIN-only staff are ready.
              status: input.email ? 'INVITED' : 'ACTIVE',
            },
          });
          await tx.userRole.createMany({
            data: input.roles.map((r) => ({
              tenantId: realm.tenantId,
              userId: created.id,
              roleId: r.roleId,
              outletId: r.outletId,
            })),
          });
          await this.audit.record(
            {
              action: 'user.create',
              entity: 'user',
              entityId: created.id,
              after: {
                name: created.name,
                email: created.email,
                roles: input.roles,
                hasPin: !!pinHash,
              },
            },
            tx,
          );
          return created;
        }),
      'Someone with this email or phone already exists',
    );

    if (user.email) {
      await this.auth.sendInvite({
        id: user.id,
        tenantId: user.tenantId,
        name: user.name,
        email: user.email,
      });
    }
    await this.resolver.invalidateTenant(realm.tenantId);
    return this.get(user.id);
  }

  async update(
    id: string,
    input: { name?: string; email?: string | null; phone?: string | null },
  ): Promise<UserDto> {
    const existing = await this.find(id);
    this.assertCanManage(existing);
    await conflictOnDuplicate(
      () =>
        this.prisma.db.user.update({
          where: { id },
          data: { name: input.name, email: input.email, phone: input.phone },
        }),
      'Someone with this email or phone already exists',
    );
    await this.audit.record({
      action: 'user.update',
      entity: 'user',
      entityId: id,
      before: { name: existing.name, email: existing.email, phone: existing.phone },
      after: input,
    });
    return this.get(id);
  }

  async setRoles(id: string, roles: RoleAssignment[]): Promise<UserDto> {
    const realm = realmOf();
    const existing = await this.find(id);
    this.assertCanManage(existing);
    const newRoles = await this.checkAssignments(roles);
    const keepsOwner = newRoles.some((r) => isSystemOwnerRole(r));
    if (isOwnerUser(existing) && !keepsOwner) await this.assertNotLastOwner(id);

    await this.prisma.transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: id } });
      await tx.userRole.createMany({
        data: roles.map((r) => ({
          tenantId: realm.tenantId,
          userId: id,
          roleId: r.roleId,
          outletId: r.outletId,
        })),
      });
      await this.audit.record(
        {
          action: 'user.roles',
          entity: 'user',
          entityId: id,
          before: existing.roles.map((r) => ({
            roleId: r.roleId,
            role: r.role.name,
            outletId: r.outletId,
          })),
          after: roles,
        },
        tx,
      );
    });
    await this.resolver.invalidateTenant(realm.tenantId);
    return this.get(id);
  }

  async setPin(id: string, pin: string): Promise<void> {
    this.requireCafe();
    const existing = await this.find(id);
    this.assertCanManage(existing);
    await this.prisma.db.user.update({
      where: { id },
      data: { pinHash: await hashSecret(pin), failedPinAttempts: 0, pinLockedUntil: null },
    });
    await this.audit.record({ action: 'user.pin_set', entity: 'user', entityId: id });
  }

  async unlockPin(id: string): Promise<void> {
    this.requireCafe();
    const existing = await this.find(id);
    this.assertCanManage(existing);
    await this.prisma.db.user.update({
      where: { id },
      data: { failedPinAttempts: 0, pinLockedUntil: null },
    });
    await this.audit.record({ action: 'auth.pin_unlocked', entity: 'user', entityId: id });
  }

  async deactivate(id: string): Promise<UserDto> {
    const ctx = requestContext.require();
    if (id === ctx.userId) throw new BadRequestException('You can’t deactivate yourself');
    const existing = await this.find(id);
    this.assertCanManage(existing);
    if (existing.status === 'DEACTIVATED') return toDto(existing);
    if (isOwnerUser(existing)) await this.assertNotLastOwner(id);

    await this.prisma.db.user.update({ where: { id }, data: { status: 'DEACTIVATED' } });
    // Signed out everywhere at once: the next request with an old access token gets 401 (TC-AUTH-06).
    const sessions = await this.sessions.revokeAllForUser(id, 'deactivated');
    await this.audit.record({
      action: 'user.deactivate',
      entity: 'user',
      entityId: id,
      before: { status: existing.status },
      after: { status: 'DEACTIVATED', sessionsEnded: sessions },
    });
    await this.resolver.invalidateTenant(realmOf().tenantId);
    return this.get(id);
  }

  async reactivate(id: string): Promise<UserDto> {
    const existing = await this.find(id);
    this.assertCanManage(existing);
    if (existing.status !== 'DEACTIVATED') return toDto(existing);
    const status = existing.passwordHash || !existing.email ? 'ACTIVE' : 'INVITED';
    await this.prisma.db.user.update({ where: { id }, data: { status } });
    await this.audit.record({
      action: 'user.reactivate',
      entity: 'user',
      entityId: id,
      before: { status: existing.status },
      after: { status },
    });
    return this.get(id);
  }

  async resendInvite(id: string): Promise<void> {
    const existing = await this.find(id);
    this.assertCanManage(existing);
    if (existing.status !== 'INVITED' || !existing.email) {
      throw new BadRequestException('Only invited users with an email can get a new invite');
    }
    await this.auth.sendInvite({
      id: existing.id,
      tenantId: realmOf().tenantId,
      name: existing.name,
      email: existing.email,
    });
    await this.audit.record({ action: 'user.invite_sent', entity: 'user', entityId: id });
  }

  // -------------------------------------------------------------------------

  private async find(id: string) {
    const user = await this.prisma.db.user.findFirst({
      where: { id, ...realmOf().where },
      include: userInclude,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  /**
   * Roles and outlets must belong to this café (or the platform), and the assigner must already
   * hold every permission the roles give — no handing out more than you have (TC-RBAC-13).
   * Only an Owner can make someone else an Owner.
   */
  private async checkAssignments(assignments: RoleAssignment[]) {
    const realm = realmOf();
    const ctx = requestContext.require();
    const roleIds = [...new Set(assignments.map((a) => a.roleId))];
    const roles = await this.prisma.db.role.findMany({
      where: { id: { in: roleIds }, ...realm.where },
      select: {
        id: true,
        code: true,
        isSystem: true,
        permissions: { select: { permission: { select: { key: true, isActive: true } } } },
      },
    });
    if (roles.length !== roleIds.length) throw new BadRequestException('Unknown role');

    const outletIds = [
      ...new Set(assignments.map((a) => a.outletId).filter((o): o is string => !!o)),
    ];
    if (realm.kind === 'platform' && outletIds.length) {
      throw new BadRequestException('Platform roles apply everywhere; outlets are for cafés');
    }
    if (outletIds.length) {
      const count = await this.prisma.db.outlet.count({ where: { id: { in: outletIds } } });
      if (count !== outletIds.length) throw new BadRequestException('Unknown outlet');
    }
    const pairs = new Set(assignments.map((a) => `${a.roleId}:${a.outletId}`));
    if (pairs.size !== assignments.length)
      throw new BadRequestException('The same role is listed twice');

    if (!ctx.isOwner) {
      if (roles.some((r) => isSystemOwnerRole(r))) {
        throw new ForbiddenException('Only an owner can give the owner role');
      }
      const notHeld = [
        ...new Set(
          roles.flatMap((r) =>
            r.permissions
              .filter((p) => p.permission.isActive && !ctx.permissions?.has(p.permission.key))
              .map((p) => p.permission.key),
          ),
        ),
      ];
      if (notHeld.length) {
        throw new ForbiddenException({
          error: 'Forbidden',
          message: 'You can’t give a role with permissions you don’t have yourself',
          details: { notHeld },
        });
      }
    }
    return roles;
  }

  /** Only an Owner can change an Owner's account. */
  private assertCanManage(target: Pick<UserRow, 'roles'>): void {
    if (isOwnerUser(target) && !requestContext.require().isOwner) {
      throw new ForbiddenException('Only an owner can change an owner’s account');
    }
  }

  /** A café (and the platform) must always keep at least one active Owner (TC-RBAC-12). */
  private async assertNotLastOwner(userId: string): Promise<void> {
    const others = await this.prisma.db.user.count({
      where: {
        id: { not: userId },
        status: 'ACTIVE',
        ...realmOf().where,
        roles: {
          some: { role: { isSystem: true, code: { in: ['owner', 'platform_super_admin'] } } },
        },
      },
    });
    if (others === 0) {
      throw new ConflictException(
        'This is the only active owner. Make someone else an owner first.',
      );
    }
  }

  private requireCafe(): void {
    if (realmOf().kind !== 'tenant') throw new BadRequestException('PINs are only for café staff');
  }
}

function toDto(u: UserRow): UserDto {
  const now = new Date();
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    status: u.status,
    hasPassword: !!u.passwordHash,
    hasPin: !!u.pinHash,
    pinLocked: !!u.pinLockedUntil && u.pinLockedUntil > now,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    roles: u.roles.map((r) => ({
      roleId: r.roleId,
      roleName: r.role.name,
      outletId: r.outletId,
      outletName: r.outlet?.name ?? null,
    })),
  };
}
