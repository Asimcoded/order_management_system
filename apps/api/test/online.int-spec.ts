import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  gstinCheckCharacter,
  type CheckoutDto,
  type OrderDto,
  type PublicOrderDto,
} from '@brewops/shared';
import type Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createPaymentSimulator } from '../../../tools/payment-simulator.cjs';
import { runAsTenant } from '../src/common/context/request-context';
import { NotificationsService } from '../src/modules/notifications/notifications.service';
import { SmsService } from '../src/modules/notifications/sms.service';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { REDIS } from '../src/modules/redis/redis.module';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import {
  addStaff,
  as,
  bootstrap,
  cookieFrom,
  createCafe,
  host,
  login,
  pinSession,
  registerDevice,
  type Cafe,
} from './utils/fixtures';

type Api = ReturnType<typeof as>;
const GSTIN = '29ABCDE1234F1Z' + gstinCheckCharacter('29ABCDE1234F1Z');
const KEY_ID = 'rzp_test_alpha00001';
const KEY_SECRET = 'alpha-key-secret-000';
const ALPHA_HOOK = 'alpha-webhook-secret';
const BETA_HOOK = 'beta-webhook-secret-1';

describe('Online ordering and payments (TASKS P5)', () => {
  const sim = createPaymentSimulator();
  let app: NestExpressApplication;
  let cafe: Cafe;
  let beta: Cafe;
  let owner: Api;
  let cashier: Api;
  let itemId: string;
  let tableCode: string;
  let sms: jest.SpyInstance;

  const http = (sub = 'alpha') => {
    const server = app.getHttpServer();
    const prep = (r: request.Test, cookie?: string) => {
      r.set('Host', host(sub));
      return cookie ? r.set('Cookie', cookie) : r;
    };
    return {
      get: (url: string, cookie?: string) =>
        prep(request(server).get(`/api/v1/public${url}`), cookie),
      post: (url: string, body: object = {}, cookie?: string) =>
        prep(request(server).post(`/api/v1/public${url}`), cookie).send(body),
      patch: (url: string, body: object, cookie?: string) =>
        prep(request(server).patch(`/api/v1/public${url}`), cookie).send(body),
      delete: (url: string, cookie?: string) =>
        prep(request(server).delete(`/api/v1/public${url}`), cookie),
    };
  };
  const web = () => http('alpha');

  const orderBody = (extra: object = {}) => ({
    outlet: 'main',
    lines: [{ menuItemId: itemId, quantity: 2, notes: 'less sugar' }],
    name: 'Asha',
    phone: '9811111111',
    consent: true,
    payment: 'ONLINE',
    expectedTotalPaise: 21000,
    ...extra,
  });
  const place = async (extra: object = {}, key: string = randomUUID(), cookie?: string) =>
    (await web().post('/orders', orderBody(extra), cookie).set('Idempotency-Key', key).expect(201))
      .body as PublicOrderDto;
  const byCode = async (code: string) => {
    const [ticket] = (await owner.get(`/orders?scope=all&q=${code}`).expect(200)).body;
    return (await owner.get(`/orders/${ticket.id}`).expect(200)).body as OrderDto;
  };
  const hook = (
    message: { body: string; headers: Record<string, string> },
    tenantId = cafe.tenantId,
    sub = 'alpha',
  ) =>
    request(app.getHttpServer())
      .post(`/api/v1/webhooks/razorpay/${tenantId}`)
      .set('Host', host(sub))
      .set(message.headers)
      .send(message.body);
  const paidHook = (gatewayOrderId: string) => sim.paidWebhook(sim.pay(gatewayOrderId), ALPHA_HOOK);
  const placePaid = async (extra: object = {}) => {
    const order = await place(extra);
    await hook(paidHook(order.checkout!.gatewayOrderId)).expect(200);
    return { ...order, order: await byCode(order.code) };
  };
  const sweep = (now?: Date) => app.get(PaymentsService).sweep(now);
  const waitFor = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Timed out');
  };
  const messages = async (orderId: string) =>
    (
      await ownerPool.query<{ template: string; status: string; attempts: number }>(
        `SELECT template, status, attempts FROM notifications WHERE order_id = $1 ORDER BY created_at`,
        [orderId],
      )
    ).rows;
  /** Rate limits count per address and phone; tests share one address */
  const clearLimits = async () => {
    const redis = app.get<Redis>(REDIS);
    const keys = await redis.keys('rl:*');
    if (keys.length) await redis.del(...keys);
  };

  beforeAll(async () => {
    await sim.listen(4019);
    app = await createTestApp();
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
    beta = await createCafe(app, 'beta');
    await ownerPool.query(`UPDATE outlets SET accepts_online_orders = true,
      accepts_table_orders = true, gst_registration_type = 'REGULAR', gstin = '${GSTIN}'`);
    const { token } = await login(app, 'alpha', cafe.ownerEmail);
    owner = as(app, 'alpha', token, cafe.outletId);
    const betaOwner = as(app, 'beta', (await login(app, 'beta', beta.ownerEmail)).token);
    sms = jest.spyOn(app.get(SmsService), 'send').mockResolvedValue();

    await owner
      .put('/settings/payment-gateway', {
        keyId: KEY_ID,
        keySecret: KEY_SECRET,
        webhookSecret: ALPHA_HOOK,
      })
      .expect(200);
    await betaOwner
      .put('/settings/payment-gateway', {
        keyId: 'rzp_test_beta000001',
        keySecret: 'beta-key-secret-0000',
        webhookSecret: BETA_HOOK,
      })
      .expect(200);

    const tax = (await owner.get('/menu/tax-classes').expect(200)).body.find(
      (t: { rateBp: number }) => t.rateBp === 500,
    ).id;
    const category = await owner.post('/menu/categories', { name: 'Drinks' }).expect(201);
    itemId = (
      await owner
        .post('/menu/items', {
          categoryId: category.body.id,
          name: 'Filter coffee',
          pricePaise: 10500,
          taxClassId: tax,
        })
        .expect(201)
    ).body.id;
    const table = await owner.post(`/outlets/${cafe.outletId}/tables`, { name: 'T5' }).expect(201);
    tableCode = table.body.code;

    const cashierId = await addStaff(cafe, {
      name: 'Ravi',
      pin: '2580',
      roles: [{ roleId: cafe.roles.cashier! }],
    });
    const device = await registerDevice(app, 'alpha', token, cafe.outletId);
    cashier = as(app, 'alpha', await pinSession(app, 'alpha', device, cashierId, '2580'));
    await cashier.post('/pos/shift/open', { openingCashPaise: 0 }).expect(201);
  });

  beforeEach(async () => {
    sim.state.down = false;
    sim.state.failRefunds = 0;
    await clearLimits();
  });

  afterAll(async () => {
    await app.close();
    await sim.close();
    await closePools();
  });

  describe('gateway settings', () => {
    it('never returns the secrets and stores them encrypted (TC-PAY-10, TC-SEC-05)', async () => {
      const res = await owner.get('/settings/payment-gateway').expect(200);
      expect(res.body).toMatchObject({
        keyId: KEY_ID,
        mode: 'TEST',
        hasKeySecret: true,
        hasWebhookSecret: true,
      });
      expect(res.body.webhookUrl).toBe(
        `http://alpha.web.brewops.test/api/v1/webhooks/razorpay/${cafe.tenantId}`,
      );
      expect(JSON.stringify(res.body)).not.toContain(KEY_SECRET);
      const { rows } = await ownerPool.query(`SELECT * FROM tenant_payment_configs`);
      const audit = await ownerPool.query(`SELECT * FROM audit_logs`);
      for (const secret of [KEY_SECRET, ALPHA_HOOK]) {
        expect(JSON.stringify(rows)).not.toContain(secret);
        expect(JSON.stringify(audit.rows)).not.toContain(secret);
      }
    });

    it('refuses wrong keys and people without the permission', async () => {
      await owner
        .put('/settings/payment-gateway', { keyId: 'rzp_test_other00001', keySecret: 'wrong-one' })
        .expect(400);
      await owner.put('/settings/payment-gateway', { keyId: 'rzp_test_other00001' }).expect(400);
      expect((await owner.get('/settings/payment-gateway')).body.keyId).toBe(KEY_ID);
      await cashier.get('/settings/payment-gateway').expect(403);
      await owner.post('/settings/payment-gateway/test').expect(200);
    });
  });

  describe('website orders', () => {
    it('quotes the server’s price and creates the gateway order with the café’s keys (TC-PAY-03)', async () => {
      const quote = await web()
        .post('/quote', {
          outlet: 'main',
          channel: 'ONLINE',
          lines: [{ menuItemId: itemId, quantity: 2 }],
        })
        .expect(200);
      expect(quote.body).toMatchObject({ totalPaise: 21000, taxPaise: 1000 });

      const placed = await place();
      expect(placed).toMatchObject({ status: 'PENDING_PAYMENT', totalPaise: 21000 });
      const call = sim.state.calls.findLast((c) => c.path === '/orders')!;
      expect(call.keyId).toBe(KEY_ID);
      expect(call.body).toMatchObject({ amount: 21000, currency: 'INR' });
      // Unpaid orders don't reach the kitchen
      const kitchen = await owner.get('/orders/kitchen').expect(200);
      expect(kitchen.body.map((t: { pickupCode: string }) => t.pickupCode)).not.toContain(
        placed.code,
      );
    });

    it('refuses a changed total, a closed outlet and switched-off ordering', async () => {
      const stale = await web()
        .post('/orders', orderBody({ expectedTotalPaise: 100 }))
        .set('Idempotency-Key', randomUUID())
        .expect(409);
      expect(stale.body.details).toEqual({ code: 'PRICE_CHANGED', totalPaise: 21000 });
      const attempt = () =>
        web().post('/orders', orderBody()).set('Idempotency-Key', randomUUID()).expect(409);

      // Open only on a day that isn't today
      const day = new Date(Date.now() + 5.5 * 3600_000 + 3 * 86400_000).getUTCDay();
      const name = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][day];
      await ownerPool.query(`UPDATE outlets SET opening_hours = $1 WHERE id = $2`, [
        { [name!]: [{ open: '09:00', close: '18:00' }] },
        cafe.outletId,
      ]);
      expect((await attempt()).body.message).toMatch(/closed\. It opens on \w+day at 9:00 am/);
      await ownerPool.query(
        `UPDATE outlets SET opening_hours = '{}', accepts_online_orders = false WHERE id = $1`,
        [cafe.outletId],
      );
      expect((await attempt()).body.message).toMatch(/isn’t taking online orders/);
      await ownerPool.query(`UPDATE outlets SET accepts_online_orders = true WHERE id = $1`, [
        cafe.outletId,
      ]);
    });

    it('makes one order per Idempotency-Key, and survives a gateway outage on the way', async () => {
      const key = randomUUID();
      sim.state.down = true;
      await web().post('/orders', orderBody()).set('Idempotency-Key', key).expect(502);
      sim.state.down = false;
      const first = await place({}, key);
      const second = await place({}, key);
      expect(second).toEqual(first);
      const { rows } = await ownerPool.query(`SELECT id FROM orders WHERE idempotency_key = $1`, [
        `web:${key}`,
      ]);
      expect(rows).toHaveLength(1);
    });
  });

  describe('webhooks', () => {
    it('places the order from the webhook; the browser’s callback after it is harmless (TC-PAY-08)', async () => {
      const placed = await place();
      const gatewayOrderId = placed.checkout!.gatewayOrderId;
      const payment = sim.pay(gatewayOrderId);
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      const verify = await web()
        .post(`/orders/${placed.token}/verify`, {
          gatewayOrderId,
          gatewayPaymentId: payment.id,
          signature: sim.signature(KEY_SECRET, `${gatewayOrderId}|${payment.id}`),
        })
        .expect(200);
      expect(verify.body.status).toBe('PLACED');
      const order = await byCode(placed.code);
      expect(order).toMatchObject({ status: 'PLACED', paymentStatus: 'PAID', paidPaise: 21000 });
      expect(order.payments).toHaveLength(1);
      expect(order.payments[0]).toMatchObject({ method: 'ONLINE', reference: payment.id });
      expect(order.invoice?.status).toBe('ISSUED');
    });

    it('also works the other way round, and refuses a made-up browser signature', async () => {
      const placed = await place();
      const gatewayOrderId = placed.checkout!.gatewayOrderId;
      const payment = sim.pay(gatewayOrderId);
      const body = { gatewayOrderId, gatewayPaymentId: payment.id };
      await web()
        .post(`/orders/${placed.token}/verify`, { ...body, signature: 'a'.repeat(64) })
        .expect(400);
      expect((await byCode(placed.code)).status).toBe('PENDING_PAYMENT');
      const signature = sim.signature(KEY_SECRET, `${gatewayOrderId}|${payment.id}`);
      await web()
        .post(`/orders/${placed.token}/verify`, { ...body, signature })
        .expect(200);
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      expect((await byCode(placed.code)).payments).toHaveLength(1);
    });

    it('refuses a wrong signature, and another café’s secret (TC-PAY-04, TC-PAY-07)', async () => {
      const placed = await place();
      const payment = sim.pay(placed.checkout!.gatewayOrderId);
      await hook(sim.paidWebhook(payment, 'nobody-knows-this')).expect(401);
      await hook(sim.paidWebhook(payment, BETA_HOOK)).expect(401);
      // Signed properly by Beta, sent to Beta: Beta has no such payment request
      await hook(sim.paidWebhook(payment, BETA_HOOK), beta.tenantId, 'beta').expect(200);
      const { body, headers } = sim.paidWebhook(payment, ALPHA_HOOK);
      await hook({ body: body.replace('21000', '21001'), headers }).expect(401);
      expect((await byCode(placed.code)).status).toBe('PENDING_PAYMENT');
    });

    it('takes the ingredients once, when the order is paid (TASKS P6-04)', async () => {
      const milk = await owner
        .post('/inventory/ingredients', { name: 'Milk', unit: 'ML' })
        .expect(201);
      await owner
        .put(`/inventory/recipes/items/${itemId}`, {
          lines: [{ ingredientId: milk.body.id, quantity: 200, unit: 'ML' }],
        })
        .expect(200);
      const level = async () => (await owner.get('/stock/levels').expect(200)).body[0].quantity;
      const placed = await place(); // two portions
      expect(await level()).toBe(0);
      const message = paidHook(placed.checkout!.gatewayOrderId);
      await Promise.all([1, 2, 3].map(() => hook(message)));
      expect(await level()).toBe(-400);
      const { id } = await byCode(placed.code);
      await owner.post(`/orders/${id}/cancel`, { reason: 'Changed mind' }).expect(200);
      expect(await level()).toBe(0);
    });

    it('processes an event once, also when it arrives five times at once (TC-PAY-05)', async () => {
      const placed = await place();
      const message = paidHook(placed.checkout!.gatewayOrderId);
      const results = await Promise.all(Array.from({ length: 5 }, () => hook(message)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
      const order = await byCode(placed.code);
      expect(order.payments).toHaveLength(1);
      expect(order.paidPaise).toBe(21000);
      const { rows } = await ownerPool.query(
        `SELECT status, payload FROM webhook_events WHERE event_id = $1`,
        [message.headers['x-razorpay-event-id']],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('PROCESSED');
      // The payer's phone, email and UPI id aren't kept
      expect(JSON.stringify(rows[0].payload)).not.toMatch(/9800000000|payer@/);
    });

    it('doesn’t accept a different amount, and tells the manager (TC-PAY-06)', async () => {
      const placed = await place();
      const payment = sim.pay(placed.checkout!.gatewayOrderId, { amount: 100 });
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      const order = await byCode(placed.code);
      expect(order).toMatchObject({ status: 'PENDING_PAYMENT', paidPaise: 0 });
      expect(order.syncConflict).toContain(payment.id);
      const cleared = await owner.post(`/orders/${order.id}/checked`).expect(200);
      expect(cleared.body.syncConflict).toBeNull();
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      expect((await byCode(placed.code)).syncConflict).toBeNull();
    });
  });

  describe('payments job', () => {
    it('finds a payment whose webhook never came, also one that still had to be captured', async () => {
      const placed = await place();
      const other = await place();
      sim.pay(placed.checkout!.gatewayOrderId);
      sim.pay(other.checkout!.gatewayOrderId, { status: 'authorized' });
      await sweep(new Date(Date.now() + 5 * 60_000));
      expect((await byCode(placed.code)).status).toBe('PLACED');
      expect((await byCode(other.code)).status).toBe('PLACED');
    });

    it('cancels after 15 minutes and refunds a payment that comes later (TC-PAY-09)', async () => {
      const placed = await place();
      await sweep(new Date(Date.now() + 14 * 60_000));
      expect((await byCode(placed.code)).status).toBe('PENDING_PAYMENT');
      const later = new Date(Date.now() + 16 * 60_000);
      sim.state.down = true;
      await sweep(later);
      expect((await byCode(placed.code)).status).toBe('PENDING_PAYMENT'); // can't know yet
      sim.state.down = false;
      await sweep(later);
      expect((await byCode(placed.code)).status).toBe('CANCELLED');

      const payment = sim.pay(placed.checkout!.gatewayOrderId);
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      const order = await byCode(placed.code);
      expect(order).toMatchObject({ status: 'CANCELLED', paidPaise: 0 });
      expect(order.syncConflict).toMatch(/after the order was cancelled.*being refunded/);
      expect([...sim.refunds.values()].filter((r) => r.payment_id === payment.id)).toMatchObject([
        { amount: 21000 },
      ]);
      expect(await messages(order.id)).toEqual([]);
    });

    it('keeps trying a refund the gateway refuses, without refunding twice', async () => {
      const { order } = await placePaid();
      sim.state.failRefunds = 2;
      await owner.post(`/orders/${order.id}/cancel`, { reason: 'Out of milk' }).expect(200);
      const mine = () =>
        [...sim.refunds.values()].filter((r) => r.payment_id === order.payments[0]!.reference);
      expect(mine()).toHaveLength(0);
      for (let i = 0; i < 4; i++) {
        await ownerPool.query(
          `UPDATE gateway_refunds SET next_attempt_at = now() - interval '1 s'`,
        );
        await sweep();
      }
      expect(mine()).toHaveLength(1);
      expect((await byCode(order.pickupCode!)).gatewayRefunds).toEqual([
        { amountPaise: 21000, status: 'PROCESSED' },
      ]);
    });
  });

  describe('accepting and refunding', () => {
    it('rejecting cancels, refunds and tells the customer (TC-ORD-13)', async () => {
      const { order } = await placePaid();
      const rejected = await cashier
        .post(`/orders/${order.id}/reject`, { reason: 'Kitchen closed' })
        .expect(200);
      expect(rejected.body).toMatchObject({
        status: 'CANCELLED',
        paymentStatus: 'REFUNDED',
        gatewayRefunds: [{ amountPaise: 21000, status: 'PROCESSED' }],
      });
      expect(rejected.body.invoice.status).toBe('CANCELLED');
      await waitFor(async () => (await messages(order.id)).length === 2);
      expect((await messages(order.id)).map((m) => m.template)).toEqual([
        'ORDER_CONFIRMED',
        'ORDER_CANCELLED',
      ]);
      await cashier.post(`/orders/${order.id}/reject`, { reason: 'Again' }).expect(409);
    });

    it('a cashier accepts; auto-accept skips that', async () => {
      const { order } = await placePaid();
      const accepted = await cashier
        .post(`/orders/${order.id}/transition`, { to: 'ACCEPTED' })
        .expect(200);
      expect(accepted.body.status).toBe('ACCEPTED');
      await owner.patch(`/outlets/${cafe.outletId}`, { autoAcceptOnline: true }).expect(200);
      expect((await placePaid()).order.status).toBe('ACCEPTED');
      await owner.patch(`/outlets/${cafe.outletId}`, { autoAcceptOnline: false }).expect(200);
    });

    it('refunds in parts through the gateway, never more than was paid (TC-PAY-12)', async () => {
      const { order } = await placePaid();
      for (const to of ['ACCEPTED', 'PREPARING', 'READY', 'COMPLETED']) {
        await owner.post(`/orders/${order.id}/transition`, { to }).expect(200);
      }
      const refund = (amountPaise: number) =>
        owner.post(`/orders/${order.id}/refund`, {
          amountPaise,
          method: 'ONLINE',
          reason: 'Cold coffee',
        });
      await refund(21001).expect(400);
      const first = await refund(10500).expect(200);
      expect(first.body).toMatchObject({
        paymentStatus: 'PARTIALLY_REFUNDED',
        onlineRefundablePaise: 10500,
      });
      const second = await refund(10500).expect(200);
      expect(second.body).toMatchObject({ status: 'REFUNDED', refundedPaise: 21000 });
      await refund(1).expect(409);
      const invoice = await owner.get(`/orders/${order.id}/invoice`).expect(200);
      // TC-INV-07
      expect(invoice.body.creditNotes[0]).toMatchObject({
        taxablePaise: 10000,
        cgstPaise: 250,
        sgstPaise: 250,
      });
    });

    it('flags the order when the bank fails a refund', async () => {
      const { order } = await placePaid();
      await owner.post(`/orders/${order.id}/cancel`, { reason: 'Mistake' }).expect(200);
      await ownerPool.query(`UPDATE gateway_refunds SET status = 'PENDING' WHERE order_id = $1`, [
        order.id,
      ]);
      const refund = [...sim.refunds.values()].find(
        (r) => r.payment_id === order.payments[0]!.reference,
      )!;
      await hook(sim.webhook('refund.failed', { refund }, ALPHA_HOOK)).expect(200);
      const after = await byCode(order.pickupCode!);
      expect(after.gatewayRefunds[0]!.status).toBe('FAILED');
      expect(after.syncConflict).toMatch(/refund of ₹210.00 .* failed/);
    });
  });

  describe('table orders', () => {
    it('are tagged with the table and paid at the counter (TC-E2E-05)', async () => {
      const placed = await place({ tableCode, phone: null, consent: false, payment: 'COUNTER' });
      expect(placed).toMatchObject({ status: 'PLACED', type: 'DINE_IN', checkout: null });
      const order = await byCode(placed.code);
      expect(order).toMatchObject({
        channel: 'TABLE',
        tableName: 'T5',
        paymentStatus: 'UNPAID',
        invoice: null,
      });
      const settled = await cashier
        .post(`/orders/${order.id}/settle`, { payments: [{ method: 'CASH', amountPaise: 21000 }] })
        .expect(200);
      expect(settled.body).toMatchObject({ status: 'PLACED', paymentStatus: 'PAID' });
      expect(settled.body.invoice.number).toBeTruthy();
    });

    it('can still be paid online from the tracker; paying twice sends one back', async () => {
      const placed = await place({ tableCode, phone: '9822222222', payment: 'COUNTER' });
      const tracked = await web().get(`/track/${placed.token}`).expect(200);
      expect(tracked.body.canPay).toBe(true);
      const checkout = (await web().post(`/orders/${placed.token}/checkout`).expect(200))
        .body as CheckoutDto;
      // Anyone with the short code can get here: no personal details
      expect(checkout).toMatchObject({ customerName: null, customerPhone: null });
      const order = await byCode(placed.code);
      await cashier
        .post(`/orders/${order.id}/settle`, { payments: [{ method: 'CASH', amountPaise: 21000 }] })
        .expect(200);
      const payment = sim.pay(checkout.gatewayOrderId);
      await hook(sim.paidWebhook(payment, ALPHA_HOOK)).expect(200);
      const after = await byCode(placed.code);
      expect(after).toMatchObject({ paidPaise: 21000, paymentStatus: 'PAID', refundedPaise: 0 });
      expect(after.payments).toHaveLength(1);
      expect(after.syncConflict).toMatch(/already paid.*being refunded/);
      expect([...sim.refunds.values()].some((r) => r.payment_id === payment.id)).toBe(true);
    });

    it('needs a real table and an online payment for pickup', async () => {
      const send = (extra: object) =>
        web().post('/orders', orderBody(extra)).set('Idempotency-Key', randomUUID());
      await send({ tableCode: 'zzzzzzzz' }).expect(404);
      await send({ payment: 'COUNTER' }).expect(400);
      await send({ phone: null }).expect(400);
      await send({ consent: false }).expect(400);
    });
  });

  describe('online payment at the counter (TC-PAY-11)', () => {
    const counterOrder = async () =>
      (
        await cashier
          .post('/orders', {
            type: 'TAKEAWAY',
            lines: [{ menuItemId: itemId, quantity: 1 }],
            awaitOnline: true,
          })
          .expect(201)
      ).body as OrderDto;

    it('shows a UPI QR and is accepted once it is paid, in the cashier’s shift', async () => {
      const order = await counterOrder();
      expect(order).toMatchObject({ status: 'PENDING_PAYMENT', channel: 'POS', invoice: null });
      const first = await cashier
        .post(`/orders/${order.id}/payment-request`, { kind: 'QR' })
        .expect(201);
      expect(first.body).toMatchObject({ kind: 'QR', amountPaise: 10500 });
      expect(first.body.imageUrl).toMatch(/\/qr\/qr_/);
      // A new QR replaces the old one
      await cashier.post(`/orders/${order.id}/payment-request`, { kind: 'QR' }).expect(201);
      const mine = [...sim.requests.values()].filter((r) => r.kind === 'qr').slice(-2);
      expect(mine.map((r) => r.status)).toEqual(['closed', 'open']);
      await hook(sim.paidWebhook(sim.pay(mine[1]!.id), ALPHA_HOOK)).expect(200);
      const paid = (await cashier.get(`/orders/${order.id}`).expect(200)).body as OrderDto;
      expect(paid).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'PAID' });
      const shift = await cashier.get('/pos/shift').expect(200);
      const report = await owner.get(`/pos/shifts/${shift.body.id}/report`).expect(200);
      expect(report.body.byMethod).toContainEqual(
        expect.objectContaining({ method: 'ONLINE', netPaise: 10500 }),
      );
    });

    it('a payment link works too, and the counter can ask the gateway itself', async () => {
      const order = await counterOrder();
      await cashier.post(`/orders/${order.id}/payment-request`, { kind: 'LINK' }).expect(400);
      const link = await cashier
        .post(`/orders/${order.id}/payment-request`, { kind: 'LINK', phone: '9833333333' })
        .expect(201);
      expect(sim.state.calls.at(-1)!.body).toMatchObject({
        customer: { contact: '+919833333333' },
        notify: { sms: true },
      });
      const before = await cashier.post(`/orders/${order.id}/payment-check`).expect(200);
      expect(before.body.status).toBe('PENDING_PAYMENT');
      sim.pay(new URL(link.body.url).searchParams.get('pay')!);
      const after = await cashier.post(`/orders/${order.id}/payment-check`).expect(200);
      expect(after.body).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'PAID' });
    });

    it('an unpaid QR runs out; the customer can also pay cash instead', async () => {
      const unpaid = await counterOrder();
      await cashier.post(`/orders/${unpaid.id}/payment-request`, { kind: 'QR' }).expect(201);
      await sweep(new Date(Date.now() + 20 * 60_000));
      expect((await cashier.get(`/orders/${unpaid.id}`)).body.status).toBe('CANCELLED');

      const order = await counterOrder();
      await cashier.post(`/orders/${order.id}/payment-request`, { kind: 'QR' }).expect(201);
      const settled = await cashier
        .post(`/orders/${order.id}/settle`, { payments: [{ method: 'CASH', amountPaise: 10500 }] })
        .expect(200);
      expect(settled.body).toMatchObject({ status: 'ACCEPTED', paymentStatus: 'PAID' });
      expect([...sim.requests.values()].at(-1)!.status).toBe('closed');
    });
  });

  describe('customer sign-in (TC-AUTH-12, TC-AUTH-13)', () => {
    const phone = '9844444444';
    const codeFor = () => (sms.mock.lastCall as [string, string, string[]])[2][0]!;
    const wrong = (code: string) => (code === '000000' ? '111111' : '000000');
    const signIn = (code: string, extra: object = {}) =>
      web().post('/customer/sign-in', { phone, code, consent: true, ...extra });

    it('signs in with the right code, once', async () => {
      await web().post('/customer/otp', { phone }).expect(204);
      expect(sms).toHaveBeenLastCalledWith(`+91${phone}`, 'OTP', [
        expect.stringMatching(/^\d{6}$/),
        'Café alpha',
      ]);
      await web().post('/customer/sign-in', { phone, code: codeFor() }).expect(400); // no consent
      const res = await signIn(codeFor()).expect(200);
      expect(res.body).toMatchObject({ phone: `+91${phone}`, marketing: false });
      const raw = (res.headers['set-cookie'] as unknown as string[]).join();
      expect(raw).toMatch(/HttpOnly/);
      expect(raw).toMatch(/SameSite=Strict/);
      const cookie = cookieFrom(res, 'brewops_customer')!;
      expect((await web().get('/customer', cookie)).body.customer.phone).toBe(`+91${phone}`);
      // Another café doesn't know this session
      expect((await http('beta').get('/customer', cookie)).body.customer).toBeNull();
      await signIn(codeFor()).expect(401);
      await web().post('/customer/sign-out', {}, cookie).expect(204);
      expect((await web().get('/customer', cookie)).body.customer).toBeNull();
    });

    it('three wrong codes end it, and so do five minutes', async () => {
      await web().post('/customer/otp', { phone }).expect(204);
      const code = codeFor();
      for (let i = 0; i < 3; i++) await signIn(wrong(code)).expect(401);
      await signIn(code).expect(401);

      await web().post('/customer/otp', { phone }).expect(204);
      const redis = app.get<Redis>(REDIS);
      const key = `otp:${cafe.tenantId}:+91${phone}`;
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(290);
      expect(ttl).toBeLessThanOrEqual(300);
      await redis.pexpire(key, 1);
      await new Promise((r) => setTimeout(r, 20));
      await signIn(codeFor()).expect(401);
    });

    it('the fourth code within 15 minutes is refused and not sent', async () => {
      for (let i = 0; i < 3; i++) await web().post('/customer/otp', { phone }).expect(204);
      const sent = sms.mock.calls.length;
      await web().post('/customer/otp', { phone }).expect(429);
      expect(sms.mock.calls).toHaveLength(sent);
    });

    it('shows orders, exports the data and deletes it (TC-SEC-10)', async () => {
      await web().post('/customer/otp', { phone }).expect(204);
      const cookie = cookieFrom(
        await signIn(codeFor(), { marketing: true }).expect(200),
        'brewops_customer',
      )!;
      // The verified number is used, whatever the form says
      const placed = await place({ phone: '9899999999', name: 'Meera' }, randomUUID(), cookie);
      await hook(paidHook(placed.checkout!.gatewayOrderId)).expect(200);
      const order = await byCode(placed.code);
      expect(order.customerPhone).toBe(`+91${phone}`);

      const history = await web().get('/customer/orders', cookie).expect(200);
      expect(history.body[0]).toMatchObject({ number: order.number, totalPaise: 21000 });
      expect(history.body[0].lines[0]).toMatchObject({ menuItemId: itemId, quantity: 2 });
      await web().get('/customer/orders').expect(401);

      const data = await web().get('/customer/export', cookie).expect(200);
      expect(data.body.customer).toMatchObject({ phone: `+91${phone}`, name: 'Meera' });
      expect(data.body.orders[0]).toMatchObject({ number: order.number, total: 210 });

      await waitFor(async () => (await messages(order.id)).length > 0);
      await web().delete('/customer', cookie).expect(204);
      expect((await web().get('/customer', cookie)).body.customer).toBeNull();
      const after = await byCode(placed.code);
      expect(after).toMatchObject({ customerName: null, customerPhone: null, paidPaise: 21000 });
      expect(after.invoice?.number).toBe(order.invoice!.number);
      for (const table of ['customers', 'orders', 'order_items', 'notifications']) {
        const { rows } = await ownerPool.query(`SELECT * FROM ${table} WHERE tenant_id = $1`, [
          cafe.tenantId,
        ]);
        expect(JSON.stringify(rows)).not.toMatch(new RegExp(`${phone}|Meera`));
      }
    });
  });

  describe('messages', () => {
    it('tries again when the SMS provider fails, without holding up the order (TC-NOT-01)', async () => {
      const { order } = await placePaid();
      for (const to of ['ACCEPTED', 'PREPARING']) {
        await owner.post(`/orders/${order.id}/transition`, { to }).expect(200);
      }
      await waitFor(async () => (await messages(order.id))[0]?.status === 'SENT');
      sms.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('down'));
      await owner.post(`/orders/${order.id}/transition`, { to: 'READY' }).expect(200);
      await waitFor(async () => (await messages(order.id))[1]?.status === 'SENT');
      expect((await messages(order.id))[1]).toMatchObject({
        template: 'ORDER_READY',
        attempts: 3,
      });
      expect(sms).toHaveBeenLastCalledWith('+919811111111', 'ORDER_READY', [
        'Café alpha',
        `#${order.number}`,
        order.pickupCode,
      ]);
      // Recalled and ready again: told once
      await owner.post(`/orders/${order.id}/transition`, { to: 'PREPARING' }).expect(200);
      await owner.post(`/orders/${order.id}/transition`, { to: 'READY' }).expect(200);
      expect(await messages(order.id)).toHaveLength(2);
    });

    it('sends offers only to those who agreed (TC-NOT-02)', async () => {
      const queue = (recipient: string) =>
        runAsTenant(cafe.tenantId, () =>
          app.get(NotificationsService).queue({
            template: 'ORDER_READY',
            recipient,
            variables: ['x', 'y', 'z'],
            marketing: true,
          }),
        );
      await ownerPool.query(
        `INSERT INTO customers (id, tenant_id, phone, consent_at, marketing_consent_at, updated_at)
         VALUES (gen_random_uuid(), $1, '+919855555551', now(), now(), now()),
                (gen_random_uuid(), $1, '+919855555552', now(), NULL, now())`,
        [cafe.tenantId],
      );
      expect(await queue('+919855555551')).toBeTruthy();
      expect(await queue('+919855555552')).toBeNull();
    });
  });
});
