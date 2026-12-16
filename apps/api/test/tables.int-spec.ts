import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/app';
import { closePools } from './utils/db';
import { addStaff, as, bootstrap, createCafe, host, login, type Cafe } from './utils/fixtures';

describe('Tables and table QR codes (TASKS P2-07)', () => {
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

  const lookup = (code: string, sub = 'alpha') =>
    request(app.getHttpServer()).get(`/api/v1/public/tables/${code}`).set('Host', host(sub));

  it('adds T1–T3 in one go, skips names that exist, and links each to the café website', async () => {
    await owner.post(`/outlets/${cafe.outletId}/tables`, { name: 'T2', seats: 4 }).expect(201);
    const res = await owner
      .post(`/outlets/${cafe.outletId}/tables/bulk`, { prefix: 'T', from: 1, to: 3, seats: 2 })
      .expect(201);
    expect(res.body.map((t: { name: string }) => t.name)).toEqual(['T2', 'T1', 'T3']);
    const t1 = res.body.find((t: { name: string }) => t.name === 'T1');
    expect(t1.url).toBe(`http://alpha.web.brewops.test/main/t/${t1.code}`);
    expect(t1.code).toMatch(/^[a-z2-9]{8}$/);
    await owner.post(`/outlets/${cafe.outletId}/tables`, { name: 'T1' }).expect(409);
  });

  it('a QR code leads to its table on the café’s own address only; a new code retires the old one', async () => {
    const table = await owner
      .post(`/outlets/${cafe.outletId}/tables`, { name: 'Window' })
      .expect(201);
    const found = await lookup(table.body.code).expect(200);
    expect(found.body).toEqual({ table: 'Window', outlet: { name: 'Main', slug: 'main' } });

    await createCafe(app, 'beta');
    await lookup(table.body.code, 'beta').expect(404);

    const renewed = await owner.post(`/tables/${table.body.id}/new-code`).expect(201);
    expect(renewed.body.code).not.toBe(table.body.code);
    await lookup(table.body.code).expect(404);
    await lookup(renewed.body.code).expect(200);

    await owner.patch(`/tables/${table.body.id}`, { isActive: false }).expect(200);
    await lookup(renewed.body.code).expect(404);
    const after = await owner.get(`/outlets/${cafe.outletId}/tables`).expect(200);
    expect(after.body[0]).toMatchObject({ name: 'Window', isActive: false });
  });

  it('prints a PDF sheet of QR codes', async () => {
    await owner.post(`/outlets/${cafe.outletId}/tables/bulk`, { from: 1, to: 7 }).expect(201);
    const res = await owner
      .get(`/outlets/${cafe.outletId}/tables/qr.pdf`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const pdf = (res.body as Buffer).toString('latin1');
    expect(pdf.startsWith('%PDF-')).toBe(true);
    expect(pdf.match(/\/Type \/Page\b/g)).toHaveLength(2); // 7 tables, 6 per page
  });

  it('staff without settings permissions can’t manage tables', async () => {
    const email = 'cashier@alpha.test';
    await addStaff(cafe, { name: 'Cashier', email, roles: [{ roleId: cafe.roles.cashier! }] });
    const cashier = as(app, 'alpha', (await login(app, 'alpha', email)).token);
    await cashier.post(`/outlets/${cafe.outletId}/tables`, { name: 'T9' }).expect(403);
  });
});
