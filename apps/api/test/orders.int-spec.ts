import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  financialYearLabel,
  formatOfflineInvoiceNumber,
  gstinCheckCharacter,
  istDayBounds,
} from '@brewops/shared';
import { randomUUID } from 'node:crypto';
import { runAsTenant } from '../src/common/context/request-context';
import { InvoicesService } from '../src/modules/billing/invoices.service';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { createTestApp } from './utils/app';
import { appPool, closePools, ownerPool } from './utils/db';
import {
  addOutlet,
  addStaff,
  as,
  bootstrap,
  createCafe,
  login,
  pinSession,
  registerDevice,
  type Cafe,
} from './utils/fixtures';

const GSTIN = '29ABCDE1234F1Z' + gstinCheckCharacter('29ABCDE1234F1Z');
const FY = financialYearLabel(new Date());
const FY_COMPACT = financialYearLabel(new Date(), 'compact');

type Api = ReturnType<typeof as>;
const line = (menuItemId: string, quantity = 1, extra: object = {}) => ({
  menuItemId,
  quantity,
  ...extra,
});
const cash = (amountPaise: number, tenderedPaise?: number) => ({
  method: 'CASH',
  amountPaise,
  tenderedPaise,
});

describe('Orders, payments, shifts and invoices (TASKS P3-02…P3-09, P3-14)', () => {
  let app: NestExpressApplication;
  let cafe: Cafe;
  let ownerToken: string;
  let owner: Api;
  let cashier: Api;
  let barista: Api;
  let runner: Api;
  let deviceCookie: string;
  let shiftId: string;
  let cashierId: string;
  let managerId: string;
  const item: Record<string, string> = {};

  /** Moves an order through the kitchen to COMPLETED */
  async function complete(id: string) {
    await barista.post(`/orders/${id}/transition`, { to: 'PREPARING' }).expect(200);
    await barista.post(`/orders/${id}/transition`, { to: 'READY' }).expect(200);
    await cashier.post(`/orders/${id}/transition`, { to: 'COMPLETED' }).expect(200);
  }

  beforeAll(async () => {
    app = await createTestApp();
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
    await ownerPool.query(
      `UPDATE outlets SET gst_registration_type = 'REGULAR', gstin = $1, prices_include_tax = false,
              invoice_prefix = 'MG1' WHERE id = $2`,
      [GSTIN, cafe.outletId],
    );
    ownerToken = (await login(app, 'alpha', cafe.ownerEmail)).token;
    owner = as(app, 'alpha', ownerToken, cafe.outletId);

    const taxes = await owner.get('/menu/tax-classes').expect(200);
    const gst = taxes.body.find((t: { rateBp: number }) => t.rateBp === 500).id;
    const exempt = taxes.body.find((t: { rateBp: number }) => t.rateBp === 0).id;
    const category = await owner.post('/menu/categories', { name: 'Counter' }).expect(201);
    const milk = await owner
      .post('/menu/modifier-groups', {
        name: 'Milk',
        minSelect: 0,
        maxSelect: 1,
        modifiers: [{ name: 'Oat milk', pricePaise: 3000 }],
      })
      .expect(201);
    item.oat = milk.body.modifiers[0].id;
    const add = async (name: string, pricePaise: number, taxClassId: string, extra = {}) =>
      (
        await owner
          .post('/menu/items', {
            categoryId: category.body.id,
            name,
            pricePaise,
            taxClassId,
            ...extra,
          })
          .expect(201)
      ).body;
    item.croissant = (await add('Croissant', 10000, gst)).id;
    item.water = (await add('Bottled water', 5000, exempt)).id;
    item.muffin = (await add('Muffin', 9000, gst)).id;
    const latte = await add('Latte', 16000, gst, {
      variants: [
        { name: 'S', priceDeltaPaise: 0 },
        { name: 'M', priceDeltaPaise: 2000 },
      ],
      modifierGroupIds: [milk.body.id],
    });
    item.latte = latte.id;
    item.latteM = latte.variants.find((v: { name: string }) => v.name === 'M').id;
    await owner.put(`/menu/items/${item.muffin}/availability`, { isAvailable: false }).expect(200);

    cashierId = await addStaff(cafe, {
      name: 'Cara Cashier',
      pin: '1111',
      roles: [{ roleId: cafe.roles.cashier! }],
    });
    managerId = await addStaff(cafe, {
      name: 'Manny Manager',
      pin: '2222',
      roles: [{ roleId: cafe.roles.manager! }],
    });
    const baristaId = await addStaff(cafe, {
      name: 'Bea Barista',
      pin: '3333',
      roles: [{ roleId: cafe.roles.barista! }],
    });
    const runnerRole = await owner
      .post('/roles', { name: 'Runner', permissions: ['orders.view', 'kitchen.view'] })
      .expect(201);
    const runnerId = await addStaff(cafe, {
      name: 'Ravi Runner',
      pin: '4444',
      roles: [{ roleId: runnerRole.body.id }],
    });

    deviceCookie = await registerDevice(app, 'alpha', ownerToken, cafe.outletId, 'Register 1');
    const pin = (userId: string, code: string) =>
      pinSession(app, 'alpha', deviceCookie, userId, code);
    cashier = as(app, 'alpha', await pin(cashierId, '1111'));
    barista = as(app, 'alpha', await pin(baristaId, '3333'));
    runner = as(app, 'alpha', await pin(runnerId, '4444'));
  });

  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('TC-SHIFT-01 cash needs an open shift; TC-SHIFT-03 one open shift per register', async () => {
    const res = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.croissant!, 2)],
        payments: [cash(21000)],
      })
      .expect(409);
    expect(res.body.message).toMatch(/open a shift/i);
    // A password session on the dashboard is not a register
    await owner.post('/pos/shift/open', { openingCashPaise: 0 }).expect(409);

    const shift = await cashier.post('/pos/shift/open', { openingCashPaise: 100000 }).expect(201);
    shiftId = shift.body.id;
    expect(shift.body).toMatchObject({ deviceName: 'Register 1', openedByName: 'Cara Cashier' });
    await cashier.post('/pos/shift/open', { openingCashPaise: 0 }).expect(409);
  });

  it('TC-ORD-01 / TC-GST-01 / TC-INV-01 prices come from the menu; first invoice number', async () => {
    const res = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.croissant!, 2, { unitPricePaise: 100 })],
        payments: [cash(21000, 50000)],
      })
      .expect(201);
    expect(res.body).toMatchObject({
      status: 'ACCEPTED',
      paymentStatus: 'PAID',
      docType: 'TAX_INVOICE',
      totals: {
        taxablePaise: 20000,
        cgstPaise: 500,
        sgstPaise: 500,
        roundOffPaise: 0,
        totalPaise: 21000,
      },
    });
    expect(res.body.payments[0]).toMatchObject({ tenderedPaise: 50000, changePaise: 29000 });
    expect(res.body.invoice.number).toBe(`MG1/${FY}/000001`);
    expect(res.body.invoice.number).toHaveLength(16);

    const invoice = await cashier.get(`/orders/${res.body.id}/invoice`).expect(200);
    expect(invoice.body).toMatchObject({
      docType: 'TAX_INVOICE',
      seller: { gstin: GSTIN, stateCode: '29', stateName: 'Karnataka' },
      lines: [{ sacHsnCode: '996331', quantity: 2, taxablePaise: 20000, cgstPaise: 500 }],
      taxSummary: [{ rateBp: 500, taxablePaise: 20000, cgstPaise: 500, sgstPaise: 500 }],
      declaration: null,
    });
  });

  it('TC-ORD-02 the same Idempotency-Key never makes a second order', async () => {
    const body = { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] };
    const a = await cashier
      .post('/orders', body)
      .set('Idempotency-Key', 'retry-key-0001')
      .expect(201);
    const b = await cashier
      .post('/orders', body)
      .set('Idempotency-Key', 'retry-key-0001')
      .expect(201);
    expect(b.body.id).toBe(a.body.id);
    const { rows } = await ownerPool.query(
      `SELECT count(*)::int AS n FROM orders WHERE idempotency_key = 'retry-key-0001'`,
    );
    expect(rows[0].n).toBe(1);
  });

  it('TC-ORD-03 sold-out item → 409 naming it; TC-ORD-04 another café’s item → 400', async () => {
    const soldOut = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.muffin!)], payments: [cash(9450)] })
      .expect(409);
    expect(soldOut.body.message).toMatch(/Muffin is sold out/);

    const beta = await createCafe(app, 'beta');
    const betaOwner = as(
      app,
      'beta',
      (await login(app, 'beta', beta.ownerEmail)).token,
      beta.outletId,
    );
    const tax = (await betaOwner.get('/menu/tax-classes').expect(200)).body[0].id;
    const cat = await betaOwner.post('/menu/categories', { name: 'B' }).expect(201);
    const foreign = await betaOwner
      .post('/menu/items', {
        categoryId: cat.body.id,
        name: 'Beta bun',
        pricePaise: 5000,
        taxClassId: tax,
      })
      .expect(201);
    await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(foreign.body.id)], payments: [cash(5250)] })
      .expect(400);
    // …and Café B can't read Café A's orders
    const mine = await cashier.get('/orders?scope=today').expect(200);
    await betaOwner.get(`/orders/${mine.body[0].id}`).expect(404);
  });

  it('TC-PAY-01 change is given; too little cash is refused (TC-GST-06 discount before tax)', async () => {
    const body = {
      type: 'TAKEAWAY',
      lines: [line(item.croissant!, 2)],
      discount: { type: 'PERCENT', value: 1000 },
    };
    await cashier.post('/orders', { ...body, payments: [cash(18900, 15000)] }).expect(400);
    const res = await cashier
      .post('/orders', { ...body, payments: [cash(18900, 20000)] })
      .expect(201);
    expect(res.body.totals).toMatchObject({
      discountPaise: 2000,
      taxablePaise: 18000,
      totalPaise: 18900,
    });
    expect(res.body.payments[0].changePaise).toBe(1100);
  });

  it('TC-PAY-02 split payment: cash + UPI, both on the receipt', async () => {
    const lines = [line(item.croissant!, 2)];
    const discount = { type: 'PERCENT', value: 1000 };
    await cashier
      .post('/orders', { type: 'TAKEAWAY', lines, discount, payments: [cash(10000)] })
      .expect(400);
    const res = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines,
        discount,
        payments: [cash(10000), { method: 'UPI', amountPaise: 8900, reference: 'UPI-123' }],
      })
      .expect(201);
    expect(res.body.paymentStatus).toBe('PAID');
    const invoice = await cashier.get(`/invoices/${res.body.invoice.id}`).expect(200);
    expect(invoice.body.payments).toEqual([
      { method: 'CASH', amountPaise: 10000, tenderedPaise: 10000, changePaise: 0 },
      { method: 'UPI', amountPaise: 8900, tenderedPaise: null, changePaise: null },
    ]);
  });

  it('TC-GST-07 sizes and add-ons are priced by the server', async () => {
    const res = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.latte!, 2, { variantId: item.latteM, modifierIds: [item.oat] })],
        payments: [cash(44100)],
      })
      .expect(201);
    expect(res.body.totals).toMatchObject({
      taxablePaise: 42000,
      cgstPaise: 1050,
      totalPaise: 44100,
    });
    expect(res.body.orderLines[0]).toMatchObject({
      name: 'Latte (M)',
      unitPricePaise: 21000,
      modifiers: [{ name: 'Oat milk', pricePaise: 3000 }],
    });
  });

  it('TC-ORD-11 a discount above the cashier’s limit needs a manager’s PIN, and is audited', async () => {
    const body = {
      type: 'TAKEAWAY',
      lines: [line(item.croissant!, 2)],
      discount: { type: 'PERCENT', value: 2000, reason: 'Regular customer' },
      payments: [cash(16800)],
    };
    const refused = await cashier.post('/orders', body).expect(403);
    expect(refused.body.details).toMatchObject({
      code: 'DISCOUNT_APPROVAL_REQUIRED',
      limitBp: 1000,
    });
    await cashier
      .post('/orders', { ...body, approval: { userId: managerId, pin: '9999' } })
      .expect(403);
    const res = await cashier
      .post('/orders', { ...body, approval: { userId: managerId, pin: '2222' } })
      .expect(201);
    expect(res.body).toMatchObject({
      discountApprovedByName: 'Manny Manager',
      totals: { discountPaise: 4000, totalPaise: 16800 },
    });
    const { rows } = await ownerPool.query(
      `SELECT user_id, after FROM audit_logs WHERE action = 'order.discount_approved' AND entity_id = $1`,
      [res.body.id],
    );
    expect(rows[0]).toMatchObject({
      user_id: cashierId,
      after: { approvedById: managerId, discountBp: 2000, reason: 'Regular customer' },
    });
  });

  it('TC-ORD-12 discount bigger than the bill → 400; 100% without permission → 403', async () => {
    const lines = [line(item.croissant!, 2)];
    await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines,
        discount: { type: 'FLAT', value: 30000 },
        payments: [cash(1)],
      })
      .expect(400);
    const all = {
      type: 'TAKEAWAY',
      lines,
      discount: { type: 'PERCENT', value: 10000 },
      payments: [cash(1)],
    };
    await cashier.post('/orders', all).expect(403);
    const tooBig = await cashier
      .post('/orders', { ...all, approval: { userId: managerId, pin: '2222' } })
      .expect(403);
    expect(tooBig.body.message).toMatch(/can’t approve/);
  });

  it('pay later: dine-in at a table, settled at the end; takeaway pays up front', async () => {
    const table = await owner.post(`/outlets/${cafe.outletId}/tables`, { name: 'T5' }).expect(201);
    await cashier.post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)] }).expect(400);
    const order = await cashier
      .post('/orders', {
        type: 'DINE_IN',
        tableId: table.body.id,
        lines: [line(item.croissant!, 2)],
      })
      .expect(201);
    expect(order.body).toMatchObject({ tableName: 'T5', paymentStatus: 'UNPAID', invoice: null });

    const paid = await cashier
      .post(`/orders/${order.body.id}/settle`, {
        payments: [cash(11000), { method: 'CARD', amountPaise: 10000, reference: 'slip 42' }],
      })
      .expect(200);
    expect(paid.body).toMatchObject({ paymentStatus: 'PAID', balancePaise: 0 });
    expect(paid.body.invoice.number).toMatch(new RegExp(`^MG1/${FY}/\\d{6}$`));
    await cashier.post(`/orders/${order.body.id}/settle`, { payments: [cash(100)] }).expect(409);
  });

  it('TC-ORD-05…07 kitchen moves need their permission and are all in the history', async () => {
    const order = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] })
      .expect(201);
    const id = order.body.id;
    await runner.post(`/orders/${id}/transition`, { to: 'PREPARING' }).expect(403);
    // A kitchen-only person sees open tickets without the orders permission
    const cookRole = await owner
      .post('/roles', { name: 'Line cook', permissions: ['kitchen.view', 'kitchen.update_status'] })
      .expect(201);
    const cookId = await addStaff(cafe, {
      name: 'Cody Cook',
      pin: '5555',
      roles: [{ roleId: cookRole.body.id }],
    });
    const cook = as(app, 'alpha', await pinSession(app, 'alpha', deviceCookie, cookId, '5555'));
    const kitchen = await cook.get('/orders/kitchen').expect(200);
    expect(kitchen.body.map((t: { id: string }) => t.id)).toContain(id);
    await cook.get('/orders?scope=open').expect(403);
    await cook.get(`/orders/${id}`).expect(403);
    await barista.post(`/orders/${id}/transition`, { to: 'PREPARING' }).expect(200);
    await barista.post(`/orders/${id}/transition`, { to: 'READY' }).expect(200);
    await barista.post(`/orders/${id}/transition`, { to: 'PLACED' }).expect(409);
    await cashier.post(`/orders/${id}/transition`, { to: 'COMPLETED' }).expect(200);
    await barista.post(`/orders/${id}/transition`, { to: 'PREPARING' }).expect(409);

    const detail = await cashier.get(`/orders/${id}`).expect(200);
    expect(
      detail.body.history.map((h: { from: string; to: string; userName: string }) => [
        h.from,
        h.to,
        h.userName,
      ]),
    ).toEqual([
      [null, 'PLACED', 'Cara Cashier'],
      ['PLACED', 'ACCEPTED', null],
      ['ACCEPTED', 'PREPARING', 'Bea Barista'],
      ['PREPARING', 'READY', 'Bea Barista'],
      ['READY', 'COMPLETED', 'Cara Cashier'],
    ]);

    // TC-ORD-08
    await owner.post(`/orders/${id}/cancel`, {}).expect(400);
    const completed = await owner
      .post(`/orders/${id}/cancel`, { reason: 'Changed mind' })
      .expect(409);
    expect(completed.body.message).toMatch(/Refund it instead/);
  });

  it('TC-INV-06 cancelling a paid order cancels its invoice (number kept) and refunds', async () => {
    const order = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.croissant!, 2)],
        payments: [cash(21000)],
      })
      .expect(201);
    const number = order.body.invoice.number as string;
    await cashier.post(`/orders/${order.body.id}/cancel`, { reason: 'Customer left' }).expect(403);
    const cancelled = await owner
      .post(`/orders/${order.body.id}/cancel`, { reason: 'Customer left' })
      .expect(200);
    expect(cancelled.body).toMatchObject({
      status: 'CANCELLED',
      paymentStatus: 'REFUNDED',
      cancelReason: 'Customer left',
      invoice: { number, status: 'CANCELLED' },
    });
    expect(cancelled.body.payments.map((p: { kind: string }) => p.kind)).toEqual([
      'PAYMENT',
      'REFUND',
    ]);

    const next = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] })
      .expect(201);
    expect(Number(next.body.invoice.number.slice(-6))).toBe(Number(number.slice(-6)) + 1);
  });

  it('TC-INV-07 partial refund → credit note; TC-PAY-12 never more than was paid', async () => {
    const order = await cashier
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.croissant!, 2)],
        payments: [cash(21000)],
      })
      .expect(201);
    const id = order.body.id;
    await owner.post(`/orders/${id}/refund`, { amountPaise: 10500, reason: 'Cold' }).expect(409);
    await complete(id);

    const partial = await owner
      .post(`/orders/${id}/refund`, { amountPaise: 10500, reason: 'One was cold' })
      .expect(200);
    expect(partial.body).toMatchObject({
      status: 'COMPLETED',
      paymentStatus: 'PARTIALLY_REFUNDED',
      refundedPaise: 10500,
    });
    const invoice = await owner.get(`/orders/${id}/invoice`).expect(200);
    expect(invoice.body.creditNotes[0]).toMatchObject({
      number: `MG1/${FY}/C00001`,
      taxablePaise: 10000,
      cgstPaise: 250,
      sgstPaise: 250,
      totalPaise: 10500,
    });

    await owner
      .post(`/orders/${id}/refund`, { amountPaise: 20000, reason: 'Too much' })
      .expect(400);
    const rest = await owner.post(`/orders/${id}/refund`, { reason: 'Both cold' }).expect(200);
    expect(rest.body).toMatchObject({
      status: 'REFUNDED',
      paymentStatus: 'REFUNDED',
      refundedPaise: 21000,
    });
    await owner.post(`/orders/${id}/refund`, { reason: 'Again' }).expect(409);
  });

  it('TC-INV-08 an issued invoice can’t be changed: API 409, database trigger', async () => {
    const order = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] })
      .expect(201);
    const invoiceId = order.body.invoice.id;
    await owner.patch(`/invoices/${invoiceId}`, { totalPaise: 1 }).expect(409);

    const client = await appPool.connect();
    const asApp = async (sql: string) => {
      await client.query('BEGIN');
      try {
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [cafe.tenantId]);
        await client.query(sql, [invoiceId]);
      } finally {
        await client.query('ROLLBACK');
      }
    };
    try {
      await expect(asApp('UPDATE invoices SET total_paise = 1 WHERE id = $1')).rejects.toThrow(
        /cannot be changed/,
      );
      await expect(
        asApp('UPDATE invoice_lines SET total_paise = 1 WHERE invoice_id = $1'),
      ).rejects.toThrow(/cannot be changed/);
      await expect(asApp('DELETE FROM invoices WHERE id = $1')).rejects.toThrow(
        /permission denied|cannot be deleted/,
      );
    } finally {
      client.release();
    }
  });

  it('TC-INV-09 B2B bill keeps the buyer’s GSTIN; an invalid GSTIN is refused', async () => {
    const body = { type: 'TAKEAWAY', lines: [line(item.croissant!)], payments: [cash(10500)] };
    await cashier
      .post('/orders', {
        ...body,
        buyer: { name: 'Acme Foods Pvt Ltd', gstin: GSTIN.slice(0, 14) + 'X' },
      })
      .expect(400);
    const res = await cashier
      .post('/orders', { ...body, buyer: { name: 'Acme Foods Pvt Ltd', gstin: GSTIN } })
      .expect(201);
    const invoice = await cashier.get(`/invoices/${res.body.invoice.id}`).expect(200);
    expect(invoice.body.buyer).toEqual({ name: 'Acme Foods Pvt Ltd', gstin: GSTIN });
  });

  it('TC-INV-10 a reprint keeps the number and counts the copy', async () => {
    const order = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] })
      .expect(201);
    const first = await cashier.post(`/invoices/${order.body.invoice.id}/print`).expect(200);
    const second = await cashier.post(`/invoices/${order.body.invoice.id}/print`).expect(200);
    expect([first.body.printCount, second.body.printCount]).toEqual([1, 2]);
    expect(second.body.number).toBe(order.body.invoice.number);
  });

  it('TC-INV-02 50 orders paid at once get consecutive numbers, no gaps or duplicates', async () => {
    const before = await lastNumber();
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        cashier.post('/orders', {
          type: 'TAKEAWAY',
          lines: [line(item.water!)],
          payments: [cash(5000)],
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(50).fill(201));
    const sequences = results
      .map((r) => Number(r.body.invoice.number.slice(-6)))
      .sort((a, b) => a - b);
    expect(sequences).toEqual(Array.from({ length: 50 }, (_, i) => before + i + 1));
    const numbers = results.map((r) => r.body.number as number);
    expect(new Set(numbers).size).toBe(50);
  });

  it('TC-INV-03 a rolled-back invoice gives its number back', async () => {
    const before = await lastNumber();
    const prisma = app.get(PrismaService);
    const invoices = app.get(InvoicesService);
    await expect(
      runAsTenant(cafe.tenantId, () =>
        prisma.transaction(async (tx) => {
          await invoices.nextSequence(tx, cafe.outletId, 'INVOICE', FY);
          throw new Error('printer exploded');
        }),
      ),
    ).rejects.toThrow('printer exploded');
    expect(await lastNumber()).toBe(before);
    const next = await cashier
      .post('/orders', { type: 'TAKEAWAY', lines: [line(item.water!)], payments: [cash(5000)] })
      .expect(201);
    expect(Number(next.body.invoice.number.slice(-6))).toBe(before + 1);
  });

  it('TC-INV-04 the series follows the Indian financial year in IST', async () => {
    const prisma = app.get(PrismaService);
    const invoices = app.get(InvoicesService);
    const numbers: string[] = [];
    for (const at of ['2027-03-31T18:29:00Z', '2027-03-31T18:31:00Z']) {
      const order = await cashier
        .post('/orders', { type: 'DINE_IN', lines: [line(item.water!)] })
        .expect(201);
      const issued = await runAsTenant(cafe.tenantId, async () => {
        const row = await prisma.db.order.findFirstOrThrow({
          where: { id: order.body.id },
          include: { items: { include: { modifiers: true } } },
        });
        return prisma.transaction((tx) => invoices.issue(tx, row, { at: new Date(at) }));
      });
      numbers.push(issued.number);
    }
    expect(numbers[0]).toMatch(/^MG1\/26-27\/\d{6}$/);
    expect(numbers[1]).toBe('MG1/27-28/000001');
  });

  it('TC-INV-05 a prefix that makes numbers longer than 16 characters is refused', async () => {
    const res = await owner
      .patch(`/outlets/${cafe.outletId}`, { invoicePrefix: 'ABCD' })
      .expect(400);
    expect(JSON.stringify(res.body)).toMatch(/16|characters/);
  });

  it('TC-SHIFT-02 / TC-SHIFT-04 expected vs counted cash, totals per method', async () => {
    const cookie = await registerDevice(app, 'alpha', ownerToken, cafe.outletId, 'Register 2');
    const register = as(app, 'alpha', await pinSession(app, 'alpha', cookie, cashierId, '1111'));
    const shift = await register.post('/pos/shift/open', { openingCashPaise: 100000 }).expect(201);
    expect(shift.body.deviceName).toBe('Register 2');

    await register
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.water!, 49)],
        payments: [cash(245000, 250000)],
      })
      .expect(201);
    await register
      .post('/orders', {
        type: 'TAKEAWAY',
        lines: [line(item.croissant!)],
        payments: [{ method: 'UPI', amountPaise: 10500 }],
      })
      .expect(201);
    // Cash in/out is a manager's job; the manager signs in on the same register
    await register
      .post('/pos/shift/cash', { type: 'IN', amountPaise: 20000, reason: 'Float' })
      .expect(403);
    const manager = as(app, 'alpha', await pinSession(app, 'alpha', cookie, managerId, '2222'));
    await manager
      .post('/pos/shift/cash', { type: 'IN', amountPaise: 20000, reason: '' })
      .expect(400);
    await manager
      .post('/pos/shift/cash', { type: 'IN', amountPaise: 20000, reason: 'Change float' })
      .expect(201);
    await manager
      .post('/pos/shift/cash', { type: 'OUT', amountPaise: 30000, reason: 'Milk run' })
      .expect(201);

    const closed = await register
      .post('/pos/shift/close', { countedCashPaise: 330000 })
      .expect(200);
    expect(closed.body.cash).toMatchObject({
      openingPaise: 100000,
      salesPaise: 245000,
      inPaise: 20000,
      outPaise: 30000,
      expectedPaise: 335000,
      countedPaise: 330000,
      differencePaise: -5000,
    });
    const { rows } = await ownerPool.query<{ method: string; total: number }>(
      `SELECT method, sum(amount_paise)::int AS total FROM payments WHERE shift_id = $1 GROUP BY method`,
      [shift.body.id],
    );
    for (const row of rows) {
      expect(
        closed.body.byMethod.find((m: { method: string }) => m.method === row.method).paymentsPaise,
      ).toBe(row.total);
    }
    expect(closed.body.orderCount).toBe(2);
    await register.post('/pos/shift/close', { countedCashPaise: 0 }).expect(409);
    const report = await owner.get(`/pos/shifts/${shift.body.id}/report`).expect(200);
    expect(report.body.cash.differencePaise).toBe(-5000);
  });

  it('TC-OFF-04 offline bills keep their register number, sync once, never collide', async () => {
    const config = await cashier.get('/pos/config').expect(200);
    expect(config.body).toMatchObject({
      device: { name: 'Register 1', code: 'T1' },
      offlineSeries: { series: 'MG1T1', financialYear: FY_COMPACT, lastNumber: 0 },
      discountLimitBp: 1000,
      shift: { id: shiftId },
    });
    expect(config.body.approvers.map((a: { name: string }) => a.name)).toContain('Manny Manager');
    expect(config.body.itemTax[item.water!]).toEqual({ rateBp: 0, sacHsnCode: '996331' });

    const number = (n: number) => formatOfflineInvoiceNumber('MG1', 'T1', FY_COMPACT, n);
    const offline = (n: number, extra: Record<string, unknown> = {}) => ({
      type: 'TAKEAWAY',
      lines: [line(item.croissant!, 2)],
      payments: [cash(21000)],
      offline: {
        id: randomUUID(),
        invoiceNumber: number(n),
        createdAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
        shiftId,
        lines: [{ unitPricePaise: 10000, taxRateBp: 500 }],
        totalPaise: 21000,
        ...extra,
      },
    });

    const body = offline(1);
    const first = await cashier.post('/orders', body).expect(201);
    expect(first.body).toMatchObject({
      offline: true,
      syncConflict: null,
      invoice: { number: number(1) },
    });
    const replay = await cashier.post('/orders', body).expect(201);
    expect(replay.body.id).toBe(first.body.id);

    const clash = await cashier.post('/orders', offline(1)).expect(201);
    expect(clash.body.syncConflict).toMatch(/already used/);
    expect(clash.body.invoice.number).toMatch(new RegExp(`^MG1/${FY}/`));

    const oldPrice = await cashier
      .post('/orders', {
        ...offline(2, { lines: [{ unitPricePaise: 9000, taxRateBp: 500 }], totalPaise: 18900 }),
        payments: [cash(18900)],
      })
      .expect(201);
    expect(oldPrice.body.syncConflict).toMatch(/billed at/);
    expect(oldPrice.body.totals.totalPaise).toBe(18900);

    await cashier
      .post('/orders', { ...offline(3), payments: [{ method: 'CARD', amountPaise: 21000 }] })
      .expect(400);
    expect((await cashier.get('/pos/config').expect(200)).body.offlineSeries.lastNumber).toBe(2);

    const conflicts = await cashier.get('/orders?scope=all&conflicts=true').expect(200);
    expect(conflicts.body).toHaveLength(2);
  });

  it('TC-ORD-09 "today" uses IST day boundaries', async () => {
    const { start } = istDayBounds(new Date());
    const justAfterMidnight = new Date(
      Math.min(start.getTime() + 30 * 60 * 1000, Date.now() - 60 * 1000),
    );
    const lateYesterday = new Date(start.getTime() - 10 * 60 * 1000);
    const made: string[] = [];
    for (const [n, at] of [
      [3, lateYesterday],
      [4, justAfterMidnight],
    ] as const) {
      const res = await cashier
        .post('/orders', {
          type: 'TAKEAWAY',
          lines: [line(item.water!)],
          payments: [cash(5000)],
          offline: {
            id: randomUUID(),
            invoiceNumber: formatOfflineInvoiceNumber(
              'MG1',
              'T1',
              financialYearLabel(at, 'compact'),
              n,
            ),
            createdAt: at.toISOString(),
            shiftId,
            lines: [{ unitPricePaise: 5000, taxRateBp: 0 }],
            totalPaise: 5000,
          },
        })
        .expect(201);
      made.push(res.body.id);
    }
    const today = await cashier.get('/orders?scope=today&limit=200').expect(200);
    const ids = today.body.map((o: { id: string }) => o.id);
    expect(ids).toContain(made[1]);
    expect(ids).not.toContain(made[0]);
  });

  it('TC-GST-08 a composition outlet issues a Bill of Supply without tax', async () => {
    const kiosk = await addOutlet(cafe, 'Kiosk', 'KS1');
    await ownerPool.query(
      `UPDATE outlets SET gst_registration_type = 'COMPOSITION' WHERE id = $1`,
      [kiosk],
    );
    const res = await as(app, 'alpha', ownerToken, kiosk)
      .post('/orders', { type: 'DINE_IN', lines: [line(item.croissant!, 2)] })
      .expect(201);
    expect(res.body).toMatchObject({
      docType: 'BILL_OF_SUPPLY',
      totals: { cgstPaise: 0, sgstPaise: 0, totalPaise: 20000 },
    });
  });

  async function lastNumber(): Promise<number> {
    const { rows } = await ownerPool.query<{ last_number: number }>(
      `SELECT last_number FROM invoice_series WHERE outlet_id = $1 AND kind = 'INVOICE' AND financial_year = $2`,
      [cafe.outletId, FY],
    );
    return rows[0]?.last_number ?? 0;
  }
});
