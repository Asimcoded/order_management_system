import type { Env } from '../../config/env';
import { SecretBox } from './secret-box';

const box = (keys: string[], NODE_ENV = 'production') =>
  new SecretBox({ SECRETS_ENCRYPTION_KEYS: keys, NODE_ENV, JWT_ACCESS_SECRET: 'x' } as Env);
const OLD = 'o'.repeat(32);
const NEW = 'n'.repeat(32);

describe('SecretBox (TC-SEC-05)', () => {
  it('gives the secret back only to its owner, and never the same ciphertext twice', () => {
    const secrets = box([OLD]);
    const sealed = secrets.seal('key-secret', 'cafe-a');
    expect(sealed).not.toContain('key-secret');
    expect(secrets.seal('key-secret', 'cafe-a')).not.toBe(sealed);
    expect(secrets.open(sealed, 'cafe-a')).toBe('key-secret');
    expect(() => secrets.open(sealed, 'cafe-b')).toThrow(/can’t be decrypted/);
  });

  it('notices changed data', () => {
    const parts = box([OLD]).seal('key-secret', 'cafe-a').split('.');
    parts[3] = Buffer.from('other-text').toString('base64url');
    expect(() => box([OLD]).open(parts.join('.'), 'cafe-a')).toThrow();
  });

  it('rotates: the new key first, the old one still reads', () => {
    const sealed = box([OLD]).seal('key-secret', 'cafe-a');
    expect(box([NEW, OLD]).open(sealed, 'cafe-a')).toBe('key-secret');
    expect(() => box([NEW]).open(sealed, 'cafe-a')).toThrow();
  });

  it('refuses to store anything in production without a key', () => {
    expect(() => box([]).seal('key-secret', 'cafe-a')).toThrow(/SECRETS_ENCRYPTION_KEYS/);
    expect(() => box([], 'development').seal('key-secret', 'cafe-a')).not.toThrow();
  });
});
