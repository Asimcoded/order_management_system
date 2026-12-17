import type { NestExpressApplication } from '@nestjs/platform-express';
import { ORDER_EVENTS, SOCKET_PATH } from '@brewops/shared';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { createTestApp } from './utils/app';
import { closePools } from './utils/db';
import { as, bootstrap, createCafe, host, login, type Cafe } from './utils/fixtures';

interface Ack {
  ok: boolean;
  error?: string;
  latestId?: string | null;
  missed?: { id: string; event: string }[] | null;
}

describe('Live order updates (TASKS P3-02, TC-ORD-10, TC-PERF-03)', () => {
  let app: NestExpressApplication;
  let url: string;
  let alpha: Cafe;
  let beta: Cafe;
  let alphaToken: string;
  let betaToken: string;
  let waterId: string;
  const sockets: Socket[] = [];

  function connect(sub: string, token: string): Promise<Socket> {
    const socket = io(url, {
      path: SOCKET_PATH,
      transports: ['websocket'],
      extraHeaders: { host: host(sub) },
      auth: { token },
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(socket));
      socket.once('connect_error', reject);
    });
  }

  const subscribe = (socket: Socket, outletId: string, since?: string) =>
    socket
      .timeout(5000)
      .emitWithAck('subscribe', { room: 'orders', outletId, since }) as Promise<Ack>;

  /** A pay-later dine-in order (no register or shift needed) */
  async function placeOrder(cafe: Cafe, token: string, sub: string) {
    const res = await as(app, sub, token, cafe.outletId)
      .post('/orders', { type: 'DINE_IN', lines: [{ menuItemId: waterId, quantity: 1 }] })
      .expect(201);
    return res.body as { id: string; number: number };
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    await bootstrap(app);
    alpha = await createCafe(app, 'alpha');
    beta = await createCafe(app, 'beta');
    alphaToken = (await login(app, 'alpha', alpha.ownerEmail)).token;
    betaToken = (await login(app, 'beta', beta.ownerEmail)).token;
    const owner = as(app, 'alpha', alphaToken, alpha.outletId);
    const tax = (await owner.get('/menu/tax-classes').expect(200)).body[0].id;
    const category = await owner.post('/menu/categories', { name: 'Drinks' }).expect(201);
    waterId = (
      await owner
        .post('/menu/items', {
          categoryId: category.body.id,
          name: 'Water',
          pricePaise: 2000,
          taxClassId: tax,
        })
        .expect(201)
    ).body.id;
  });

  afterEach(() => {
    for (const socket of sockets.splice(0)) socket.disconnect();
  });

  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('refuses a connection without a valid token for this café', async () => {
    await expect(connect('alpha', 'not-a-token')).rejects.toThrow(/sign in/);
    await expect(connect('alpha', betaToken)).rejects.toThrow(/sign in/);
  });

  it('TC-ORD-10 café A’s screens see A’s new order within a second; café B’s never do', async () => {
    const a1 = await connect('alpha', alphaToken);
    const a2 = await connect('alpha', alphaToken);
    const b1 = await connect('beta', betaToken);
    expect((await subscribe(a1, alpha.outletId)).ok).toBe(true);
    expect((await subscribe(a2, alpha.outletId)).ok).toBe(true);
    expect((await subscribe(b1, beta.outletId)).ok).toBe(true);
    // B can't listen to A's outlet
    const sneaky = await subscribe(b1, alpha.outletId);
    expect(sneaky.ok).toBe(false);

    const leaked: unknown[] = [];
    b1.onAny((...args) => leaked.push(args));
    const heard = (socket: Socket) =>
      new Promise<{ data: { id: string; status: string } }>((resolve) =>
        socket.once(ORDER_EVENTS.created, resolve),
      );
    const started = Date.now();
    const [m1, m2, order] = await Promise.all([
      heard(a1),
      heard(a2),
      placeOrder(alpha, alphaToken, 'alpha'),
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(m1.data).toMatchObject({ id: order.id, status: 'ACCEPTED' });
    expect(m2.data.id).toBe(order.id);

    const moved = new Promise<{ data: { status: string } }>((resolve) =>
      a1.once(ORDER_EVENTS.statusChanged, resolve),
    );
    await as(app, 'alpha', alphaToken, alpha.outletId)
      .post(`/orders/${order.id}/transition`, { to: 'PREPARING' })
      .expect(200);
    expect((await moved).data.status).toBe('PREPARING');

    await new Promise((r) => setTimeout(r, 300));
    expect(leaked).toEqual([]);
  });

  it('a screen that reconnects gets the events it missed', async () => {
    const first = await connect('alpha', alphaToken);
    const ack = await subscribe(first, alpha.outletId);
    first.disconnect();
    const missedOrder = await placeOrder(alpha, alphaToken, 'alpha');

    const again = await connect('alpha', alphaToken);
    const resumed = await subscribe(again, alpha.outletId, ack.latestId ?? '0-0');
    expect(resumed.ok).toBe(true);
    expect(resumed.missed?.map((m) => m.event)).toContain(ORDER_EVENTS.created);
    expect(JSON.stringify(resumed.missed)).toContain(missedOrder.id);
  });

  it('TC-PERF-03 200 connected screens all get an order event', async () => {
    const screens = await Promise.all(
      Array.from({ length: 200 }, () => connect('alpha', alphaToken)),
    );
    const acks = await Promise.all(screens.map((s) => subscribe(s, alpha.outletId)));
    expect(acks.every((a) => a.ok)).toBe(true);

    const received = Promise.all(
      screens.map(
        (s) => new Promise<void>((resolve) => s.once(ORDER_EVENTS.created, () => resolve())),
      ),
    );
    const started = Date.now();
    await placeOrder(alpha, alphaToken, 'alpha');
    await received;
    expect(Date.now() - started).toBeLessThan(2000);
  }, 60_000);
});
