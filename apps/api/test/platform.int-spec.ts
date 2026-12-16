import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { MailService } from '../src/modules/mail/mail.service';
import { PlatformService } from '../src/modules/platform/platform.module';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import { PASSWORD, as, bootstrap, createCafe, host, login, outletInput } from './utils/fixtures';

describe('Platform administration (TASKS P1-12)', () => {
  let app: NestExpressApplication;
  let admin: ReturnType<typeof as>;
  let sent: string[];

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await bootstrap(app);
    admin = as(app, 'admin', (await login(app, 'admin', 'admin@platform.test')).token);
    sent = [];
    jest
      .spyOn(app.get(MailService), 'send')
      .mockImplementation(async (m) => void sent.push(m.text));
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  const newCafe = {
    name: 'Bean There',
    slug: 'bean-there',
    planCode: 'pilot',
    owner: { name: 'Riya', email: 'riya@beanthere.in' },
    outlet: outletInput({ name: 'Koramangala', invoicePrefix: 'KR1' }),
  };
  const count = async (table: string) =>
    Number((await ownerPool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

  it('TC-SAAS-01 creates café, outlet, roles and owner together, and emails the owner', async () => {
    const res = await admin.post('/platform/tenants', newCafe).expect(201);
    expect(res.body).toMatchObject({
      slug: 'bean-there',
      status: 'ACTIVE',
      planCode: 'pilot',
      outletCount: 1,
      userCount: 1,
    });
    const { rows: roles } = await ownerPool.query(
      `SELECT code FROM roles WHERE tenant_id = $1 ORDER BY code`,
      [res.body.id],
    );
    expect(roles.map((r) => r.code)).toEqual([
      'admin',
      'barista',
      'cashier',
      'manager',
      'owner',
      'store_keeper',
    ]);
    expect(sent[0]).toContain('http://bean-there.brewops.test/accept-invite?token=');

    await admin.post('/platform/tenants', newCafe).expect(409);
    await admin.post('/platform/tenants', { ...newCafe, slug: 'admin' }).expect(400); // reserved
  });

  it('TC-SAAS-01 a failure half-way leaves nothing behind', async () => {
    jest
      .spyOn(app.get(PlatformService), 'createRolesFromTemplates')
      .mockRejectedValueOnce(new Error('boom'));
    const before = await Promise.all(['tenants', 'outlets', 'roles', 'users'].map(count));
    await admin.post('/platform/tenants', newCafe).expect(500);
    expect(await Promise.all(['tenants', 'outlets', 'roles', 'users'].map(count))).toEqual(before);
  });

  it('TC-SAAS-02 suspending signs staff out and blocks the café; reactivating restores it', async () => {
    const cafe = await createCafe(app, 'alpha');
    const { token } = await login(app, 'alpha', cafe.ownerEmail);
    await admin
      .patch(`/platform/tenants/${cafe.tenantId}/status`, { status: 'SUSPENDED' })
      .expect(200);

    const blocked = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: cafe.ownerEmail, password: PASSWORD })
      .expect(403);
    expect(blocked.body.message).toMatch(/temporarily unavailable/);

    await admin
      .patch(`/platform/tenants/${cafe.tenantId}/status`, { status: 'ACTIVE' })
      .expect(200);
    await as(app, 'alpha', token).get('/auth/me').expect(401); // old session stays ended
    await login(app, 'alpha', cafe.ownerEmail);
  });

  it('plans: changing features changes café permissions at once', async () => {
    const cafe = await createCafe(app, 'alpha');
    const ownerClient = as(app, 'alpha', (await login(app, 'alpha', cafe.ownerEmail)).token);
    expect((await ownerClient.get('/auth/me')).body.permissions).toContain('inventory.view');

    const plans = await admin.get('/platform/plans').expect(200);
    const pilot = plans.body.find((p: { code: string }) => p.code === 'pilot');
    await admin.put(`/platform/plans/${pilot.id}/features`, { features: ['core'] }).expect(200);
    expect((await ownerClient.get('/auth/me')).body.permissions).not.toContain('inventory.view');
    await admin
      .put(`/platform/plans/${pilot.id}/features`, { features: ['inventory'] })
      .expect(400);
  });

  it('permission catalog: labels editable, built-in keys not switchable, custom permissions', async () => {
    const perms = await admin.get('/platform/permissions').expect(200);
    const refund = perms.body.find((p: { key: string }) => p.key === 'orders.refund');
    await admin.patch(`/platform/permissions/${refund.id}`, { label: 'Refund money' }).expect(200);
    await admin.patch(`/platform/permissions/${refund.id}`, { isActive: false }).expect(409);
    await admin
      .post('/platform/permissions', {
        key: 'custom.loyalty.adjust',
        module: 'loyalty',
        label: 'Adjust points',
        description: 'Change loyalty points',
      })
      .expect(201);
    await admin
      .post('/platform/permissions', {
        key: 'orders.hack',
        module: 'x',
        label: 'x',
        description: 'x',
      })
      .expect(400);
  });

  it('platform roles and team are separate from café roles', async () => {
    const perms = await admin.get('/permissions').expect(200);
    expect(perms.body.every((p: { scope: string }) => p.scope === 'PLATFORM')).toBe(true);
    const role = await admin
      .post('/roles', { name: 'Support', permissions: ['platform.tenants.view'] })
      .expect(201);
    await admin.post('/roles', { name: 'Bad', permissions: ['orders.view'] }).expect(400);
    await admin
      .post('/users', {
        name: 'Sam',
        email: 'sam@platform.test',
        roles: [{ roleId: role.body.id, outletId: null }],
      })
      .expect(201);
    const users = await admin.get('/users').expect(200);
    expect(users.body.map((u: { email: string }) => u.email).sort()).toEqual([
      'admin@platform.test',
      'sam@platform.test',
    ]);
  });

  it('café users cannot reach platform endpoints, and the reverse', async () => {
    const cafe = await createCafe(app, 'alpha');
    const ownerClient = as(app, 'alpha', (await login(app, 'alpha', cafe.ownerEmail)).token);
    await ownerClient.get('/platform/tenants').expect(404);
    await admin.get('/outlets').expect(404);
    await admin.get('/devices').expect(404);
  });
});
