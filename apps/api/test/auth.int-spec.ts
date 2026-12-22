import type { NestExpressApplication } from '@nestjs/platform-express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { MailService } from '../src/modules/mail/mail.service';
import { createTestApp } from './utils/app';
import { closePools, ownerPool } from './utils/db';
import {
  PASSWORD,
  addStaff,
  as,
  bootstrap,
  cookieFrom,
  createCafe,
  host,
  login,
  type Cafe,
} from './utils/fixtures';

describe('Authentication (TASKS P1-03…P1-06)', () => {
  let app: NestExpressApplication;
  let cafe: Cafe;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
  });
  beforeEach(async () => {
    await bootstrap(app);
    cafe = await createCafe(app, 'alpha');
  });
  afterAll(async () => {
    await app.close();
    await closePools();
  });

  it('TC-AUTH-01 logs in with an access token and a protected refresh cookie', async () => {
    const res = await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: 'OWNER@alpha.test', password: PASSWORD })
      .expect(200);
    expect(res.body.expiresIn).toBe(900);
    const claims = jwt.decode(res.body.accessToken) as jwt.JwtPayload;
    expect(claims.exp! - claims.iat!).toBe(900);
    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) =>
      c.startsWith('brewops_rt='),
    )!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);

    const me = await as(app, 'alpha', res.body.accessToken).get('/auth/me').expect(200);
    expect(me.body.isOwner).toBe(true);
    expect(me.body.tenant.slug).toBe('alpha');
    expect(me.body.permissions).toContain('orders.refund');
  });

  it('TC-AUTH-02 wrong password and unknown email get the same answer', async () => {
    const wrong = await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: cafe.ownerEmail, password: 'nope-nope-nope' })
      .expect(401);
    const unknown = await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: 'ghost@alpha.test', password: 'nope-nope-nope' })
      .expect(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('only accepts café users on their own café address', async () => {
    await createCafe(app, 'bravo');
    await http()
      .post('/api/v1/auth/login')
      .set('Host', host('bravo'))
      .send({ email: cafe.ownerEmail, password: PASSWORD })
      .expect(401);
    await http()
      .post('/api/v1/auth/login')
      .set('Host', host('admin'))
      .send({ email: cafe.ownerEmail, password: PASSWORD })
      .expect(401);
    await http()
      .post('/api/v1/auth/login')
      .set('Host', 'brewops.test')
      .send({ email: cafe.ownerEmail, password: PASSWORD })
      .expect(404);

    // A token issued by café alpha is useless on café bravo's address
    const { token } = await login(app, 'alpha', cafe.ownerEmail);
    await as(app, 'bravo', token).get('/auth/me').expect(401);
  });

  it('TC-AUTH-03/04 refresh rotates the token; replaying an old one ends the session', async () => {
    const { refreshCookie: first } = await login(app, 'alpha', cafe.ownerEmail);
    const refresh = (cookie: string) =>
      http().post('/api/v1/auth/refresh').set('Host', host('alpha')).set('Cookie', cookie);

    const res = await refresh(first).expect(200);
    const second = cookieFrom(res, 'brewops_rt')!;
    expect(second).not.toBe(first);
    expect(res.body.accessToken).toBeTruthy();

    await refresh(first).expect(401); // stolen copy replayed → whole session revoked
    await refresh(second).expect(401); // so the genuine device is signed out too
    await as(app, 'alpha', res.body.accessToken).get('/auth/me').expect(401);
  });

  it('TC-AUTH-05 refresh after logout fails', async () => {
    const { refreshCookie, token } = await login(app, 'alpha', cafe.ownerEmail);
    await http()
      .post('/api/v1/auth/logout')
      .set('Host', host('alpha'))
      .set('Cookie', refreshCookie)
      .expect(204);
    await http()
      .post('/api/v1/auth/refresh')
      .set('Host', host('alpha'))
      .set('Cookie', refreshCookie)
      .expect(401);
    await as(app, 'alpha', token).get('/auth/me').expect(401);
  });

  it('TC-AUTH-06 a deactivated cashier is signed out on the very next request', async () => {
    const cashierId = await addStaff(cafe, {
      name: 'Cash',
      email: 'cash@alpha.test',
      roles: [{ roleId: cafe.roles.cashier! }],
    });
    const cashier = await login(app, 'alpha', 'cash@alpha.test');
    await as(app, 'alpha', cashier.token).get('/auth/me').expect(200);

    const owner = await login(app, 'alpha', cafe.ownerEmail);
    await as(app, 'alpha', owner.token).post(`/users/${cashierId}/deactivate`).expect(200);

    await as(app, 'alpha', cashier.token).get('/auth/me').expect(401);
    await http()
      .post('/api/v1/auth/refresh')
      .set('Host', host('alpha'))
      .set('Cookie', cashier.refreshCookie)
      .expect(401);
  });

  it('TC-AUTH-07 rejects edited, wrongly signed and unsigned tokens', async () => {
    const { token } = await login(app, 'alpha', cafe.ownerEmail);
    const claims = jwt.decode(token) as jwt.JwtPayload;
    const [header, , signature] = token.split('.');
    const edited = Buffer.from(JSON.stringify({ ...claims, sub: cafe.roles.owner })).toString(
      'base64url',
    );
    const wrongKey = jwt.sign({ ...claims }, 'some-other-secret-some-other-secret');
    const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${token.split('.')[1]}.`;

    for (const bad of [`${header}.${edited}.${signature}`, wrongKey, none, 'garbage']) {
      await as(app, 'alpha', bad).get('/auth/me').expect(401);
    }
  });

  describe('POS PIN', () => {
    let staffId: string;
    let deviceCookie: string;

    beforeEach(async () => {
      staffId = await addStaff(cafe, {
        name: 'Barista Bee',
        pin: '2468',
        roles: [{ roleId: cafe.roles.barista!, outletId: cafe.outletId }],
      });
      const owner = await login(app, 'alpha', cafe.ownerEmail);
      const res = await as(app, 'alpha', owner.token)
        .post('/devices', { outletId: cafe.outletId, name: 'Counter tablet' })
        .expect(201);
      deviceCookie = cookieFrom(res, 'brewops_device')!;
    });

    const pinLogin = (pin: string, cookie?: string) => {
      const r = http().post('/api/v1/auth/pin-login').set('Host', host('alpha'));
      if (cookie) r.set('Cookie', cookie);
      return r.send({ userId: staffId, pin });
    };

    it('TC-AUTH-08 only works on a registered device, locked to its outlet', async () => {
      await pinLogin('2468').expect(403);
      await pinLogin('2468', 'brewops_device=forged-value-forged-value').expect(403);

      const users = await http()
        .get('/api/v1/auth/pin-users')
        .set('Host', host('alpha'))
        .set('Cookie', deviceCookie)
        .expect(200);
      expect(users.body.map((u: { name: string }) => u.name)).toEqual(['Barista Bee']);

      const res = await pinLogin('2468', deviceCookie).expect(200);
      const me = await as(app, 'alpha', res.body.accessToken).get('/auth/me').expect(200);
      expect(me.body.lockedOutletId).toBe(cafe.outletId);
      expect(me.body.permissions).toContain('kitchen.view');
      await as(app, 'alpha', res.body.accessToken, '0190a3c4-0000-7000-8000-000000000000')
        .get('/auth/me')
        .expect(403);
    });

    it('TC-AUTH-09 locks after 5 wrong PINs; a manager unlocks; both audited', async () => {
      for (let i = 0; i < 5; i++) await pinLogin('0000', deviceCookie).expect(401);
      await pinLogin('2468', deviceCookie).expect(423);

      const owner = await login(app, 'alpha', cafe.ownerEmail);
      await as(app, 'alpha', owner.token).post(`/users/${staffId}/unlock-pin`).expect(204);
      await pinLogin('2468', deviceCookie).expect(200);

      const { rows } = await ownerPool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE entity_id = $1 ORDER BY id`,
        [staffId],
      );
      expect(rows.map((r) => r.action)).toEqual(
        expect.arrayContaining(['auth.pin_locked', 'auth.pin_unlocked', 'auth.pin_login']),
      );
    });

    it('registers devices at the same moment, each with its own code', async () => {
      const owner = await login(app, 'alpha', cafe.ownerEmail);
      const results = await Promise.all(
        [1, 2, 3, 4].map((n) =>
          as(app, 'alpha', owner.token)
            .post('/devices', { outletId: cafe.outletId, name: `Till ${n}` })
            .expect(201),
        ),
      );
      expect(new Set(results.map((r) => r.body.code)).size).toBe(4);
    });

    it('removing the device ends its PIN sessions', async () => {
      const res = await pinLogin('2468', deviceCookie).expect(200);
      const owner = await login(app, 'alpha', cafe.ownerEmail);
      const devices = await as(app, 'alpha', owner.token).get('/devices').expect(200);
      await as(app, 'alpha', owner.token).delete(`/devices/${devices.body[0].id}`).expect(204);
      await as(app, 'alpha', res.body.accessToken).get('/auth/me').expect(401);
      await pinLogin('2468', deviceCookie).expect(403);
    });
  });

  it('TC-AUTH-10 the 11th login attempt in a minute from one IP gets 429', async () => {
    for (let i = 0; i < 10; i++) {
      await http()
        .post('/api/v1/auth/login')
        .set('Host', host('alpha'))
        .send({ email: `x${i}@alpha.test`, password: 'wrong-password' })
        .expect(401);
    }
    const res = await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: cafe.ownerEmail, password: PASSWORD })
      .expect(429);
    expect(res.body.details.retryAfter).toBeGreaterThan(0);
  });

  it('TC-AUTH-11 reset links work once and expire', async () => {
    const sent: string[] = [];
    const spy = jest
      .spyOn(app.get(MailService), 'send')
      .mockImplementation(async (m) => void sent.push(m.text));
    const { token: oldAccess } = await login(app, 'alpha', cafe.ownerEmail);

    await http()
      .post('/api/v1/auth/forgot-password')
      .set('Host', host('alpha'))
      .send({ email: 'ghost@alpha.test' })
      .expect(202);
    expect(sent).toHaveLength(0); // same response, but no email for unknown addresses

    await http()
      .post('/api/v1/auth/forgot-password')
      .set('Host', host('alpha'))
      .send({ email: cafe.ownerEmail })
      .expect(202);
    const link = /reset-password\?token=([\w-]+)/.exec(sent[0]!)![1]!;
    expect(sent[0]).toContain('http://alpha.brewops.test/reset-password');

    const setPassword = (token: string) =>
      http()
        .post('/api/v1/auth/set-password')
        .set('Host', host('alpha'))
        .send({ token, password: 'A-brand-new-password' });
    await setPassword(link).expect(204);
    await setPassword(link).expect(400);
    await login(app, 'alpha', cafe.ownerEmail, 'A-brand-new-password');
    await as(app, 'alpha', oldAccess).get('/auth/me').expect(401); // old sessions ended

    await http()
      .post('/api/v1/auth/forgot-password')
      .set('Host', host('alpha'))
      .send({ email: cafe.ownerEmail })
      .expect(202);
    const second = /token=([\w-]+)/.exec(sent[1]!)![1]!;
    await ownerPool.query(`UPDATE user_tokens SET expires_at = now() - interval '1 minute'`);
    await setPassword(second).expect(400);
    spy.mockRestore();
  });

  it('invited staff set their own password from the invite link', async () => {
    const sent: string[] = [];
    const spy = jest
      .spyOn(app.get(MailService), 'send')
      .mockImplementation(async (m) => void sent.push(m.text));
    const owner = await login(app, 'alpha', cafe.ownerEmail);
    const created = await as(app, 'alpha', owner.token)
      .post('/users', {
        name: 'New Manager',
        email: 'mgr@alpha.test',
        roles: [{ roleId: cafe.roles.manager, outletId: null }],
      })
      .expect(201);
    expect(created.body.status).toBe('INVITED');
    await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: 'mgr@alpha.test', password: PASSWORD })
      .expect(401);

    const token = /accept-invite\?token=([\w-]+)/.exec(sent[0]!)![1]!;
    await http()
      .post('/api/v1/auth/set-password')
      .set('Host', host('alpha'))
      .send({ token, password: 'Manager-password-1' })
      .expect(204);
    await login(app, 'alpha', 'mgr@alpha.test', 'Manager-password-1');
    spy.mockRestore();
  });

  it('platform staff sign in on the admin address only', async () => {
    const res = await http()
      .post('/api/v1/auth/login')
      .set('Host', host('admin'))
      .send({ email: 'admin@platform.test', password: PASSWORD })
      .expect(200);
    const me = await as(app, 'admin', res.body.accessToken).get('/auth/me').expect(200);
    expect(me.body.user.isPlatform).toBe(true);
    expect(me.body.permissions).toContain('platform.tenants.manage');
    await as(app, 'alpha', res.body.accessToken).get('/auth/me').expect(401);
    await http()
      .post('/api/v1/auth/login')
      .set('Host', host('alpha'))
      .send({ email: 'admin@platform.test', password: PASSWORD })
      .expect(401);

    const refreshed = await http()
      .post('/api/v1/auth/refresh')
      .set('Host', host('admin'))
      .set('Cookie', cookieFrom(res, 'brewops_rt')!)
      .expect(200);
    expect(refreshed.body.accessToken).toBeTruthy();
  });
});
