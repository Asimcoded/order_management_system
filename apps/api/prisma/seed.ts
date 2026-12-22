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
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from 'dotenv';
import {
  CAFE_ROLE_TEMPLATES,
  DEFAULT_TAX_CLASSES,
  PERMISSION_CATALOG,
  PLAN_FEATURES,
  PLATFORM_ROLE_TEMPLATES,
  siteContentSchema,
  type PlanFeature,
  type RoleTemplate,
} from '@brewops/shared';
import { SecretBox } from '../src/common/security/secret-box';
import { loadEnv } from '../src/config/env';
import { PrismaClient } from '../src/generated/prisma/client';
import { syncPermissionCatalog } from '../src/modules/rbac/catalog-sync';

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
  const result = await syncPermissionCatalog(prisma, PERMISSION_CATALOG);
  console.log(
    `✓ permissions: ${result.synced} synced, ${result.deactivated} no longer in code marked inactive`,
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
        maxDiscountBp: template.maxDiscountBp ?? null,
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

  await connectSimulator(tenant.id, outlet.id);

  for (const tax of DEFAULT_TAX_CLASSES) {
    await prisma.taxClass.upsert({
      where: { tenantId_name: { tenantId: tenant.id, name: tax.name } },
      create: { tenantId: tenant.id, ...tax },
      update: {},
    });
  }

  await seedDemoMenu(tenant.id, outlet.id);
  await seedDemoInventory(tenant.id, outlet.id);
  await seedDemoSite(tenant.id);

  const roles = new Map<string, string>();
  for (const template of CAFE_ROLE_TEMPLATES) {
    roles.set(template.code, (await upsertRole(tenant.id, template)).id);
  }
  // Roles aren't changed after they are made, but this sample café should show new features
  const acceptOnline = await prisma.permission.findUniqueOrThrow({
    where: { key: 'orders.accept_online' },
  });
  await prisma.rolePermission.createMany({
    data: ['manager', 'cashier'].map((code) => ({
      roleId: roles.get(code)!,
      permissionId: acceptOnline.id,
    })),
    skipDuplicates: true,
  });
  const owner = await upsertUser({
    tenantId: tenant.id,
    name: 'Demo Owner',
    email: required('SEED_DEMO_OWNER_EMAIL'),
    password: required('SEED_DEMO_OWNER_PASSWORD'),
    roleId: roles.get('owner')!,
  });
  console.log(`✓ demo café "${tenant.slug}" with outlet "${outlet.slug}", owner ${owner.email}`);
}

/** A small sample menu and six tables, only if the demo café has no menu yet. */
/** With the local payment simulator configured, the demo café takes online orders right away. */
async function connectSimulator(tenantId: string, outletId: string) {
  const env = loadEnv();
  if (!/^http:\/\/localhost:/.test(env.RAZORPAY_API_URL)) return;
  if (await prisma.tenantPaymentConfig.findFirst({ where: { tenantId } })) return;
  const secrets = new SecretBox(env);
  await prisma.tenantPaymentConfig.create({
    data: {
      tenantId,
      mode: 'TEST',
      keyId: 'rzp_test_simulator',
      keySecretEnc: secrets.seal('simulator-key-secret', tenantId),
      webhookSecretEnc: secrets.seal('simulator-webhook-secret', tenantId),
      isActive: true,
    },
  });
  await prisma.outlet.update({
    where: { id: outletId },
    data: { acceptsOnlineOrders: true, acceptsTableOrders: true },
  });
  console.log('✓ demo café connected to the payment simulator');
}

async function seedDemoMenu(tenantId: string, outletId: string) {
  if (await prisma.category.count({ where: { tenantId } })) {
    console.log('- demo menu already present');
    return;
  }
  const gst = await prisma.taxClass.findFirstOrThrow({ where: { tenantId, isDefault: true } });
  const group = async (
    name: string,
    minSelect: number,
    maxSelect: number,
    options: [string, number][],
  ) =>
    prisma.modifierGroup.create({
      data: {
        tenantId,
        name,
        minSelect,
        maxSelect,
        modifiers: {
          create: options.map(([optionName, pricePaise], sortOrder) => ({
            tenantId,
            name: optionName,
            pricePaise,
            sortOrder,
          })),
        },
      },
    });
  const milk = await group('Milk', 0, 1, [
    ['Regular milk', 0],
    ['Oat milk', 4000],
    ['Almond milk', 5000],
  ]);
  const shots = await group('Extra shot', 0, 2, [['Espresso shot', 4000]]);

  type Item = {
    name: string;
    price: number;
    diet?: 'VEG' | 'EGG' | 'NON_VEG';
    description?: string;
    allergens?: string[];
    sizes?: [string, number][];
    groups?: string[];
  };
  const menu: { name: string; from?: string; to?: string; items: Item[] }[] = [
    {
      name: 'Coffee',
      items: [
        {
          name: 'Cappuccino',
          price: 16000,
          allergens: ['milk'],
          sizes: [
            ['Regular', 0],
            ['Large', 4000],
          ],
          groups: [milk.id, shots.id],
        },
        {
          name: 'Café latte',
          price: 17000,
          allergens: ['milk'],
          sizes: [
            ['Regular', 0],
            ['Large', 4000],
          ],
          groups: [milk.id, shots.id],
        },
        { name: 'Americano', price: 13000, groups: [shots.id] },
        { name: 'South Indian filter coffee', price: 9000, allergens: ['milk'] },
      ],
    },
    {
      name: 'Breakfast',
      from: '07:00',
      to: '11:00',
      items: [
        {
          name: 'Masala omelette',
          price: 18000,
          diet: 'EGG',
          allergens: ['egg'],
          description: 'Two eggs, onion, tomato, green chilli; with toast',
        },
        {
          name: 'Avocado toast',
          price: 26000,
          allergens: ['gluten'],
          description: 'Sourdough, smashed avocado, chilli flakes',
        },
      ],
    },
    {
      name: 'Bakes',
      items: [
        { name: 'Butter croissant', price: 12000, allergens: ['gluten', 'milk'] },
        {
          name: 'Chocolate brownie',
          price: 14000,
          diet: 'EGG',
          allergens: ['gluten', 'milk', 'egg'],
        },
        { name: 'Chicken puff', price: 9000, diet: 'NON_VEG', allergens: ['gluten'] },
      ],
    },
  ];

  for (const [categoryOrder, category] of menu.entries()) {
    const created = await prisma.category.create({
      data: {
        tenantId,
        name: category.name,
        sortOrder: categoryOrder,
        availableFrom: category.from ?? null,
        availableTo: category.to ?? null,
      },
    });
    for (const [itemOrder, item] of category.items.entries()) {
      await prisma.menuItem.create({
        data: {
          tenantId,
          categoryId: created.id,
          name: item.name,
          description: item.description ?? null,
          pricePaise: item.price,
          taxClassId: gst.id,
          dietType: item.diet ?? 'VEG',
          allergens: item.allergens ?? [],
          sortOrder: itemOrder,
          variants: {
            create: (item.sizes ?? []).map(([name, priceDeltaPaise], sortOrder) => ({
              tenantId,
              name,
              priceDeltaPaise,
              sortOrder,
            })),
          },
          modifierGroups: {
            create: (item.groups ?? []).map((modifierGroupId, sortOrder) => ({
              tenantId,
              modifierGroupId,
              sortOrder,
            })),
          },
        },
      });
    }
  }

  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const code = () => Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
  await prisma.diningTable.createMany({
    data: [1, 2, 3, 4, 5, 6].map((n) => ({
      tenantId,
      outletId,
      name: `T${n}`,
      code: code(),
      seats: n <= 4 ? 2 : 4,
      sortOrder: n - 1,
    })),
  });
  console.log('✓ demo menu (3 categories, 9 items) and tables T1–T6');
}

/** Ingredients, stock and recipes for the sample menu, only if the demo café has none yet. */
/** Words only: the café adds its own photos in the dashboard */
async function seedDemoSite(tenantId: string) {
  if (await prisma.site.findUnique({ where: { tenantId } })) {
    console.log('- demo website already present');
    return;
  }
  const content = siteContentSchema.parse({
    theme: { color: '#1f5c4d', font: 'modern' },
    hero: { subtitle: 'Filter coffee, espresso and all-day breakfast.' },
    about: {
      title: 'Coffee first, then everything else',
      text: 'This is the demo café. Write here how yours started, where your beans come from and what guests come back for.\n\nYou can change every word, colour and picture on this page in the dashboard, under Website.',
    },
  });
  await prisma.site.create({ data: { tenantId, content, version: 1 } });
  console.log('✓ demo website');
}

async function seedDemoInventory(tenantId: string, outletId: string) {
  if (await prisma.ingredient.count({ where: { tenantId } })) {
    console.log('- demo inventory already present');
    return;
  }
  // name, unit, on hand, reorder level, paise per unit
  const stock = [
    ['Coffee beans', 'G', 5000, 1000, 90],
    ['Milk', 'ML', 20000, 5000, 6.4],
    ['Oat milk', 'ML', 6000, 1000, 28],
    ['Almond milk', 'ML', 4000, 1000, 30],
    ['Paper cup', 'PCS', 400, 100, 350],
    ['Eggs', 'PCS', 60, 12, 750],
    ['Bread slices', 'PCS', 60, 12, 500],
    ['Butter croissant', 'PCS', 24, 6, 4500],
  ] as const;
  const ids = new Map<string, string>();
  for (const [name, unit, quantity, reorderLevel, costPaise] of stock) {
    const { id } = await prisma.ingredient.create({
      data: { tenantId, name, unit, reorderLevel, costPaise },
    });
    ids.set(name, id);
    await prisma.stockLevel.create({
      data: { tenantId, outletId, ingredientId: id, quantity, tracked: true, version: 1 },
    });
    await prisma.stockMovement.create({
      data: {
        tenantId,
        outletId,
        ingredientId: id,
        change: quantity,
        balanceAfter: quantity,
        reason: 'OPENING',
        costPaise,
      },
    });
  }
  const recipes: Record<string, [string, number][]> = {
    Cappuccino: [
      ['Coffee beans', 18],
      ['Milk', 150],
      ['Paper cup', 1],
    ],
    'Café latte': [
      ['Coffee beans', 18],
      ['Milk', 200],
      ['Paper cup', 1],
    ],
    Americano: [
      ['Coffee beans', 18],
      ['Paper cup', 1],
    ],
    'South Indian filter coffee': [
      ['Coffee beans', 15],
      ['Milk', 100],
    ],
    'Masala omelette': [
      ['Eggs', 2],
      ['Bread slices', 2],
    ],
    'Butter croissant': [['Butter croissant', 1]],
  };
  const largeMilk: Record<string, number> = { Cappuccino: 220, 'Café latte': 300 };
  const items = await prisma.menuItem.findMany({
    where: { tenantId, archivedAt: null, name: { in: Object.keys(recipes) } },
    include: { variants: { where: { archivedAt: null, name: 'Large' } } },
  });
  for (const item of items) {
    await prisma.recipeLine.createMany({
      data: recipes[item.name]!.map(([name, quantity]) => ({
        tenantId,
        menuItemId: item.id,
        ingredientId: ids.get(name)!,
        quantity,
      })),
    });
    const quantity = largeMilk[item.name];
    const large = item.variants[0];
    if (quantity && large) {
      await prisma.recipeLine.create({
        data: { tenantId, variantId: large.id, ingredientId: ids.get('Milk')!, quantity },
      });
    }
  }
  const options = await prisma.modifier.findMany({
    where: {
      tenantId,
      archivedAt: null,
      name: { in: ['Oat milk', 'Almond milk', 'Espresso shot'] },
    },
  });
  for (const option of options) {
    const shot = option.name === 'Espresso shot';
    await prisma.recipeLine.create({
      data: {
        tenantId,
        modifierId: option.id,
        ingredientId: ids.get(shot ? 'Coffee beans' : option.name)!,
        quantity: shot ? 18 : 0,
        replacesIngredientId: shot ? null : ids.get('Milk')!,
      },
    });
  }
  console.log('✓ demo inventory (8 ingredients, 6 recipes)');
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
