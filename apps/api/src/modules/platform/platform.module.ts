import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CAFE_ROLE_TEMPLATES,
  createCustomPermissionSchema,
  createTenantSchema,
  DEFAULT_TAX_CLASSES,
  planFeaturesSchema,
  updatePermissionSchema,
  type CreateTenantInput,
  type PermissionDto,
  type PlanDto,
  type PlanFeature,
  type TenantSummaryDto,
} from '@brewops/shared';
import { z } from 'zod';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { SessionsService } from '../auth/sessions.service';
import { outletCreateData } from '../outlets/outlets.module';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { RequirePermissions } from '../rbac/access.decorators';
import { PermissionResolverService } from '../rbac/permission-resolver.service';

const tenantStatusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });
const tenantPlanSchema = z.object({ planCode: z.string().trim().min(1).max(40) });

/**
 * Platform administration (TASKS P1-12). Only reachable by platform users on the admin host,
 * where the database runs in platform mode — every query here names its café explicitly.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
    private readonly resolver: PermissionResolverService,
    private readonly auth: AuthService,
  ) {}

  // --- Cafés ---------------------------------------------------------------

  async listTenants(): Promise<TenantSummaryDto[]> {
    const tenants = await this.prisma.db.tenant.findMany({
      include: { plan: { select: { code: true } } },
      orderBy: { createdAt: 'desc' },
    });
    // Counted through the row-level-secured tables themselves (platform mode), not via relations
    // on `tenants`, so the database applies the platform setting.
    const [outlets, users] = await Promise.all([
      this.prisma.db.outlet.groupBy({ by: ['tenantId'], _count: { _all: true } }),
      this.prisma.db.user.groupBy({
        by: ['tenantId'],
        where: { tenantId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const outletCount = new Map(outlets.map((o) => [o.tenantId, o._count._all]));
    const userCount = new Map(users.map((u) => [u.tenantId, u._count._all]));
    return tenants.map((t) => ({
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      planCode: t.plan.code,
      outletCount: outletCount.get(t.id) ?? 0,
      userCount: userCount.get(t.id) ?? 0,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  /**
   * Café, first outlet, role templates and owner — all in one transaction, so a failure
   * part-way leaves nothing behind (TC-SAAS-01). The owner then gets an invitation email.
   */
  async createTenant(input: CreateTenantInput): Promise<TenantSummaryDto> {
    const plan = await this.prisma.db.plan.findUnique({ where: { code: input.planCode } });
    if (!plan) throw new BadRequestException('Unknown plan');

    const { tenant, owner } = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          const tenant = await tx.tenant.create({
            data: {
              slug: input.slug,
              name: input.name,
              legalName: input.outlet.legalName,
              planId: plan.id,
            },
          });
          await tx.outlet.create({ data: await outletCreateData(tx, input.outlet, tenant.id) });
          await tx.taxClass.createMany({
            data: DEFAULT_TAX_CLASSES.map((tax) => ({ tenantId: tenant.id, ...tax })),
          });
          const ownerRoleId = await this.createRolesFromTemplates(tx, tenant.id);
          const owner = await tx.user.create({
            data: {
              tenantId: tenant.id,
              name: input.owner.name,
              email: input.owner.email,
              status: 'INVITED',
            },
          });
          await tx.userRole.create({
            data: { tenantId: tenant.id, userId: owner.id, roleId: ownerRoleId },
          });
          await this.audit.record(
            {
              action: 'tenant.create',
              entity: 'tenant',
              entityId: tenant.id,
              tenantId: null,
              after: { slug: tenant.slug, name: tenant.name, plan: plan.code, owner: owner.email },
            },
            tx,
          );
          return { tenant, owner };
        }),
      'This café address (slug) is already taken',
    );

    await this.auth.sendInvite(
      { id: owner.id, tenantId: tenant.id, name: owner.name, email: owner.email! },
      tenant.slug,
    );
    return (await this.listTenants()).find((t) => t.id === tenant.id)!;
  }

  /** Copies the café role templates (Owner, Admin, Manager, ...). Returns the Owner role id. */
  async createRolesFromTemplates(tx: TransactionClient, tenantId: string): Promise<string> {
    const permissions = await tx.permission.findMany({
      where: { scope: 'TENANT', isActive: true },
      select: { id: true, key: true },
    });
    const idByKey = new Map(permissions.map((p) => [p.key, p.id]));
    let ownerRoleId = '';
    for (const template of CAFE_ROLE_TEMPLATES) {
      const role = await tx.role.create({
        data: {
          tenantId,
          code: template.code,
          name: template.name,
          description: template.description,
          isSystem: template.isSystem,
          maxDiscountBp: template.maxDiscountBp ?? null,
        },
      });
      // The Owner gets every active café permission (custom ones too)
      const ids = template.isSystem
        ? permissions.map((p) => p.id)
        : template.permissions.map((key) => idByKey.get(key)).filter((id): id is string => !!id);
      await tx.rolePermission.createMany({
        data: ids.map((permissionId) => ({ roleId: role.id, permissionId })),
      });
      if (template.code === 'owner') ownerRoleId = role.id;
    }
    return ownerRoleId;
  }

  /** Suspending signs every café user out; the café's addresses answer "temporarily unavailable". */
  async setTenantStatus(id: string, status: 'ACTIVE' | 'SUSPENDED'): Promise<TenantSummaryDto> {
    const tenant = await this.findTenant(id);
    await this.prisma.db.tenant.update({ where: { id }, data: { status } });
    const sessions =
      status === 'SUSPENDED' ? await this.sessions.revokeAllForTenant(id, 'tenant_suspended') : 0;
    await this.audit.record({
      action: status === 'SUSPENDED' ? 'tenant.suspend' : 'tenant.reactivate',
      entity: 'tenant',
      entityId: id,
      tenantId: null,
      before: { status: tenant.status },
      after: { status, sessionsEnded: sessions },
    });
    return (await this.listTenants()).find((t) => t.id === id)!;
  }

  async setTenantPlan(id: string, planCode: string): Promise<TenantSummaryDto> {
    const tenant = await this.findTenant(id);
    const plan = await this.prisma.db.plan.findUnique({ where: { code: planCode } });
    if (!plan) throw new BadRequestException('Unknown plan');
    await this.prisma.db.tenant.update({ where: { id }, data: { planId: plan.id } });
    await this.resolver.invalidateTenant(id);
    await this.audit.record({
      action: 'tenant.plan',
      entity: 'tenant',
      entityId: id,
      tenantId: null,
      before: { planId: tenant.planId },
      after: { plan: plan.code },
    });
    return (await this.listTenants()).find((t) => t.id === id)!;
  }

  private async findTenant(id: string) {
    const tenant = await this.prisma.db.tenant.findUnique({ where: { id } });
    if (!tenant) throw new NotFoundException('Café not found');
    return tenant;
  }

  // --- Plans ----------------------------------------------------------------

  async listPlans(): Promise<PlanDto[]> {
    const plans = await this.prisma.db.plan.findMany({
      include: { features: true, _count: { select: { tenants: true } } },
      orderBy: { pricePaise: 'asc' },
    });
    return plans.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      isInternal: p.isInternal,
      features: p.features.map((f) => f.feature as PlanFeature),
      tenantCount: p._count.tenants,
    }));
  }

  async setPlanFeatures(id: string, features: PlanFeature[]): Promise<PlanDto> {
    const plan = await this.prisma.db.plan.findUnique({
      where: { id },
      include: { features: true },
    });
    if (!plan) throw new NotFoundException('Plan not found');
    await this.prisma.transaction(async (tx) => {
      await tx.planFeature.deleteMany({ where: { planId: id } });
      await tx.planFeature.createMany({
        data: [...new Set(features)].map((feature) => ({ planId: id, feature })),
      });
      await this.audit.record(
        {
          action: 'plan.features',
          entity: 'plan',
          entityId: id,
          tenantId: null,
          before: plan.features.map((f) => f.feature),
          after: features,
        },
        tx,
      );
    });
    await this.resolver.invalidateAll();
    return (await this.listPlans()).find((p) => p.id === id)!;
  }

  // --- Permission catalog -----------------------------------------------------

  async listPermissions(): Promise<PermissionDto[]> {
    const perms = await this.prisma.db.permission.findMany({
      orderBy: [{ scope: 'asc' }, { module: 'asc' }, { key: 'asc' }],
    });
    return perms.map(toPermissionDto);
  }

  /** Labels and descriptions are editable; keys never. Only custom permissions can be switched off. */
  async updatePermission(
    id: string,
    input: { label?: string; description?: string; isActive?: boolean },
  ): Promise<PermissionDto> {
    const perm = await this.prisma.db.permission.findUnique({ where: { id } });
    if (!perm) throw new NotFoundException('Permission not found');
    if (input.isActive !== undefined && perm.isSystem && input.isActive !== perm.isActive) {
      throw new ConflictException(
        'Built-in permissions are switched on and off by the code catalog',
      );
    }
    const updated = await this.prisma.db.permission.update({ where: { id }, data: input });
    await this.audit.record({
      action: 'permission.update',
      entity: 'permission',
      entityId: id,
      tenantId: null,
      before: { label: perm.label, description: perm.description, isActive: perm.isActive },
      after: input,
    });
    if (input.isActive !== undefined) await this.resolver.invalidateAll();
    return toPermissionDto(updated);
  }

  async createCustomPermission(
    input: z.infer<typeof createCustomPermissionSchema>,
  ): Promise<PermissionDto> {
    const perm = await conflictOnDuplicate(
      () =>
        this.prisma.db.permission.create({
          data: { ...input, scope: 'TENANT', isSystem: false },
        }),
      'A permission with this key already exists',
    );
    await this.audit.record({
      action: 'permission.create',
      entity: 'permission',
      entityId: perm.id,
      tenantId: null,
      after: input,
    });
    await this.resolver.invalidateAll();
    return toPermissionDto(perm);
  }
}

function toPermissionDto(p: {
  id: string;
  key: string;
  module: string;
  scope: 'PLATFORM' | 'TENANT';
  feature: string;
  label: string;
  description: string;
  isSystem: boolean;
  isActive: boolean;
}): PermissionDto {
  return {
    id: p.id,
    key: p.key,
    module: p.module,
    scope: p.scope,
    feature: p.feature,
    label: p.label,
    description: p.description,
    isSystem: p.isSystem,
    isActive: p.isActive,
  };
}

@ApiTags('platform')
@Controller('platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @RequirePermissions('platform.tenants.view')
  @Get('tenants')
  tenants(): Promise<TenantSummaryDto[]> {
    return this.platform.listTenants();
  }

  @RequirePermissions('platform.tenants.manage')
  @Post('tenants')
  createTenant(
    @Body(new ZodValidationPipe(createTenantSchema)) body: CreateTenantInput,
  ): Promise<TenantSummaryDto> {
    return this.platform.createTenant(body);
  }

  @RequirePermissions('platform.tenants.manage')
  @Patch('tenants/:id/status')
  setStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(tenantStatusSchema)) body: { status: 'ACTIVE' | 'SUSPENDED' },
  ): Promise<TenantSummaryDto> {
    return this.platform.setTenantStatus(id, body.status);
  }

  @RequirePermissions('platform.tenants.manage')
  @Patch('tenants/:id/plan')
  setPlan(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(tenantPlanSchema)) body: { planCode: string },
  ): Promise<TenantSummaryDto> {
    return this.platform.setTenantPlan(id, body.planCode);
  }

  @RequirePermissions('platform.tenants.view')
  @Get('plans')
  plans(): Promise<PlanDto[]> {
    return this.platform.listPlans();
  }

  @RequirePermissions('platform.plans.manage')
  @Put('plans/:id/features')
  setFeatures(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(planFeaturesSchema)) body: { features: PlanFeature[] },
  ): Promise<PlanDto> {
    return this.platform.setPlanFeatures(id, body.features);
  }

  @RequirePermissions('platform.permissions.manage')
  @Get('permissions')
  permissions(): Promise<PermissionDto[]> {
    return this.platform.listPermissions();
  }

  @RequirePermissions('platform.permissions.manage')
  @Patch('permissions/:id')
  updatePermission(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updatePermissionSchema))
    body: { label?: string; description?: string; isActive?: boolean },
  ): Promise<PermissionDto> {
    return this.platform.updatePermission(id, body);
  }

  @RequirePermissions('platform.permissions.manage')
  @Post('permissions')
  createPermission(
    @Body(new ZodValidationPipe(createCustomPermissionSchema))
    body: z.infer<typeof createCustomPermissionSchema>,
  ): Promise<PermissionDto> {
    return this.platform.createCustomPermission(body);
  }
}

@Module({ controllers: [PlatformController], providers: [PlatformService] })
export class PlatformModule {}
