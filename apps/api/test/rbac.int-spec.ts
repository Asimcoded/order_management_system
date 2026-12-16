import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  PERMISSION_CATALOG,
  gstinCheckCharacter as checkChar,
  type PermissionCatalogEntry,
} from '@brewops/shared';
import { PermissionCatalogService } from '../src/modules/rbac/permission-catalog.service';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import { addOutlet, addStaff, as, bootstrap, createCafe, login, type Cafe } from './utils/fixtures';

describe('Roles and permissions (TASKS P1-07…P1-10, P1-13)', () => {
  let app: NestExpressApplication;
  let cafe: Cafe;
  let owner: ReturnType<typeof as>;

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
    owner = as(app, 'alpha', (await login(app, 'alpha', cafe.ownerEmail)).token);
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  /** A custom role made by the owner; returns its id. */
  async function makeRole(name: string, permissions: string[]): Promise<string> {
    const res = await owner.post('/roles', { name, permissions }).expect(201);
    return res.body.id as string;
  }

  async function staff(name: string, roles: { roleId: string; outletId?: string | null }[]) {
    const email = `${name.toLowerCase()}@alpha.test`;
    const id = await addStaff(cafe, { name, email, roles });
    return { id, token: (await login(app, 'alpha', email)).token };
  }

  it('TC-RBAC-01/02 a cashier is refused, a manager is allowed', async () => {
    const cashier = await staff('Cashier', [{ roleId: cafe.roles.cashier! }]);
    const manager = await staff('Manager', [{ roleId: cafe.roles.manager! }]);
    const res = await as(app, 'alpha', cashier.token).get('/users').expect(403);
    expect(res.body.details.missing).toEqual(['users.view']);
    await as(app, 'alpha', manager.token).get('/users').expect(200);
  });

  it('TC-RBAC-03 removing a permission takes effect on the next request, without signing in again', async () => {
    const manager = await staff('Manager', [{ roleId: cafe.roles.manager! }]);
    await as(app, 'alpha', manager.token).get('/users').expect(200); // now cached
    const role = await owner.get(`/roles/${cafe.roles.manager}`).expect(200);
    await owner
      .patch(`/roles/${cafe.roles.manager}`, {
        permissions: role.body.permissions.filter((p: string) => p !== 'users.view'),
      })
      .expect(200);
    await as(app, 'alpha', manager.token).get('/users').expect(403);
  });

  it('TC-RBAC-04 permissions depend on the outlet (X-Outlet-Id)', async () => {
    const a2 = await addOutlet(cafe, 'Second', 'SC2');
    const user = await staff('Split', [
      { roleId: cafe.roles.manager!, outletId: cafe.outletId },
      { roleId: cafe.roles.cashier!, outletId: a2 },
    ]);
    await as(app, 'alpha', user.token, a2).get('/users').expect(403);
    await as(app, 'alpha', user.token, cafe.outletId).get('/users').expect(200);
    await as(app, 'alpha', user.token).get('/users').expect(403); // no outlet chosen: all-outlet roles only

    const me = await as(app, 'alpha', user.token).get('/auth/me').expect(200);
    expect(me.body.outlets.map((o: { id: string }) => o.id).sort()).toEqual(
      [a2, cafe.outletId].sort(),
    );
  });

  it('TC-RBAC-05 permissions outside the plan are hidden and refused', async () => {
    const starter = await createCafe(app, 'bravo', 'starter');
    const bravo = as(app, 'bravo', (await login(app, 'bravo', starter.ownerEmail)).token);
    const perms = await bravo.get('/permissions').expect(200);
    const keys = perms.body.map((p: { key: string }) => p.key);
    expect(keys).toContain('orders.refund');
    expect(keys.some((k: string) => k.startsWith('inventory.'))).toBe(false);

    const me = await bravo.get('/auth/me').expect(200);
    expect(me.body.permissions).not.toContain('inventory.view');
    const res = await bravo
      .post('/roles', { name: 'Stock', permissions: ['inventory.view'] })
      .expect(400);
    expect(res.body.message).toMatch(/Not in your plan/);
  });

  it('TC-RBAC-07 you can only grant permissions you hold yourself', async () => {
    const supervisorRole = await makeRole('Supervisor', [
      'roles.view',
      'roles.manage',
      'orders.view',
    ]);
    const sup = await staff('Sup', [{ roleId: supervisorRole }]);
    const client = as(app, 'alpha', sup.token);
    await client.post('/roles', { name: 'Refunder', permissions: ['orders.refund'] }).expect(403);
    await client.post('/roles', { name: 'Viewer', permissions: ['orders.view'] }).expect(201);
    // nor take away permissions they don't hold
    await client
      .patch(`/roles/${cafe.roles.manager}`, { permissions: ['orders.view'] })
      .expect(403);
  });

  it('TC-RBAC-08/09 the Owner role cannot be renamed, stripped or deleted', async () => {
    const ownerRole = await owner.get(`/roles/${cafe.roles.owner}`).expect(200);
    await owner.patch(`/roles/${cafe.roles.owner}`, { name: 'Boss' }).expect(409);
    await owner
      .patch(`/roles/${cafe.roles.owner}`, { permissions: ownerRole.body.permissions.slice(1) })
      .expect(409);
    await owner.delete(`/roles/${cafe.roles.owner}`).expect(409);
  });

  it('TC-RBAC-10 platform permissions can never go into a café role', async () => {
    const res = await owner
      .post('/roles', { name: 'Sneaky', permissions: ['orders.view', 'platform.tenants.manage'] })
      .expect(400);
    expect(res.body.message).toMatch(/Platform permissions/);
    await owner.post('/roles', { name: 'Typo', permissions: ['orders.veiw'] }).expect(400);
  });

  it('TC-RBAC-11 role names are unique per café only', async () => {
    await makeRole('Senior Cashier', ['orders.view']);
    await owner.post('/roles', { name: 'Senior Cashier', permissions: [] }).expect(409);
    const other = await createCafe(app, 'bravo');
    const bravo = as(app, 'bravo', (await login(app, 'bravo', other.ownerEmail)).token);
    await bravo.post('/roles', { name: 'Senior Cashier', permissions: [] }).expect(201);
    // and one café never sees the other's roles
    const roles = await bravo.get('/roles').expect(200);
    expect(roles.body.filter((r: { name: string }) => r.name === 'Senior Cashier')).toHaveLength(1);
    await bravo.get(`/roles/${cafe.roles.manager}`).expect(404);
  });

  it('TC-RBAC-12 the last active owner cannot be removed', async () => {
    await owner
      .put(`/users/${cafe.ownerId}/roles`, {
        roles: [{ roleId: cafe.roles.manager, outletId: null }],
      })
      .expect(409);
    await owner.post(`/users/${cafe.ownerId}/deactivate`).expect(400); // not yourself

    const second = await staff('Second', [{ roleId: cafe.roles.owner! }]);
    await as(app, 'alpha', second.token).post(`/users/${cafe.ownerId}/deactivate`).expect(200);
    await owner.get('/auth/me').expect(401);
  });

  it('TC-RBAC-13 users.create cannot hand out a bigger role', async () => {
    const hrRole = await makeRole('HR', ['users.view', 'users.create', 'orders.view']);
    const hr = as(app, 'alpha', (await staff('Hr', [{ roleId: hrRole }])).token);
    const viewer = await makeRole('Order viewer', ['orders.view']);
    await hr
      .post('/users', {
        name: 'A',
        pin: '1111',
        roles: [{ roleId: cafe.roles.admin, outletId: null }],
      })
      .expect(403);
    await hr
      .post('/users', {
        name: 'B',
        pin: '1111',
        roles: [{ roleId: cafe.roles.owner, outletId: null }],
      })
      .expect(403);
    await hr
      .post('/users', { name: 'C', pin: '1111', roles: [{ roleId: viewer, outletId: null }] })
      .expect(201);
    // Non-owners can't touch owners' accounts either
    const manager = await staff('Manager', [{ roleId: cafe.roles.admin! }]);
    await as(app, 'alpha', manager.token)
      .patch(`/users/${cafe.ownerId}`, { name: 'Hacked' })
      .expect(403);
  });

  it('TC-RBAC-14 catalog sync: new keys appear, removed keys go inactive, edited labels stay', async () => {
    const sync = app.get(PermissionCatalogService);
    await ownerPool.query(
      `UPDATE permissions SET label = 'Give money back' WHERE key = 'orders.refund'`,
    );
    const added: PermissionCatalogEntry = {
      key: 'orders.reprint' as PermissionCatalogEntry['key'],
      module: 'orders',
      scope: 'TENANT',
      feature: 'core',
      label: 'Reprint',
      description: 'Reprint receipts',
    };
    await sync.sync([...PERMISSION_CATALOG.filter((p) => p.key !== 'orders.cancel'), added]);

    const { rows } = await ownerPool.query<{ key: string; label: string; is_active: boolean }>(
      `SELECT key, label, is_active FROM permissions WHERE key IN ('orders.refund', 'orders.cancel', 'orders.reprint')`,
    );
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey['orders.refund']).toMatchObject({ label: 'Give money back', is_active: true });
    expect(byKey['orders.cancel']!.is_active).toBe(false);
    expect(byKey['orders.reprint']!.is_active).toBe(true);

    const me = await owner.get('/auth/me').expect(200);
    expect(me.body.permissions).toContain('orders.reprint'); // the Owner gets new permissions
    expect(me.body.permissions).not.toContain('orders.cancel');
    const manager = await staff('Manager', [{ roleId: cafe.roles.manager! }]);
    const mgr = await as(app, 'alpha', manager.token).get('/auth/me').expect(200);
    expect(mgr.body.permissions).not.toContain('orders.cancel');
  });

  it('TC-RBAC-15 role changes are audited with before/after permissions', async () => {
    const id = await makeRole('Runner', ['orders.view']);
    await owner.patch(`/roles/${id}`, { permissions: ['orders.view', 'kitchen.view'] }).expect(200);
    const res = await owner.get('/audit?entity=role').expect(200);
    const update = res.body.items.find((i: { action: string }) => i.action === 'role.update');
    expect(update).toMatchObject({
      userName: 'Owner alpha',
      before: { permissions: ['orders.view'] },
      after: { permissions: ['kitchen.view', 'orders.view'] },
    });
    expect(update.ip).toBeTruthy();
  });

  it('users: PIN-only staff, roles per outlet, deactivate and reactivate', async () => {
    const created = await owner
      .post('/users', {
        name: 'Pinny',
        pin: '4321',
        roles: [{ roleId: cafe.roles.barista, outletId: cafe.outletId }],
      })
      .expect(201);
    expect(created.body).toMatchObject({ status: 'ACTIVE', hasPin: true, hasPassword: false });
    expect(created.body.roles[0]).toMatchObject({
      roleName: 'Barista / Kitchen',
      outletName: 'Main',
    });
    await owner
      .post('/users', { name: 'Nobody', roles: [{ roleId: cafe.roles.barista, outletId: null }] })
      .expect(400);
    await owner.post(`/users/${created.body.id}/deactivate`).expect(200);
    const back = await owner.post(`/users/${created.body.id}/reactivate`).expect(200);
    expect(back.body.status).toBe('ACTIVE');
  });

  it('outlets: GST validation (TC-GST-13/14) and unique invoice prefix', async () => {
    const valid29 = '29ABCDE1234F1Z' + checkChar('29ABCDE1234F1Z');
    const valid27 = '27ABCDE1234F1Z' + checkChar('27ABCDE1234F1Z');
    await owner
      .patch(`/outlets/${cafe.outletId}`, { gstRegistrationType: 'REGULAR', gstin: valid27 })
      .expect(400);
    await owner
      .patch(`/outlets/${cafe.outletId}`, {
        gstRegistrationType: 'REGULAR',
        gstin: valid29.slice(0, 14) + 'X',
      })
      .expect(400);
    const ok = await owner
      .patch(`/outlets/${cafe.outletId}`, {
        gstRegistrationType: 'REGULAR',
        gstin: valid29,
        fssaiNo: '12345678901234',
      })
      .expect(200);
    expect(ok.body).toMatchObject({ gstin: valid29, stateCode: '29', name: 'Main' });

    await addOutlet(cafe, 'Second', 'SC2');
    await owner.patch(`/outlets/${cafe.outletId}`, { invoicePrefix: 'SC2' }).expect(409);
    await owner.patch(`/outlets/${cafe.outletId}`, { invoicePrefix: 'TOOLONG' }).expect(400);
  });
});
