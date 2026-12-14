/**
 * Seed / sync script (TASKS P0-13). Safe to run repeatedly.
 *
 *   pnpm db:seed
 *
 * 1. Plans and their features
 * 2. Permission catalog sync from @brewops/shared (labels edited by admins are kept)
 * 3. Platform roles + the platform super admin
 * 4. Optional demo café (SEED_DEMO_CAFE=true): outlet, GST tax classes, café roles, owner
 *
 * Runs as the schema owner (MIGRATION_DATABASE_URL), which is not subject to Row-Level Security.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from 'dotenv';
import {
  CAFE_ROLE_TEMPLATES,
  PERMISSION_CATALOG,
  PLAN_FEATURES,
  PLATFORM_ROLE_TEMPLATES,
  type PlanFeature,
  type RoleTemplate,
} from '@brewops/shared';
import { PrismaClient } from '../src/generated/prisma/client';

const rootEnv = resolve(process.cwd(), '../../.env');
if (existsSync(rootEnv)) config({ path: rootEnv, quiet: true });

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: required('MIGRATION_DATABASE_URL') }),
});

const PLANS: {
  code: string;
  name: string;
  isInternal: boolean;
  features: readonly PlanFeature[];
}[] = [
  { code: 'pilot', name: 'Pilot (all features)', isInternal: true, features: PLAN_FEATURES },
  { code: 'starter', name: 'Starter', isInternal: false, features: ['core'] },
  {
    code: 'pro',
    name: 'Pro',
    isInternal: false,
    features: ['core', 'online_ordering', 'inventory', 'reports_advanced'],
  },
];

async function seedPlans() {
  for (const plan of PLANS) {
    const saved = await prisma.plan.upsert({
      where: { code: plan.code },
      create: { code: plan.code, name: plan.name, isInternal: plan.isInternal },
      update: { name: plan.name, isInternal: plan.isInternal },
    });
    await prisma.planFeature.deleteMany({ where: { planId: saved.id } });
    await prisma.planFeature.createMany({
      data: plan.features.map((feature) => ({ planId: saved.id, feature })),
    });
  }
  console.log(`✓ plans: ${PLANS.map((p) => p.code).join(', ')}`);
}

async function syncPermissions() {
  for (const perm of PERMISSION_CATALOG) {
    await prisma.permission.upsert({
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
      // Keep labels/descriptions that platform admins edited; code owns key, scope and feature.
      update: { module: perm.module, scope: perm.scope, feature: perm.feature, isActive: true },
    });
  }
  const removed = await prisma.permission.updateMany({
    where: { isSystem: true, key: { notIn: PERMISSION_CATALOG.map((p) => p.key) } },
    data: { isActive: false },
  });
  console.log(
    `✓ permissions: ${PERMISSION_CATALOG.length} synced, ${removed.count} no longer in code marked inactive`,
  );
}

async function upsertRole(tenantId: string | null, template: RoleTemplate) {
  const existing = await prisma.role.findFirst({ where: { tenantId, code: template.code } });
  const role =
    existing ??
    (await prisma.role.create({
      data: {
        tenantId,
        code: template.code,
        name: template.name,
        description: template.description,
        isSystem: template.isSystem,
      },
    }));

  // System roles always match the template; other roles get template permissions only when first created
  // (after that they belong to the café owner).
  if (!existing || template.isSystem) {
    const permissions = await prisma.permission.findMany({
      where: { key: { in: [...template.permissions] } },
      select: { id: true },
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: permissions.map((p) => ({ roleId: role.id, permissionId: p.id })),
    });
  }
  return role;
}

async function upsertUser(input: {
  tenantId: string | null;
  name: string;
  email: string;
  password: string;
  roleId: string;
}) {
  const email = input.email.toLowerCase();
  let user = await prisma.user.findFirst({ where: { tenantId: input.tenantId, email } });
  if (!user) {
    user = await prisma.user.create({
      data: {
        tenantId: input.tenantId,
        name: input.name,
        email,
        passwordHash: await hash(input.password),
        status: 'ACTIVE',
      },
    });
  }
  const hasRole = await prisma.userRole.findFirst({
    where: { userId: user.id, roleId: input.roleId, outletId: null },
  });
  if (!hasRole) {
    await prisma.userRole.create({
      data: { tenantId: input.tenantId, userId: user.id, roleId: input.roleId },
    });
  }
  return user;
}

async function seedPlatform() {
  const roles = new Map<string, string>();
  for (const template of PLATFORM_ROLE_TEMPLATES) {
    roles.set(template.code, (await upsertRole(null, template)).id);
  }
  const admin = await upsertUser({
    tenantId: null,
    name: 'Platform Admin',
    email: required('SEED_PLATFORM_ADMIN_EMAIL'),
    password: required('SEED_PLATFORM_ADMIN_PASSWORD'),
    roleId: roles.get('platform_super_admin')!,
  });
  console.log(`✓ platform roles + super admin (${admin.email})`);
}

async function seedDemoCafe() {
  if (process.env.SEED_DEMO_CAFE !== 'true') {
    console.log('- demo café skipped (SEED_DEMO_CAFE is not "true")');
    return;
  }
  const pilot = await prisma.plan.findUniqueOrThrow({ where: { code: 'pilot' } });
  const tenant = await prisma.tenant.upsert({
    where: { slug: 'demo' },
    create: {
      slug: 'demo',
      name: 'Demo Café',
      legalName: 'Demo Café (sample data)',
      planId: pilot.id,
    },
    update: {},
  });

  const outlet =
    (await prisma.outlet.findFirst({ where: { tenantId: tenant.id, slug: 'main' } })) ??
    (await prisma.outlet.create({
      data: {
        tenantId: tenant.id,
        name: 'Main Outlet',
        slug: 'main',
        legalName: 'Demo Café (sample data)',
        addressLine1: '12, 100 Feet Road, Indiranagar',
        city: 'Bengaluru',
        stateCode: '29',
        pincode: '560038',
        // Real GSTIN and FSSAI numbers are entered by the café during onboarding.
        gstin: null,
        gstRegistrationType: 'REGULAR',
        pricesIncludeTax: true,
        invoicePrefix: 'DM1',
      },
    }));

  for (const tax of [
    { name: 'GST 5% (restaurant service)', rateBp: 500, sacHsnCode: '996331', isDefault: true },
    { name: 'Exempt', rateBp: 0, sacHsnCode: '996331', isDefault: false },
  ]) {
    await prisma.taxClass.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: tax.name } },
      create: { tenantId: tenant.id, ...tax },
      update: {},
    });
  }

  const roles = new Map<string, string>();
  for (const template of CAFE_ROLE_TEMPLATES) {
    roles.set(template.code, (await upsertRole(tenant.id, template)).id);
  }
  const owner = await upsertUser({
    tenantId: tenant.id,
    name: 'Demo Owner',
    email: required('SEED_DEMO_OWNER_EMAIL'),
    password: required('SEED_DEMO_OWNER_PASSWORD'),
    roleId: roles.get('owner')!,
  });
  console.log(`✓ demo café "${tenant.slug}" with outlet "${outlet.slug}", owner ${owner.email}`);
}

async function main() {
  await seedPlans();
  await syncPermissions();
  await seedPlatform();
  await seedDemoCafe();
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
