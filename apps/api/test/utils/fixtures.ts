import type { NestExpressApplication } from '@nestjs/platform-express';
import { PLAN_FEATURES, type OutletInput } from '@brewops/shared';
import type Redis from 'ioredis';
import request from 'supertest';
import { runAsPlatform } from '../../src/common/context/request-context';
import { hashSecret } from '../../src/common/security/crypto';
import { PermissionCatalogService } from '../../src/modules/rbac/permission-catalog.service';
import { PlatformService } from '../../src/modules/platform/platform.module';
import { REDIS } from '../../src/modules/redis/redis.module';
import { ownerPool, resetDatabase } from './db';

export const PASSWORD = 'Correct-Horse-42';
export const host = (sub: string) => `${sub}.brewops.test`;

/** Empty database and Redis, then the permission catalog, plans and a platform super admin. */
export async function bootstrap(app: NestExpressApplication): Promise<{ platformAdminId: string }> {
  await resetDatabase();
  await app.get<Redis>(REDIS).flushdb();
  await app.get(PermissionCatalogService).sync();
  for (const [code, features] of [
    ['pilot', PLAN_FEATURES],
    ['starter', ['core']],
  ] as const) {
    const { rows } = await ownerPool.query<{ id: string }>(
      `INSERT INTO plans (id, code, name, updated_at) VALUES (gen_random_uuid(), $1, $1, now()) RETURNING id`,
      [code],
    );
    for (const feature of features) {
      await ownerPool.query(`INSERT INTO plan_features (plan_id, feature) VALUES ($1, $2)`, [
        rows[0]!.id,
        feature,
      ]);
    }
  }
  const role = await ownerPool.query<{ id: string }>(
    `INSERT INTO roles (id, tenant_id, code, name, is_system, updated_at)
     VALUES (gen_random_uuid(), NULL, 'platform_super_admin', 'Platform Super Admin', true, now()) RETURNING id`,
  );
  await ownerPool.query(
    `INSERT INTO role_permissions (role_id, permission_id)
     SELECT $1, id FROM permissions WHERE scope = 'PLATFORM'`,
    [role.rows[0]!.id],
  );
  const platformAdminId = await insertUser({
    tenantId: null,
    name: 'Platform Admin',
    email: 'admin@platform.test',
    password: PASSWORD,
  });
  await ownerPool.query(
    `INSERT INTO user_roles (id, tenant_id, user_id, role_id) VALUES (gen_random_uuid(), NULL, $1, $2)`,
    [platformAdminId, role.rows[0]!.id],
  );
  return { platformAdminId };
}

export function outletInput(overrides: Partial<OutletInput> = {}): OutletInput {
  return {
    name: 'Main',
    legalName: 'Test Cafe LLP',
    addressLine1: '1 MG Road',
    city: 'Bengaluru',
    stateCode: '29',
    pincode: '560001',
    gstRegistrationType: 'UNREGISTERED',
    pricesIncludeTax: true,
    invoicePrefix: 'MN1',
    serviceChargeEnabled: false,
    serviceChargeBp: 0,
    acceptsOnlineOrders: false,
    acceptsTableOrders: false,
    autoAcceptOnline: false,
    openingHours: {},
    ...overrides,
  };
}

export interface Cafe {
  slug: string;
  tenantId: string;
  outletId: string;
  ownerId: string;
  ownerEmail: string;
  roles: Record<string, string>;
}

/** A café exactly as the platform creates it (outlet, role templates, owner), owner password set. */
export async function createCafe(
  app: NestExpressApplication,
  slug: string,
  planCode = 'pilot',
): Promise<Cafe> {
  const ownerEmail = `owner@${slug}.test`;
  const tenant = await runAsPlatform(() =>
    app.get(PlatformService).createTenant({
      name: `Café ${slug}`,
      slug,
      planCode,
      owner: { name: `Owner ${slug}`, email: ownerEmail },
      outlet: outletInput(),
    }),
  );
  const { rows: owner } = await ownerPool.query<{ id: string }>(
    `UPDATE users SET password_hash = $1, status = 'ACTIVE' WHERE tenant_id = $2 AND email = $3 RETURNING id`,
    [await hashSecret(PASSWORD), tenant.id, ownerEmail],
  );
  const { rows: outlet } = await ownerPool.query<{ id: string }>(
    `SELECT id FROM outlets WHERE tenant_id = $1`,
    [tenant.id],
  );
  const { rows: roles } = await ownerPool.query<{ id: string; code: string }>(
    `SELECT id, code FROM roles WHERE tenant_id = $1`,
    [tenant.id],
  );
  return {
    slug,
    tenantId: tenant.id,
    outletId: outlet[0]!.id,
    ownerId: owner[0]!.id,
    ownerEmail,
    roles: Object.fromEntries(roles.map((r) => [r.code, r.id])),
  };
}

export async function insertUser(input: {
  tenantId: string | null;
  name: string;
  email?: string;
  password?: string;
  pin?: string;
}): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO users (id, tenant_id, name, email, password_hash, pin_hash, status, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'ACTIVE', now()) RETURNING id`,
    [
      input.tenantId,
      input.name,
      input.email ?? null,
      input.password ? await hashSecret(input.password) : null,
      input.pin ? await hashSecret(input.pin) : null,
    ],
  );
  return rows[0]!.id;
}

/** Adds a staff member with roles (by id) — written directly, as if the owner created them. */
export async function addStaff(
  cafe: Cafe,
  input: {
    name: string;
    email?: string;
    pin?: string;
    roles: { roleId: string; outletId?: string | null }[];
  },
): Promise<string> {
  const id = await insertUser({
    tenantId: cafe.tenantId,
    name: input.name,
    email: input.email,
    password: input.email ? PASSWORD : undefined,
    pin: input.pin,
  });
  for (const role of input.roles) {
    await ownerPool.query(
      `INSERT INTO user_roles (id, tenant_id, user_id, role_id, outlet_id) VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
      [cafe.tenantId, id, role.roleId, role.outletId ?? null],
    );
  }
  return id;
}

export async function addOutlet(cafe: Cafe, name: string, prefix: string): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO outlets (id, tenant_id, name, slug, legal_name, address_line1, city, state_code, pincode, invoice_prefix, updated_at)
     VALUES (gen_random_uuid(), $1, $2, lower($3), $2, 'Street 1', 'Bengaluru', '29', '560001', $3, now()) RETURNING id`,
    [cafe.tenantId, name, prefix],
  );
  return rows[0]!.id;
}

export async function login(
  app: NestExpressApplication,
  sub: string,
  email: string,
  password = PASSWORD,
): Promise<{ token: string; refreshCookie: string }> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .set('Host', host(sub))
    .send({ email, password })
    .expect(200);
  return { token: res.body.accessToken as string, refreshCookie: cookieFrom(res, 'brewops_rt')! };
}

/** `name=value` from a response's Set-Cookie headers. */
export function cookieFrom(res: request.Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith(`${name}=`))?.split(';')[0];
}

/** Authenticated request helper bound to one café host and token. */
export function as(app: NestExpressApplication, sub: string, token: string, outletId?: string) {
  const server = app.getHttpServer();
  const prep = (r: request.Test) => {
    r.set('Host', host(sub)).set('Authorization', `Bearer ${token}`);
    if (outletId) r.set('X-Outlet-Id', outletId);
    return r;
  };
  return {
    get: (url: string) => prep(request(server).get(`/api/v1${url}`)),
    post: (url: string, body?: object) => prep(request(server).post(`/api/v1${url}`)).send(body),
    patch: (url: string, body?: object) => prep(request(server).patch(`/api/v1${url}`)).send(body),
    put: (url: string, body?: object) => prep(request(server).put(`/api/v1${url}`)).send(body),
    delete: (url: string) => prep(request(server).delete(`/api/v1${url}`)),
  };
}

/** Registers a browser as a POS for an outlet; returns its device cookie. */
export async function registerDevice(
  app: NestExpressApplication,
  sub: string,
  ownerToken: string,
  outletId: string,
  name = 'Counter tablet',
): Promise<string> {
  const res = await as(app, sub, ownerToken).post('/devices', { outletId, name }).expect(201);
  return cookieFrom(res, 'brewops_device')!;
}

/** Signs a staff member in with their PIN on a registered POS device (session locked to it). */
export async function pinSession(
  app: NestExpressApplication,
  sub: string,
  deviceCookie: string,
  userId: string,
  pin: string,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/v1/auth/pin-login')
    .set('Host', host(sub))
    .set('Cookie', deviceCookie)
    .send({ userId, pin })
    .expect(200);
  return res.body.accessToken as string;
}
