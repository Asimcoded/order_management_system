import type { NestExpressApplication } from '@nestjs/platform-express';
import type {
  MenuItemDto,
  PublicMenuDto,
  PurchaseOrderDto,
  StockLevelDto,
  StockMovementDto,
  StockReportDto,
  StockTransferDto,
} from '@brewops/shared';
import { StockService } from '../src/modules/inventory/stock.service';
import { MailService, type MailMessage } from '../src/modules/mail/mail.service';
import { EventsService } from '../src/modules/realtime/events.service';
import { createTestApp } from './utils/app';
import { appPool, closePools, ownerPool } from './utils/db';
import { addOutlet, addStaff, as, bootstrap, createCafe, login, type Cafe } from './utils/fixtures';

type Api = ReturnType<typeof as>;

describe('Inventory and live stock (TASKS P6)', () => {
  let app: NestExpressApplication;
  let cafe: Cafe;
  let owner: Api;
  let second: Api;
  let secondId: string;
  let cashier: Api;
  let events: jest.SpyInstance;
  let mail: jest.SpyInstance;
  const ing: Record<string, string> = {};
  const item: Record<string, string> = {};

  const latte = (extra: object = {}) => ({
    menuItemId: item.latte,
    variantId: item.M,
    quantity: 1,
    ...extra,
  });
  const order = (lines: object[], api = owner) => api.post('/orders', { type: 'DINE_IN', lines });
  const levels = async (api = owner) => {
    const res = await api.get('/stock/levels').expect(200);
    return new Map((res.body as StockLevelDto[]).map((l) => [l.name, l]));
  };
  const qty = async (name: string, api = owner) => (await levels(api)).get(name)!.quantity;
  const count = (amounts: Record<string, number>, api = owner) =>
    api
      .post('/stock/counts', {
        lines: Object.entries(amounts).map(([name, quantity]) => ({
          ingredientId: ing[name],
          quantity,
          unit: name === 'cup' ? 'PCS' : name === 'coffee' ? 'G' : 'ML',
        })),
      })
      .expect(201);
  const full = () => count({ coffee: 5000, milk: 20000, oat: 5000, cup: 500 });
  const menuItem = async (channel = 'POS', api = owner) => {
    const res = await api.get(`/menu/preview?channel=${channel}`).expect(200);
    return (res.body as PublicMenuDto).categories
      .flatMap((c) => c.items)
      .find((i) => i.id === item.latte)!;
  };
  const published = (event: string) =>
    events.mock.calls.filter((c) => c[1] === event).map((c) => c[2] as Record<string, never>);
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(check()).toBe(true);
  };
  const lowMails = () =>
    mail.mock.calls.map((c) => c[0] as MailMessage).filter((m) => m.subject.startsWith('Low'));

  beforeAll(async () => {
    app = await createTestApp();
    await bootstrap(app);
    events = jest.spyOn(app.get(EventsService), 'publish');
    mail = jest.spyOn(app.get(MailService), 'send').mockResolvedValue();
    cafe = await createCafe(app, 'alpha');
    secondId = await addOutlet(cafe, 'Second', 'SC1');
    const { token } = await login(app, 'alpha', cafe.ownerEmail);
    owner = as(app, 'alpha', token, cafe.outletId);
    second = as(app, 'alpha', token, secondId);
    await addStaff(cafe, {
      name: 'Cashier',
      email: 'cashier@alpha.test',
      roles: [{ roleId: cafe.roles.cashier! }],
    });
    cashier = as(
      app,
      'alpha',
      (await login(app, 'alpha', 'cashier@alpha.test')).token,
      cafe.outletId,
    );

    const taxes = await owner.get('/menu/tax-classes').expect(200);
    const category = await owner.post('/menu/categories', { name: 'Coffee' }).expect(201);
    const milk = await owner
      .post('/menu/modifier-groups', {
        name: 'Milk',
        minSelect: 0,
        maxSelect: 1,
        modifiers: [{ name: 'Oat milk', pricePaise: 3000 }],
      })
      .expect(201);
    item.oat = milk.body.modifiers[0].id;
    const created = await owner
      .post('/menu/items', {
        categoryId: category.body.id,
        name: 'Latte',
        pricePaise: 16000,
        taxClassId: taxes.body[0].id,
        variants: [
          { name: 'M', priceDeltaPaise: 0 },
          { name: 'L', priceDeltaPaise: 2000 },
        ],
        modifierGroupIds: [milk.body.id],
      })
      .expect(201);
    item.latte = created.body.id;
    [item.M, item.L] = created.body.variants.map((v: { id: string }) => v.id);

    for (const [key, name, unit, reorderLevel] of [
      ['coffee', 'Coffee beans', 'G', 0],
      ['milk', 'Milk', 'ML', 1000],
      ['oat', 'Oat drink', 'ML', 0],
      ['cup', 'Cup', 'PCS', 0],
    ] as const) {
      const res = await owner.post('/inventory/ingredients', { name, unit, reorderLevel });
      expect(res.status).toBe(201);
      ing[key] = res.body.id;
    }
    // Entered in litres, kept in ml (TC-STK-01)
    await owner
      .put(`/inventory/recipes/items/${item.latte}`, {
        lines: [
          { ingredientId: ing.coffee, quantity: 18, unit: 'G' },
          { ingredientId: ing.milk, quantity: 0.2, unit: 'L' },
          { ingredientId: ing.cup, quantity: 1, unit: 'PCS' },
        ],
        variants: [
          { variantId: item.L, lines: [{ ingredientId: ing.milk, quantity: 300, unit: 'ML' }] },
        ],
      })
      .expect(200);
    await owner
      .put(`/inventory/recipes/modifiers/${item.oat}`, {
        lines: [{ ingredientId: ing.oat, unit: 'ML', replacesIngredientId: ing.milk }],
      })
      .expect(200);
  });

  afterAll(async () => {
    await app?.close();
    await closePools();
  });

  it('doesn’t hold anything back until stock was recorded', async () => {
    expect((await menuItem()).soldOut).toBe(false);
    expect((await levels()).get('Milk')!.status).toBe('NOT_COUNTED');
    await order([latte()]).expect(201);
    expect(await qty('Milk')).toBe(-200);
    const first = await full();
    expect(await qty('Milk')).toBe(20000);
    // The first count is the opening stock, not something that was missing or extra
    expect(
      first.body.lines.every(
        (l: { expected: number; counted: number }) => l.expected === l.counted,
      ),
    ).toBe(true);
    const moves = await owner.get(`/stock/movements?ingredientId=${ing.milk}&limit=1`).expect(200);
    expect(moves.body[0]).toMatchObject({ reason: 'OPENING', change: 20200 });
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const report = await owner.get(`/stock/report?from=${today}&to=${today}`).expect(200);
    expect(report.body.differencePaise).toBe(0);
    expect(report.body.rows.find((r: { name: string }) => r.name === 'Milk')).toMatchObject({
      opening: 20200,
      used: 200,
      difference: 0,
      closing: 20000,
    });
  });

  it('takes the recipe when an order is placed, and puts it back on cancel (TC-STK-02, 03)', async () => {
    const placed = await order([latte({ quantity: 2 })]).expect(201);
    const after = await levels();
    expect([
      after.get('Coffee beans')!.quantity,
      after.get('Milk')!.quantity,
      after.get('Cup')!.quantity,
    ]).toEqual([4964, 19600, 498]);

    const moves = await owner.get(`/stock/movements?ingredientId=${ing.milk}&limit=1`).expect(200);
    expect(moves.body[0] as StockMovementDto).toMatchObject({
      change: -400,
      balanceAfter: 19600,
      reason: 'SALE',
      refType: 'order',
      refId: placed.body.id,
    });

    // The recipe changes in between: exactly what was taken comes back
    const recipe = { ingredientId: ing.milk, quantity: 200, unit: 'ML' };
    const { rows } = await ownerPool.query(
      `UPDATE recipe_lines SET quantity = 999 WHERE menu_item_id = $1 AND ingredient_id = $2 RETURNING id`,
      [item.latte, ing.milk],
    );
    await owner.post(`/orders/${placed.body.id}/cancel`, { reason: 'Mistake' }).expect(200);
    await ownerPool.query(`UPDATE recipe_lines SET quantity = $1 WHERE id = $2`, [
      recipe.quantity,
      rows[0].id,
    ]);
    const back = await levels();
    expect(back.get('Milk')!.quantity).toBe(20000);
    expect(back.get('Coffee beans')!.quantity).toBe(5000);
    expect(back.get('Milk')!.usedToday).toBe(200); // the very first order
    await owner.post(`/orders/${placed.body.id}/cancel`, { reason: 'Again' }).expect(409);
    expect(await qty('Milk')).toBe(20000);
  });

  it('uses the size’s own amount, and oat milk instead of milk (TC-STK-05)', async () => {
    await full();
    await order([latte({ variantId: item.L, modifierIds: [item.oat] })]).expect(201);
    expect(await qty('Oat drink')).toBe(4700);
    expect(await qty('Milk')).toBe(20000);
  });

  it('loses no update when 20 orders come at once (TC-STK-04)', async () => {
    await full();
    const results = await Promise.all(Array.from({ length: 20 }, () => order([latte()])));
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    expect(await qty('Milk')).toBe(20000 - 20 * 200);
    expect(await qty('Coffee beans')).toBe(5000 - 20 * 18);
  });

  it('alerts once when an ingredient runs low, and again after restocking (TC-STK-06)', async () => {
    await count({ milk: 1300 });
    events.mockClear();
    mail.mockClear();
    await order([latte()]).expect(201); // 1100
    expect(published('stock.low')).toHaveLength(0);
    await order([latte()]).expect(201); // 900: crossed
    await order([latte()]).expect(201); // 700
    expect(published('stock.low')).toEqual([
      { outletId: cafe.outletId, ingredients: [{ id: ing.milk, name: 'Milk' }] },
    ]);
    await until(() => lowMails().length > 0);
    expect(lowMails().map((m) => m.to)).toEqual([cafe.ownerEmail]); // not the cashier
    expect(lowMails()[0]!.text).toContain('Milk');
    expect((await levels()).get('Milk')!.status).toBe('LOW');

    await count({ milk: 5000 });
    await count({ milk: 1100 });
    await order([latte()]).expect(201);
    expect(published('stock.low')).toHaveLength(2);
  });

  it('sells out by itself, and comes back after restocking (TC-STK-07)', async () => {
    await full();
    await count({ milk: 500 });
    expect((await menuItem()).soldOut).toBe(false);
    events.mockClear();
    await order([latte({ variantId: item.L })]).expect(201); // 200 left: M yes, L no
    let now = await menuItem('ONLINE');
    expect(now.soldOut).toBe(false);
    expect(now.variants.map((v) => v.isAvailable)).toEqual([true, false]);
    expect((await order([latte({ variantId: item.L })]).expect(409)).body.message).toBe(
      'Latte (L) is sold out',
    );
    await order([latte()]).expect(201); // 0 left
    now = await menuItem('ONLINE');
    expect(now.soldOut).toBe(true);
    expect((await order([latte()]).expect(409)).body.message).toBe('Latte is sold out');
    expect(published('menu_item.availability_changed').at(-1)).toMatchObject({
      menuItemId: item.latte,
      isAvailable: false,
    });
    // Only this outlet
    expect((await menuItem('POS', second)).soldOut).toBe(false);

    await owner
      .post('/stock/purchases', {
        ingredientId: ing.milk,
        quantity: 2,
        unit: 'L',
        totalPaise: 12000,
      })
      .expect(204);
    expect((await menuItem()).soldOut).toBe(false);
    expect(published('menu_item.availability_changed').at(-1)).toMatchObject({ isAvailable: true });
  });

  it('lets a manager sell it anyway until it is restocked (TC-STK-08)', async () => {
    await full();
    await count({ milk: 0 });
    const toggle = (isAvailable: boolean) =>
      owner
        .post('/menu/items/availability', {
          itemIds: [item.latte],
          isAvailable,
          outletId: cafe.outletId,
        })
        .expect(200);
    const forced = (await toggle(true)).body[0] as MenuItemDto;
    // Both facts are there for the warning
    expect(forced.stockOutOutletIds).toEqual([cafe.outletId]);
    expect(forced.overrides[0]).toMatchObject({ isAvailable: true, ignoreStock: true });
    expect((await menuItem()).soldOut).toBe(false);
    await order([latte()]).expect(201);
    expect(await qty('Milk')).toBe(-200);
    expect((await menuItem()).soldOut).toBe(false);

    // Restocked: stock decides again
    await count({ milk: 5000 });
    await count({ milk: 100 });
    expect((await menuItem()).soldOut).toBe(true);
    // A person's "sold out" stays whatever the stock says
    await full();
    await toggle(false);
    await count({ milk: 9000 });
    expect((await menuItem()).soldOut).toBe(true);
    await toggle(true);
    expect((await menuItem()).soldOut).toBe(false);
  });

  it('refuses a customer’s order that is bigger than the stock; the cashier may sell it', async () => {
    await full();
    await count({ milk: 500 });
    const quote = (channel: string, quantity: number) =>
      owner.post('/menu/quote', {
        outletId: cafe.outletId,
        channel,
        lines: [latte({ quantity })],
      });
    await quote('ONLINE', 2).expect(200);
    expect((await quote('ONLINE', 3).expect(409)).body.message).toContain('enough left');
    await quote('POS', 3).expect(200);
  });

  it('receives a purchase order in parts and averages the cost (TC-STK-09)', async () => {
    const supplier = await owner
      .post('/inventory/suppliers', { name: 'Bean Bros', phone: '9822222222' })
      .expect(201);
    await owner.post('/inventory/suppliers', { name: 'bean bros' }).expect(409);
    await count({ coffee: 0 });
    await count({ coffee: 0 }, second);
    await owner
      .post('/stock/purchases', {
        ingredientId: ing.coffee,
        quantity: 5,
        unit: 'KG',
        totalPaise: 500000,
      })
      .expect(204); // 100 paise per g
    const body = {
      supplierId: supplier.body.id,
      lines: [{ ingredientId: ing.coffee, quantity: 10, unit: 'KG', pricePaise: 120000 }],
    };
    const draft = (await owner.post('/inventory/purchase-orders', body).expect(201))
      .body as PurchaseOrderDto;
    expect(draft).toMatchObject({ number: 'PO-0001', status: 'DRAFT', totalPaise: 1200000 });
    const receive = (version: number, quantity: number) =>
      owner.post(`/inventory/purchase-orders/${draft.id}/receive`, {
        version,
        reference: 'B-77',
        lines: [{ ingredientId: ing.coffee, quantity, unit: 'KG' }],
      });
    await receive(0, 5).expect(409); // not sent yet
    const sent = await owner.post(`/inventory/purchase-orders/${draft.id}/send`).expect(200);
    await owner.put(`/inventory/purchase-orders/${draft.id}`, body).expect(409);

    // A double click: once
    const twice = await Promise.all([receive(sent.body.version, 5), receive(sent.body.version, 5)]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    const partly = (await owner.get(`/inventory/purchase-orders/${draft.id}`).expect(200))
      .body as PurchaseOrderDto;
    expect(partly).toMatchObject({ status: 'PARTIALLY_RECEIVED', lines: [{ received: 5 }] });
    expect(await qty('Coffee beans')).toBe(10000);
    const list = await owner.get('/inventory/ingredients').expect(200);
    expect(list.body.find((i: { id: string }) => i.id === ing.coffee).costPaise).toBe(110);

    await receive(partly.version, 6).expect(400);
    const done = await receive(partly.version, 5).expect(200);
    expect(done.body.status).toBe('RECEIVED');
    await owner.post(`/inventory/purchase-orders/${draft.id}/cancel`).expect(409);
  });

  it('turns a count into an adjustment, audited and in the report (TC-STK-10)', async () => {
    await count({ milk: 1000 });
    const lines = [{ ingredientId: ing.milk, quantity: 900, unit: 'ML' }];
    await cashier.post('/stock/counts', { lines }).expect(403);
    await cashier.get('/stock/levels').expect(403);
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const report = async () =>
      (
        (await owner.get(`/stock/report?from=${today}&to=${today}`).expect(200))
          .body as StockReportDto
      ).rows.find((r) => r.name === 'Milk')!;
    const before = await report();
    const counted = await owner.post('/stock/counts', { lines, notes: 'Evening' }).expect(201);
    expect(counted.body.lines[0]).toMatchObject({ expected: 1000, counted: 900 });
    await owner
      .post('/stock/wastage', {
        ingredientId: ing.milk,
        quantity: 0.05,
        unit: 'L',
        reason: 'Spilled',
      })
      .expect(204);
    const after = await report();
    expect(after.difference - before.difference).toBeCloseTo(-100);
    expect(after.wasted - before.wasted).toBeCloseTo(50);
    expect(after.closing).toBe(850);
    expect(await qty('Milk')).toBe(850);
    const audit = await owner.get('/audit?action=stock.count&limit=1').expect(200);
    expect(audit.body.items[0].after.changes).toEqual([{ name: 'Milk', change: -100 }]);
  });

  it('moves stock between outlets, in transit in between (TC-STK-11)', async () => {
    await count({ coffee: 5000 });
    await count({ coffee: 100 }, second);
    const lines = [{ ingredientId: ing.coffee, quantity: 2, unit: 'KG' }];
    const sent = (await owner.post('/stock/transfers', { toOutletId: secondId, lines }).expect(201))
      .body as StockTransferDto;
    expect(sent.status).toBe('IN_TRANSIT');
    expect([await qty('Coffee beans'), await qty('Coffee beans', second)]).toEqual([3000, 100]);
    await owner.post(`/stock/transfers/${sent.id}/receive`, {}).expect(409);
    await second
      .post(`/stock/transfers/${sent.id}/receive`, {
        lines: [{ ingredientId: ing.coffee, quantity: 1.9, unit: 'KG' }],
      })
      .expect(200);
    await second.post(`/stock/transfers/${sent.id}/receive`, {}).expect(409);
    expect([await qty('Coffee beans'), await qty('Coffee beans', second)]).toEqual([3000, 2000]);

    const other = await owner.post('/stock/transfers', { toOutletId: secondId, lines }).expect(201);
    await owner.post(`/stock/transfers/${other.body.id}/cancel`).expect(200);
    expect(await qty('Coffee beans')).toBe(3000);
    await owner
      .post('/stock/transfers', {
        toOutletId: secondId,
        lines: [{ ingredientId: ing.coffee, quantity: 9, unit: 'KG' }],
      })
      .expect(409);
  });

  it('finds and corrects a level that differs from the ledger (TC-STK-12)', async () => {
    await count({ milk: 4000 });
    const service = app.get(StockService);
    expect(await service.verifyLedger()).toBe(0);
    await ownerPool.query(
      `UPDATE stock_levels SET quantity = 1 WHERE ingredient_id = $1 AND outlet_id = $2`,
      [ing.milk, cafe.outletId],
    );
    mail.mockClear();
    expect(await service.verifyLedger()).toBe(1);
    expect(await qty('Milk')).toBe(4000);
    expect(mail.mock.calls[0]![0]).toMatchObject({
      to: cafe.ownerEmail,
      subject: 'Stock of Milk was corrected',
    });
    expect(await service.verifyLedger()).toBe(0);
  });

  it('keeps the ledger append-only for the app', async () => {
    const client = await appPool.connect();
    try {
      await expect(client.query(`UPDATE stock_movements SET change = 1`)).rejects.toThrow(/denied/);
      await expect(client.query(`DELETE FROM stock_movements`)).rejects.toThrow(/denied/);
    } finally {
      client.release();
    }
  });

  it('protects ingredients in use, and refuses mixed units', async () => {
    const refused = await owner.delete(`/inventory/ingredients/${ing.milk}`).expect(409);
    expect(refused.body.message).toContain('Latte');
    await owner
      .post('/stock/wastage', {
        ingredientId: ing.milk,
        quantity: 1,
        unit: 'KG',
        reason: 'Spilled',
      })
      .expect(400);
    await owner.post('/inventory/ingredients', { name: 'milk', unit: 'ML' }).expect(409);
  });

  it('is off for a café whose plan has no inventory, and never shows another café’s', async () => {
    const beta = await createCafe(app, 'beta', 'starter');
    const token = (await login(app, 'beta', beta.ownerEmail)).token;
    await as(app, 'beta', token, beta.outletId).get('/inventory/ingredients').expect(403);
    const gamma = await createCafe(app, 'gamma');
    const other = as(
      app,
      'gamma',
      (await login(app, 'gamma', gamma.ownerEmail)).token,
      gamma.outletId,
    );
    expect((await other.get('/stock/levels').expect(200)).body).toEqual([]);
    await other.patch(`/inventory/ingredients/${ing.milk}`, { name: 'Mine' }).expect(404);
    await other
      .post('/stock/purchases', { ingredientId: ing.milk, quantity: 1, unit: 'L', totalPaise: 1 })
      .expect(400);
  });
});
