import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  defaultSiteContent,
  siteImageKeys,
  type PublicSiteDto,
  type SiteContent,
  type SiteEditorDto,
  type SiteImage,
} from '@brewops/shared';
import request from 'supertest';
import sharp from 'sharp';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import { addStaff, as, bootstrap, createCafe, host, login, type Cafe } from './utils/fixtures';

type Api = ReturnType<typeof as>;

describe('Café website (TASKS P7)', () => {
  let app: NestExpressApplication;
  let alpha: Cafe;
  let beta: Cafe;
  let owner: Api;
  let other: Api;
  let cashier: Api;

  const get = (cafe: string, path: string) =>
    request(app.getHttpServer()).get(`/api/v1${path}`).set('Host', host(cafe));
  const site = async (cafe = 'alpha') =>
    (await get(cafe, '/public/site').expect(200)).body as PublicSiteDto;
  const editor = async (api = owner) => (await api.get('/site').expect(200)).body as SiteEditorDto;
  const save = async (change: Partial<SiteContent>, api = owner) => {
    const { version, content } = await editor(api);
    return api.put('/site', { version, content: { ...content, ...change } });
  };
  async function upload(body: Buffer, api = owner, contentType = 'image/jpeg') {
    const { body: ticket } = await api
      .post('/site/image-upload', { contentType, size: body.length })
      .expect(200);
    const put = await fetch(ticket.uploadUrl, { method: 'PUT', headers: ticket.headers, body });
    expect(put.status).toBe(200);
    return ticket.key as string;
  }
  const photo = (width = 2400, height = 1200) =>
    sharp({ create: { width, height, channels: 3, background: '#7a4a2a' } })
      .jpeg()
      .toBuffer();
  const addPhoto = async (api = owner) =>
    (await api.post('/site/images', { uploadKey: await upload(await photo(), api) }).expect(201))
      .body as SiteImage;

  beforeAll(async () => {
    app = await createTestApp();
    await bootstrap(app);
    alpha = await createCafe(app, 'alpha');
    beta = await createCafe(app, 'beta');
    owner = as(app, 'alpha', (await login(app, 'alpha', alpha.ownerEmail)).token);
    other = as(app, 'beta', (await login(app, 'beta', beta.ownerEmail)).token);
    await addStaff(alpha, {
      name: 'Cashier',
      email: 'cashier@alpha.test',
      roles: [{ roleId: alpha.roles.cashier! }],
    });
    cashier = as(app, 'alpha', (await login(app, 'alpha', 'cashier@alpha.test')).token);
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('a café that wrote nothing has a site from its outlets and menu', async () => {
    const s = await site();
    expect(s).toMatchObject({
      name: 'Café alpha',
      content: defaultSiteContent(),
      outlets: [{ city: 'Bengaluru', state: 'Karnataka', pincode: '560001', open: true }],
      featured: [],
    });
    // Nothing internal, such as the legal name or GSTIN
    expect(JSON.stringify(s)).not.toContain('Test Cafe LLP');
  });

  it('shows what was saved, to this café’s visitors only (TC-WEB-02)', async () => {
    const content = { hero: { title: 'Good mornings', subtitle: '', image: null } };
    expect((await save(content)).status).toBe(200);
    expect((await site()).content.hero.title).toBe('Good mornings');
    expect((await site('beta')).content.hero.title).toBe('');
    expect((await editor(other)).version).toBe(0);
  });

  it('two editors can’t overwrite each other', async () => {
    const { version, content } = await editor();
    await owner.put('/site', { version, content }).expect(200);
    await owner.put('/site', { version, content }).expect(409);
    // The first save of a café, twice at the same moment
    const first = await editor(other);
    const both = await Promise.all([0, 1].map(() => other.put('/site', first)));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('only people who may change settings can edit it', async () => {
    const { version, content } = await editor();
    await cashier.put('/site', { version, content }).expect(403);
    await cashier.post('/site/image-upload', { contentType: 'image/png', size: 10 }).expect(403);
    await get('alpha', '/site').expect(401);
  });

  it('refuses unsafe links', async () => {
    const { social } = defaultSiteContent();
    const res = await save({ social: { ...social, instagram: 'javascript:alert(1)' } });
    expect(res.status).toBe(400);
  });

  it('makes web sizes of a picture and serves them', async () => {
    const image = await addPhoto();
    expect(image).toMatchObject({ width: 1920, height: 960 });
    for (const [file, type, width, height] of [
      ['-480.webp', 'image/webp', 480, 240],
      ['-1920.webp', 'image/webp', 1920, 960],
      ['-og.jpg', 'image/jpeg', 1200, 630],
    ] as const) {
      const res = await get('alpha', `/media/${image.key}${file}`).responseType('blob').expect(200);
      expect(res.headers['content-type']).toBe(type);
      expect(await sharp(res.body as Buffer).metadata()).toMatchObject({ width, height });
    }
  });

  it('refuses files that aren’t pictures, and another café’s pictures and uploads', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    await owner.post('/site/images', { uploadKey: await upload(svg) }).expect(400);
    const key = await upload(await photo(50, 50));
    await other.post('/site/images', { uploadKey: key }).expect(400);
    expect((await save({ logo: await addPhoto(other) })).status).toBe(400);
  });

  it('removes the files of a picture that is no longer used', async () => {
    const [one, two] = [await addPhoto(), await addPhoto()];
    expect((await save({ gallery: [one, two] })).status).toBe(200);
    expect((await save({ gallery: [two] })).status).toBe(200);
    expect(siteImageKeys((await site()).content)).toEqual([two.key]);
    await get('alpha', `/media/${one.key}-480.webp`).expect(404);
    await get('alpha', `/media/${two.key}-480.webp`).expect(200);
  });

  it('keeps the changes in the audit log', async () => {
    const { rows } = await ownerPool.query(
      `SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'site.update'`,
      [alpha.tenantId],
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
