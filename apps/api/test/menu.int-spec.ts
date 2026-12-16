import type { NestExpressApplication } from '@nestjs/platform-express';
import type { PricedLineDto, PublicMenuDto } from '@brewops/shared';
import Redis from 'ioredis';
import sharp from 'sharp';
import { runAsTenant } from '../src/common/context/request-context';
import { MenuPricingService } from '../src/modules/menu/menu-pricing.service';
import { roomChannel, rooms } from '../src/modules/realtime/events.service';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import {
  addOutlet,
  addStaff,
  as,
  bootstrap,
  createCafe,
  host,
  login,
  type Cafe,
} from './utils/fixtures';
import request from 'supertest';

/** 11:01 IST on a Wednesday = 05:31 UTC */
const AT_1101_IST = new Date('2026-12-16T05:31:00Z');
const AT_0930_IST = new Date('2026-12-16T04:00:00Z');

describe('Menu (TASKS P2-01…P2-05)', () => {
  let app: NestExpressApplication;
  let cafe: Cafe;
  let owner: ReturnType<typeof as>;
  let menu: {
    taxClassId: string;
    coffeeId: string;
    milkId: string;
    oatId: string;
    regularMilkId: string;
    tempId: string;
    hotId: string;
    icedId: string;
    latteId: string;
    smallId: string;
    mediumId: string;
    americanoId: string;
  };

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
    owner = as(app, 'alpha', (await login(app, 'alpha', cafe.ownerEmail)).token);
    menu = await seedMenu();
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  async function seedMenu() {
    const taxes = await owner.get('/menu/tax-classes').expect(200);
    const taxClassId = taxes.body.find((t: { isDefault: boolean }) => t.isDefault).id as string;
    const coffee = await owner.post('/menu/categories', { name: 'Coffee' }).expect(201);
    const milk = await owner
      .post('/menu/modifier-groups', {
        name: 'Milk',
        minSelect: 0,
        maxSelect: 1,
        modifiers: [
          { name: 'Regular', pricePaise: 0 },
          { name: 'Oat milk', pricePaise: 3000 },
        ],
      })
      .expect(201);
    const temp = await owner
      .post('/menu/modifier-groups', {
        name: 'Temperature',
        minSelect: 1,
        maxSelect: 1,
        modifiers: [{ name: 'Hot' }, { name: 'Iced' }],
      })
      .expect(201);
    const latte = await owner
      .post('/menu/items', {
        categoryId: coffee.body.id,
        name: 'Latte',
        pricePaise: 15000,
        costPaise: 4200,
        taxClassId,
        variants: [
          { name: 'Small', priceDeltaPaise: 0 },
          { name: 'Medium', priceDeltaPaise: 3000 },
        ],
        modifierGroupIds: [milk.body.id],
      })
      .expect(201);
    const americano = await owner
      .post('/menu/items', {
        categoryId: coffee.body.id,
        name: 'Americano',
        pricePaise: 12000,
        taxClassId,
        modifierGroupIds: [temp.body.id],
      })
      .expect(201);
    const option = (group: { body: { modifiers: { id: string; name: string }[] } }, name: string) =>
      group.body.modifiers.find((m) => m.name === name)!.id;
    return {
      taxClassId,
      coffeeId: coffee.body.id as string,
      milkId: milk.body.id as string,
      oatId: option(milk, 'Oat milk'),
      regularMilkId: option(milk, 'Regular'),
      tempId: temp.body.id as string,
      hotId: option(temp, 'Hot'),
      icedId: option(temp, 'Iced'),
      latteId: latte.body.id as string,
      smallId: latte.body.variants[0].id as string,
      mediumId: latte.body.variants[1].id as string,
      americanoId: americano.body.id as string,
    };
  }

  const publicMenu = (channel = 'ONLINE') =>
    request(app.getHttpServer())
      .get(`/api/v1/public/outlets/main/menu?channel=${channel}`)
      .set('Host', host('alpha'));

  const findItem = (body: PublicMenuDto, name: string) =>
    body.categories.flatMap((c) => c.items).find((i) => i.name === name);

  it('TC-MENU-01 category, item with sizes and a "Milk" add-on group come back in order', async () => {
    const tea = await owner.post('/menu/categories', { name: 'Tea' }).expect(201);
    let categories = await owner.get('/menu/categories').expect(200);
    expect(categories.body.map((c: { name: string }) => c.name)).toEqual(['Coffee', 'Tea']);

    await owner.put('/menu/categories/order', { ids: [tea.body.id, menu.coffeeId] }).expect(200);
    categories = await owner.get('/menu/categories').expect(200);
    expect(categories.body.map((c: { name: string }) => c.name)).toEqual(['Tea', 'Coffee']);

    const items = await owner.get(`/menu/items?categoryId=${menu.coffeeId}`).expect(200);
    expect(items.body.map((i: { name: string }) => i.name)).toEqual(['Latte', 'Americano']);
    const latte = items.body[0];
    expect(latte.variants.map((v: { name: string }) => v.name)).toEqual(['Small', 'Medium']);
    expect(latte.modifierGroupIds).toEqual([menu.milkId]);

    await owner
      .put(`/menu/categories/${menu.coffeeId}/items/order`, {
        ids: [menu.americanoId, menu.latteId],
      })
      .expect(200);
    const reordered = await owner.get(`/menu/items?categoryId=${menu.coffeeId}`).expect(200);
    expect(reordered.body.map((i: { name: string }) => i.name)).toEqual(['Americano', 'Latte']);

    await owner.post('/menu/categories', { name: 'coffee' }).expect(409);
  });

  it('TC-MENU-02 too many options from a max-1 group, or a required group missing → 400', async () => {
    const quote = (line: object) => owner.post('/menu/quote', { lines: [line] });
    const tooMany = await quote({
      menuItemId: menu.latteId,
      variantId: menu.smallId,
      modifierIds: [menu.oatId, menu.regularMilkId],
    }).expect(400);
    expect(tooMany.body.message).toMatch(/at most 1 from Milk/);
    const missing = await quote({ menuItemId: menu.americanoId }).expect(400);
    expect(missing.body.message).toMatch(/at least 1 from Temperature/);
    await quote({ menuItemId: menu.latteId }).expect(400); // no size chosen
    await quote({ menuItemId: menu.americanoId, modifierIds: [menu.oatId] }).expect(400); // option from another item's group
  });

  it('TC-GST-07 data: 2 × Latte (Medium) + Oat milk is priced at ₹210 each', async () => {
    const res = await owner
      .post('/menu/quote', {
        lines: [
          {
            menuItemId: menu.latteId,
            variantId: menu.mediumId,
            modifierIds: [menu.oatId],
            quantity: 2,
          },
        ],
      })
      .expect(200);
    const [line] = res.body as PricedLineDto[];
    expect(line).toMatchObject({
      name: 'Latte (Medium)',
      unitPricePaise: 21000,
      lineTotalPaise: 42000,
      taxRateBp: 500,
      sacHsnCode: '996331',
      modifiers: [{ name: 'Oat milk', pricePaise: 3000 }],
    });
  });

  it('TC-MENU-03 deleting an item archives it: gone from the menu, kept in the database, restorable', async () => {
    await owner.delete(`/menu/items/${menu.latteId}`).expect(204);
    const live = await owner.get('/menu/items').expect(200);
    expect(live.body.map((i: { name: string }) => i.name)).toEqual(['Americano']);
    const { rows } = await ownerPool.query(`SELECT archived_at FROM menu_items WHERE id = $1`, [
      menu.latteId,
    ]);
    expect(rows[0].archived_at).not.toBeNull();
    expect(findItem((await publicMenu().expect(200)).body, 'Latte')).toBeUndefined();
    await owner
      .post('/menu/quote', { lines: [{ menuItemId: menu.latteId, variantId: menu.smallId }] })
      .expect(409);

    const archived = await owner.get('/menu/items?archived=true').expect(200);
    expect(archived.body.map((i: { name: string }) => i.name)).toEqual(['Latte']);
    await owner.post(`/menu/items/${menu.latteId}/restore`).expect(201);
    expect(findItem((await publicMenu().expect(200)).body, 'Latte')).toBeDefined();
  });

  it('a category with items can’t be archived until they are moved or archived', async () => {
    const res = await owner.delete(`/menu/categories/${menu.coffeeId}`).expect(409);
    expect(res.body.message).toMatch(/2 items/);
  });

  it('TC-MENU-05 sold out shows on the public menu at once, ordering it is refused, and an event goes out', async () => {
    expect(findItem((await publicMenu().expect(200)).body, 'Latte')!.soldOut).toBe(false); // now cached

    const subscriber = new Redis(process.env.REDIS_URL!);
    const received: unknown[] = [];
    const channel = roomChannel(rooms.outletStock(cafe.outletId));
    await subscriber.subscribe(channel);
    subscriber.on('message', (_channel, message) => received.push(JSON.parse(message)));

    try {
      await owner
        .put(`/menu/items/${menu.latteId}/availability`, { isAvailable: false })
        .expect(200);
      expect(findItem((await publicMenu().expect(200)).body, 'Latte')!.soldOut).toBe(true);
      const res = await owner
        .post('/menu/quote', { lines: [{ menuItemId: menu.latteId, variantId: menu.smallId }] })
        .expect(409);
      expect(res.body.message).toMatch(/sold out/);

      for (let i = 0; i < 50 && !received.length; i++) await new Promise((r) => setTimeout(r, 20));
      expect(received).toContainEqual(
        expect.objectContaining({
          event: 'menu_item.availability_changed',
          data: { menuItemId: menu.latteId, outletId: cafe.outletId, isAvailable: false },
        }),
      );
    } finally {
      await subscriber.quit();
    }

    await owner.put(`/menu/items/${menu.latteId}/availability`, { isAvailable: true }).expect(200);
    expect(findItem((await publicMenu().expect(200)).body, 'Latte')!.soldOut).toBe(false);
  });

  it('sold out at one outlet only; switching every outlet back clears it', async () => {
    const second = await addOutlet(cafe, 'Second', 'SC2');
    await owner
      .put(`/menu/items/${menu.latteId}/availability`, { isAvailable: false, outletId: second })
      .expect(200);
    const atSecond = await owner.get(`/menu/preview?outletId=${second}`).expect(200);
    const atMain = await owner.get(`/menu/preview?outletId=${cafe.outletId}`).expect(200);
    expect(findItem(atSecond.body, 'Latte')!.soldOut).toBe(true);
    expect(findItem(atMain.body, 'Latte')!.soldOut).toBe(false);

    await owner.put(`/menu/items/${menu.latteId}/availability`, { isAvailable: true }).expect(200);
    const after = await owner.get(`/menu/preview?outletId=${second}`).expect(200);
    expect(findItem(after.body, 'Latte')!.soldOut).toBe(false);
  });

  it('TC-MENU-06 a breakfast item (07:00–11:00 IST) can be ordered at 09:30 but not at 11:01', async () => {
    const res = await owner
      .post('/menu/items', {
        categoryId: menu.coffeeId,
        name: 'Masala omelette',
        pricePaise: 18000,
        taxClassId: menu.taxClassId,
        dietType: 'EGG',
        availableFrom: '07:00',
        availableTo: '11:00',
      })
      .expect(201);
    const pricing = app.get(MenuPricingService);
    const order = (at: Date) =>
      runAsTenant(cafe.tenantId, () =>
        pricing.price(
          {
            outletId: cafe.outletId,
            channel: 'POS',
            lines: [{ menuItemId: res.body.id, variantId: null, modifierIds: [], quantity: 1 }],
          },
          at,
        ),
      );
    await expect(order(AT_0930_IST)).resolves.toHaveLength(1);
    await expect(order(AT_1101_IST)).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(/07:00–11:00/),
    });
  });

  it('TC-MENU-07 public menu has no internal fields and shows an edit immediately', async () => {
    const before = await publicMenu().expect(200);
    const text = JSON.stringify(before.body);
    for (const internal of [
      'costPaise',
      'taxClassId',
      'channels',
      'sortOrder',
      'archivedAt',
      'tenantId',
      'overrides',
      '4200',
    ]) {
      expect(text).not.toContain(internal);
    }
    expect(findItem(before.body, 'Latte')!.pricePaise).toBe(15000);

    await owner
      .patch(`/menu/items/${menu.latteId}`, { pricePaise: 16000, description: 'Double shot' })
      .expect(200);
    const after = await publicMenu().expect(200);
    expect(findItem(after.body, 'Latte')).toMatchObject({
      pricePaise: 16000,
      description: 'Double shot',
    });
  });

  it('TC-MENU-08 an outlet’s own price (₹110) applies only there', async () => {
    const croissant = await owner
      .post('/menu/items', {
        categoryId: menu.coffeeId,
        name: 'Croissant',
        pricePaise: 10000,
        taxClassId: menu.taxClassId,
      })
      .expect(201);
    const a2 = await addOutlet(cafe, 'Second', 'SC2');
    await owner
      .put(`/menu/items/${croissant.body.id}/outlets/${a2}`, {
        pricePaise: 11000,
        isAvailable: null,
      })
      .expect(200);

    const atA2 = await owner.get(`/menu/preview?outletId=${a2}`).expect(200);
    const atA1 = await owner.get(`/menu/preview?outletId=${cafe.outletId}`).expect(200);
    expect(findItem(atA2.body, 'Croissant')!.pricePaise).toBe(11000);
    expect(findItem(atA1.body, 'Croissant')!.pricePaise).toBe(10000);
    const quote = await owner
      .post('/menu/quote', { outletId: a2, lines: [{ menuItemId: croissant.body.id }] })
      .expect(200);
    expect(quote.body[0].unitPricePaise).toBe(11000);
  });

  it('online-only and counter-only items appear only where they are sold', async () => {
    await owner.patch(`/menu/items/${menu.americanoId}`, { channels: ['POS'] }).expect(200);
    expect(findItem((await publicMenu('ONLINE').expect(200)).body, 'Americano')).toBeUndefined();
    const pos = await owner.get('/menu/preview?channel=POS').expect(200);
    expect(findItem(pos.body, 'Americano')).toBeDefined();
    await owner
      .post('/menu/quote', {
        channel: 'ONLINE',
        lines: [{ menuItemId: menu.americanoId, modifierIds: [menu.hotId] }],
      })
      .expect(409);
  });

  it('sizes can’t make an item cost less than ₹0, and removed sizes are archived', async () => {
    await owner
      .patch(`/menu/items/${menu.latteId}`, {
        variants: [{ name: 'Tiny', priceDeltaPaise: -20000 }],
      })
      .expect(400);
    const res = await owner
      .patch(`/menu/items/${menu.latteId}`, {
        variants: [{ id: menu.mediumId, name: 'Medium', priceDeltaPaise: 3000 }],
      })
      .expect(200);
    expect(res.body.variants.map((v: { name: string }) => v.name)).toEqual(['Medium']);
    await owner
      .post('/menu/quote', { lines: [{ menuItemId: menu.latteId, variantId: menu.smallId }] })
      .expect(400);
  });

  describe('permissions', () => {
    async function staffWith(name: string, permissions: string[], outletId: string | null = null) {
      const role = await owner.post('/roles', { name, permissions }).expect(201);
      const email = `${name.toLowerCase().replace(/\s/g, '')}@alpha.test`;
      await addStaff(cafe, { name, email, roles: [{ roleId: role.body.id, outletId }] });
      return as(app, 'alpha', (await login(app, 'alpha', email)).token, outletId ?? undefined);
    }

    it('editing an item without “Manage pricing” works, changing its price does not', async () => {
      const editor = await staffWith('Menu editor', ['menu.view', 'menu.update']);
      await editor.patch(`/menu/items/${menu.latteId}`, { description: 'Smooth' }).expect(200);
      const res = await editor.patch(`/menu/items/${menu.latteId}`, { pricePaise: 1 }).expect(403);
      expect(res.body.message).toMatch(/Manage pricing/);
      await editor.patch(`/menu/items/${menu.latteId}`, { pricePaise: 15000 }).expect(200); // unchanged price is fine
      await editor
        .put(`/menu/modifier-groups/${menu.milkId}`, {
          name: 'Milk',
          minSelect: 0,
          maxSelect: 1,
          modifiers: [{ id: menu.oatId, name: 'Oat milk', pricePaise: 1 }],
        })
        .expect(403);
    });

    it('a barista can mark items sold out for their outlet, but not edit them or switch off every outlet', async () => {
      const barista = await staffWith(
        'Bar',
        ['menu.view', 'menu.toggle_availability'],
        cafe.outletId,
      );
      await barista
        .put(`/menu/items/${menu.latteId}/availability`, {
          isAvailable: false,
          outletId: cafe.outletId,
        })
        .expect(200);
      await barista
        .put(`/menu/items/${menu.latteId}/availability`, { isAvailable: false })
        .expect(403);
      await barista.patch(`/menu/items/${menu.latteId}`, { name: 'Latte 2' }).expect(403);
      const second = await addOutlet(cafe, 'Second', 'SC2');
      await barista
        .put(`/menu/items/${menu.latteId}/availability`, { isAvailable: false, outletId: second })
        .expect(403);
    });

    it('another café can’t see or change these items', async () => {
      const beta = await createCafe(app, 'beta');
      const other = as(app, 'beta', (await login(app, 'beta', beta.ownerEmail)).token);
      await other.get(`/menu/items/${menu.latteId}`).expect(404);
      await other.patch(`/menu/items/${menu.latteId}`, { name: 'Hacked' }).expect(404);
      expect((await other.get('/menu/items').expect(200)).body).toEqual([]);
    });
  });

  describe('photos (TASKS P2-03)', () => {
    async function upload(contentType: string, body: Buffer, itemId = menu.latteId) {
      const ticket = await owner
        .post(`/menu/items/${itemId}/image-upload`, { contentType, size: body.length })
        .expect(201);
      const put = await fetch(ticket.body.uploadUrl, {
        method: 'PUT',
        headers: ticket.body.headers,
        body,
      });
      return {
        ticket: ticket.body as { uploadUrl: string; key: string; headers: Record<string, string> },
        status: put.status,
      };
    }

    it('TC-MENU-04 a PDF and a 6 MB picture are refused; a JPG is stored as WebP thumbnail + large', async () => {
      await owner
        .post(`/menu/items/${menu.latteId}/image-upload`, {
          contentType: 'application/pdf',
          size: 1000,
        })
        .expect(400);
      await owner
        .post(`/menu/items/${menu.latteId}/image-upload`, {
          contentType: 'image/jpeg',
          size: 6 * 1024 * 1024,
        })
        .expect(400);

      const jpg = await sharp({
        create: { width: 1600, height: 1000, channels: 3, background: '#7a4a2a' },
      })
        .jpeg()
        .toBuffer();
      const { ticket, status } = await upload('image/jpeg', jpg);
      expect(status).toBe(200);
      const item = await owner
        .put(`/menu/items/${menu.latteId}/image`, { uploadKey: ticket.key })
        .expect(200);
      expect(item.body.image.thumb).toMatch(/^\/api\/v1\/media\/menu\/.+-thumb\.webp$/);

      for (const [url, width, height] of [
        [item.body.image.thumb, 400, 400],
        [item.body.image.large, 1200, 750],
      ] as const) {
        const res = await request(app.getHttpServer())
          .get(url)
          .set('Host', host('alpha'))
          .buffer(true)
          .parse((r, cb) => {
            const chunks: Buffer[] = [];
            r.on('data', (c: Buffer) => chunks.push(c));
            r.on('end', () => cb(null, Buffer.concat(chunks)));
          });
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toBe('image/webp');
        const meta = await sharp(res.body as Buffer).metadata();
        expect([meta.format, meta.width, meta.height]).toEqual(['webp', width, height]);
      }
      expect(findItem((await publicMenu().expect(200)).body, 'Latte')!.image).toEqual(
        item.body.image,
      );
    });

    it('TC-SEC-09 an SVG with a script is refused, and an upload URL can’t be reused for another file', async () => {
      const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      );
      const { ticket } = await upload('image/png', svg);
      await owner.put(`/menu/items/${menu.latteId}/image`, { uploadKey: ticket.key }).expect(400);

      const png = await sharp({
        create: { width: 10, height: 10, channels: 3, background: '#000' },
      })
        .png()
        .toBuffer();
      const first = await upload('image/png', png);
      const otherKey = first.ticket.uploadUrl.replace(
        first.ticket.key,
        `${first.ticket.key.slice(0, -4)}beef`,
      );
      expect(
        (await fetch(otherKey, { method: 'PUT', headers: first.ticket.headers, body: png })).status,
      ).toBe(403);
      const bigger = Buffer.concat([png, Buffer.alloc(10)]);
      expect(
        (
          await fetch(first.ticket.uploadUrl, {
            method: 'PUT',
            headers: first.ticket.headers,
            body: bigger,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(first.ticket.uploadUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'image/svg+xml' },
            body: png,
          })
        ).status,
      ).toBe(403);

      // An upload is for one item, once
      await owner
        .put(`/menu/items/${menu.americanoId}/image`, { uploadKey: first.ticket.key })
        .expect(400);
      const second = await upload('image/png', png);
      await owner
        .put(`/menu/items/${menu.latteId}/image`, { uploadKey: second.ticket.key })
        .expect(200);
      await owner
        .put(`/menu/items/${menu.latteId}/image`, { uploadKey: second.ticket.key })
        .expect(400);

      // Unprocessed uploads are never served
      await request(app.getHttpServer())
        .get(`/api/v1/media/${second.ticket.key}`)
        .set('Host', host('alpha'))
        .expect(404);
    });
  });
});
