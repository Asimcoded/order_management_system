import jwt from 'jsonwebtoken';
import type { Env } from '../../config/env';
import { AccessTokenService } from './access-token.service';

const SECRET = 'unit-test-secret-unit-test-secret-000';
const service = new AccessTokenService({ JWT_ACCESS_SECRET: SECRET } as Env);
const claims = { sub: 'u1', sid: 's1', tid: 't1' };

describe('AccessTokenService (TC-AUTH-07)', () => {
  it('round-trips claims', () => {
    expect(service.verify(service.sign(claims))).toEqual({ ...claims, oid: undefined });
    expect(service.verify(service.sign({ ...claims, tid: null }))).toMatchObject({ tid: null });
  });

  it('rejects alg none, other keys, other algorithms and edited payloads', () => {
    const good = service.sign(claims);
    const [h, p, s] = good.split('.');
    const edited = Buffer.from(
      JSON.stringify({ ...(jwt.decode(good) as object), tid: 't2' }),
    ).toString('base64url');
    expect(service.verify(`${h}.${edited}.${s}`)).toBeNull();
    expect(service.verify(jwt.sign(claims, 'another-secret-another-secret-0000'))).toBeNull();
    expect(
      service.verify(
        jwt.sign(claims, SECRET, { algorithm: 'HS512', issuer: 'brewops', audience: 't1' }),
      ),
    ).toBeNull();
    expect(
      service.verify(`${Buffer.from('{"alg":"none"}').toString('base64url')}.${p}.`),
    ).toBeNull();
  });

  it('rejects a token whose audience does not match its café', () => {
    const mixed = jwt.sign({ ...claims, tid: 't2' }, SECRET, {
      algorithm: 'HS256',
      issuer: 'brewops',
      audience: 't1',
    });
    expect(service.verify(mixed)).toBeNull();
  });

  it('rejects expired tokens', () => {
    const expired = jwt.sign({ ...claims, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, {
      algorithm: 'HS256',
      issuer: 'brewops',
      audience: 't1',
    });
    expect(service.verify(expired)).toBeNull();
  });
});
