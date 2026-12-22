import type { NestExpressApplication } from '@nestjs/platform-express';
import { SOCKET_PATH, TRACKER_EVENTS, parsePickupRef } from '@brewops/shared';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import { REDIS } from '../src/modules/redis/redis.module';
import { PickupService } from '../src/modules/tracker/pickup.service';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import {
  PASSWORD,
  addOutlet,
  addStaff,
  as,
  bootstrap,
  createCafe,
  host,
  login,
  type Cafe,
} from './utils/fixtures';

type Api = ReturnType<typeof as>;
interface Placed {
  id: string;
  number: number;
  pickupCode: string;
  trackUrl: string;
}
const tokenOf = (order: Placed) => parsePickupRef(order.trackUrl)!.value;

describe('Order tracker and pickup (TASKS P4-01…P4-05)', () => {
  let app: NestExpressApplication;
  let url: string;
  let cafe: Cafe;
  let secondOutlet: string;
  let itemId: string;
  let ownerToken: string;
  let owner: Api;
  let ownerAtSecond: Api;
  let cashier: Api;
  const sockets: Socket[] = [];

  /** A pay-later dine-in order (no register or shift needed) */
  async function place(api: Api = owner, extra: object = {}): Promise<Placed> {
    const res = await api
      .post('/orders', {
        type: 'DINE_IN',
        customerName: 'Priya Secret',
        customerPhone: '9876543210',
        customerConsent: true,
        lines: [{ menuItemId: itemId, quantity: 2 }],
        ...extra,
      })
      .expect(201);
    return res.body as Placed;
  }
  async function makeReady(order: Placed) {
    await owner.post(`/orders/${order.id}/transition`, { to: 'PREPARING' }).expect(200);
    await owner.post(`/orders/${order.id}/transition`, { to: 'READY' }).expect(200);
  }
  const track = (ref: string, sub = 'alpha') =>
    request(app.getHttpServer()).get(`/api/v1/public/track/${ref}`).set('Host', host(sub));

  function connect(auth: object): Promise<Socket> {
    const socket = io(url, {
      path: SOCKET_PATH,
      transports: ['websocket'],
      extraHeaders: { host: host('alpha') },
      auth,
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
    await createCafe(app, 'beta');
    secondOutlet = await addOutlet(cafe, 'Second Street', 'SS1');
    ownerToken = (await login(app, 'alpha', cafe.ownerEmail)).token;
    owner = as(app, 'alpha', ownerToken, cafe.outletId);
    ownerAtSecond = as(app, 'alpha', ownerToken, secondOutlet);
    const tax = (await owner.get('/menu/tax-classes').expect(200)).body[0].id;
    const category = await owner.post('/menu/categories', { name: 'Drinks' }).expect(201);
    itemId = (
      await owner
        .post('/menu/items', {
          categoryId: category.body.id,
          name: 'Filter coffee',
          pricePaise: 5000,
          taxClassId: tax,
        })
        .expect(201)
    ).body.id;
    await addStaff(cafe, {
      name: 'Ravi',
      email: 'ravi@alpha.test',
      roles: [{ roleId: cafe.roles.cashier! }],
    });
    const { token } = await login(app, 'alpha', 'ravi@alpha.test', PASSWORD);
    cashier = as(app, 'alpha', token, cafe.outletId);
  });

  beforeEach(async () => {
    const redis = app.get<Redis>(REDIS);
    const keys = await redis.keys('rl:track:*');
    if (keys.length) await redis.del(...keys);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('TC-TRK-02 1,000 orders in a day all get their own code', async () => {
    const codes = new Set<string>();
    for (let batch = 0; batch < 50; batch++) {
      const placed = await Promise.all(Array.from({ length: 20 }, () => place()));
      for (const order of placed) codes.add(order.pickupCode);
    }
    expect(codes.size).toBe(1000);
  }, 120_000);

  it('TC-TRK-02 a taken code is retried, and may be used again on another day', async () => {
    const first = await place();
    const pickup = app.get(PickupService);
    const next = jest.spyOn(pickup, 'newCode');
    next.mockReturnValueOnce(first.pickupCode).mockReturnValueOnce('ZZ99');
    expect((await place(ownerAtSecond)).pickupCode).toBe('ZZ99');

    // Two orders picking the same code at the same moment: the second one starts again
    jest.spyOn(pickup, 'freeCode').mockResolvedValueOnce(first.pickupCode);
    expect((await place()).pickupCode).not.toBe(first.pickupCode);

    await ownerPool.query(
      `UPDATE orders SET business_date = business_date - 1, created_at = created_at - interval '1 day',
              number = number + 100000 WHERE id = $1`,
      [first.id],
    );
    next.mockReturnValueOnce(first.pickupCode);
    const reused = await place();
    expect(reused.pickupCode).toBe(first.pickupCode);
    // The code now finds today's order
    const check = await cashier.post('/tracker/verify', { ref: first.pickupCode }).expect(200);
    expect(check.body.order.id).toBe(reused.id);
  });

  it('TC-TRK-03 refuses a token with any one character changed', async () => {
    const token = tokenOf(await place());
    await track(token).expect(200);
    for (let i = 0; i < token.length; i++) {
      const changed = token.slice(0, i) + (token[i] === 'A' ? 'B' : 'A') + token.slice(i + 1);
      const res = await track(changed).expect(404);
      expect(res.body.message).toBe('Invalid code');
    }
  });

  it('TC-TRK-04 refuses a token and a code after 24 hours', async () => {
    const order = await place();
    await ownerPool.query(
      `UPDATE orders SET created_at = created_at - interval '24 hours 1 minute' WHERE id = $1`,
      [order.id],
    );
    const fresh = (await owner.get(`/orders/${order.id}`).expect(200)).body as Placed;
    const res = await track(tokenOf(fresh)).expect(410);
    expect(res.body.message).toMatch(/expired/);
    await track(order.pickupCode).expect(404);
    await cashier.post('/tracker/verify', { ref: fresh.trackUrl }).expect(410);
  });

  it('TC-TRK-05 shows status and item count, and nothing personal', async () => {
    const order = await place();
    const res = await track(order.pickupCode.toLowerCase()).expect(200);
    expect(res.body).toEqual({
      code: order.pickupCode,
      token: tokenOf(order),
      cafeName: 'Café alpha',
      outletName: 'Main',
      status: 'ACCEPTED',
      type: 'DINE_IN',
      itemCount: 2,
      canPay: false,
      createdAt: expect.any(String),
      statusChangedAt: expect.any(String),
    });
    expect(JSON.stringify(res.body)).not.toMatch(/Priya|98765|Filter/);
    // Another café's address doesn't find it
    await track(order.pickupCode, 'beta').expect(404);
    await track(tokenOf(order), 'beta').expect(404);
  });

  it('TC-SEC-04 the 31st lookup by code in a minute is refused', async () => {
    for (let i = 0; i < 30; i++) await track('AAA2').expect(404);
    await track('AAA2').expect(429);
    // People holding a real QR are not affected
    await track(tokenOf(await place())).expect(200);
  });

  it('TC-TRK-06 the tracker page hears READY within a second, without signing in', async () => {
    const order = await place();
    const other = await place();
    const guest = await connect({ guest: true });
    const ack = await guest.timeout(5000).emitWithAck('track', { token: tokenOf(order) });
    expect(ack).toMatchObject({ ok: true, order: { code: order.pickupCode, status: 'ACCEPTED' } });

    const heard: { data: { status: string } }[] = [];
    guest.on(TRACKER_EVENTS.order, (message) => heard.push(message));
    await makeReady(other);
    const started = Date.now();
    const ready = new Promise<void>((resolve) =>
      guest.on(TRACKER_EVENTS.order, (m) => m.data.status === 'READY' && resolve()),
    );
    await makeReady(order);
    await ready;
    expect(Date.now() - started).toBeLessThan(1000);
    // Only this order's changes, and only the status
    expect(heard.map((m) => Object.keys(m.data).sort())).toEqual([
      ['status', 'statusChangedAt'],
      ['status', 'statusChangedAt'],
    ]);
  });

  it('a guest can’t listen to staff rooms or follow an order without its token', async () => {
    const guest = await connect({ guest: true });
    for (const room of ['orders', 'stock', 'board']) {
      const ack = await guest
        .timeout(5000)
        .emitWithAck('subscribe', { room, outletId: cafe.outletId });
      expect(ack.ok).toBe(false);
    }
    const code = (await place()).pickupCode;
    expect((await guest.timeout(5000).emitWithAck('track', { token: code })).ok).toBe(false);
  });

  it('TC-TRK-07 the board shows codes only, moves them and drops collected ones', async () => {
    const table = await owner
      .post(`/outlets/${cafe.outletId}/tables`, { name: 'T1', seats: 2 })
      .expect(201);
    const served = await place(owner, { tableId: table.body.id });
    const order = await place();
    const entry = async () =>
      ((await owner.get('/tracker/board').expect(200)).body as { code: string }[]).find(
        (e) => e.code === order.pickupCode,
      );
    expect(await entry()).toEqual({
      code: order.pickupCode,
      status: 'ACCEPTED',
      statusChangedAt: expect.any(String),
    });
    const board = JSON.stringify((await owner.get('/tracker/board').expect(200)).body);
    expect(board).not.toContain(served.pickupCode);

    const screen = await connect({ token: ownerToken });
    const ack = await screen
      .timeout(5000)
      .emitWithAck('subscribe', { room: 'board', outletId: cafe.outletId });
    expect(ack.ok).toBe(true);
    const messages: { data: object }[] = [];
    screen.on(TRACKER_EVENTS.board, (m) => messages.push(m));

    await makeReady(order);
    expect(await entry()).toMatchObject({ status: 'READY' });
    await cashier.post(`/tracker/${order.id}/handover`, {}).expect(200);
    expect(await entry()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 200));
    expect(messages.map((m) => m.data)).toMatchObject([
      { code: order.pickupCode, status: 'PREPARING' },
      { code: order.pickupCode, status: 'READY' },
      { code: order.pickupCode, status: 'COMPLETED' },
    ]);
    await cashier.get('/tracker/board').expect(403);
  });

  it('TC-TRK-08, TC-TRK-09 hands over once, then says who collected it and when', async () => {
    const order = await place();
    await makeReady(order);
    const check = await cashier.post('/tracker/verify', { ref: order.trackUrl }).expect(200);
    expect(check.body).toMatchObject({
      ready: true,
      balancePaise: 10000,
      order: { id: order.id, lines: [{ name: 'Filter coffee', quantity: 2 }] },
    });
    const done = await cashier.post(`/tracker/${order.id}/handover`, {}).expect(200);
    expect(done.body.status).toBe('COMPLETED');

    for (const res of [
      await cashier.post('/tracker/verify', { ref: order.pickupCode }).expect(409),
      await cashier.post(`/tracker/${order.id}/handover`, {}).expect(409),
    ]) {
      expect(res.body.message).toMatch(/^Already collected at \d{1,2}:\d{2}\s?[ap]m by Ravi$/i);
    }
  });

  it('two counters handing over at the same moment: exactly one succeeds', async () => {
    const order = await place();
    await makeReady(order);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => cashier.post(`/tracker/${order.id}/handover`, {})),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
  });

  it('TC-TRK-10 refuses a code from another outlet', async () => {
    const order = await place(ownerAtSecond);
    const res = await cashier.post('/tracker/verify', { ref: order.pickupCode }).expect(409);
    expect(res.body.message).toBe('This order is for Second Street, not this outlet');
    await cashier.post(`/tracker/${order.id}/handover`, { override: true }).expect(404);
  });

  it('TC-TRK-11 an order that isn’t ready needs a manager’s override', async () => {
    const order = await place();
    await owner.post(`/orders/${order.id}/transition`, { to: 'PREPARING' }).expect(200);
    const check = await cashier.post('/tracker/verify', { ref: order.pickupCode }).expect(200);
    expect(check.body).toMatchObject({ ready: false, canOverride: false });
    await cashier.post(`/tracker/${order.id}/handover`, {}).expect(409);
    await cashier.post(`/tracker/${order.id}/handover`, { override: true }).expect(403);

    await owner.post(`/tracker/${order.id}/handover`, {}).expect(409);
    const done = await owner.post(`/tracker/${order.id}/handover`, { override: true }).expect(200);
    expect(done.body.history.slice(-2)).toMatchObject([
      { from: 'PREPARING', to: 'READY', reason: 'Handed over before it was ready' },
      { from: 'READY', to: 'COMPLETED', reason: 'Handed over before it was ready' },
    ]);
  });

  it('refuses cancelled orders, unknown codes and staff without the permission', async () => {
    const order = await place();
    await owner.post(`/orders/${order.id}/cancel`, { reason: 'Changed mind' }).expect(200);
    const res = await cashier.post('/tracker/verify', { ref: order.pickupCode }).expect(409);
    expect(res.body.message).toMatch(/cancelled/);
    await cashier.post('/tracker/verify', { ref: 'hello world' }).expect(404);
    await cashier.post(`/tracker/${randomUUID()}/handover`, {}).expect(404);
    await request(app.getHttpServer())
      .post('/api/v1/tracker/verify')
      .set('Host', host('alpha'))
      .send({ ref: order.pickupCode })
      .expect(401);
  });
});
