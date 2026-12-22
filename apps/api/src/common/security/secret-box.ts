import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { ENV, type Env } from '../../config/env';

const VERSION = 'v1';

/**
 * Encrypts cafés' gateway secrets at rest with AES-256-GCM (TC-SEC-05). The café's id is bound in,
 * so ciphertext copied to another café's row can't be read there. The first key encrypts, all
 * decrypt: to rotate, put a new key first and save the settings again.
 */
@Injectable()
export class SecretBox {
  private readonly keys: Buffer[];

  constructor(@Inject(ENV) env: Env) {
    const secrets = env.SECRETS_ENCRYPTION_KEYS.length
      ? env.SECRETS_ENCRYPTION_KEYS
      : env.NODE_ENV === 'production'
        ? []
        : [`local-only:${env.JWT_ACCESS_SECRET}`];
    this.keys = secrets.map((secret) => createHash('sha256').update(secret).digest());
  }

  seal(plain: string, owner: string): string {
    const key = this.keys[0];
    if (!key) {
      throw new ServiceUnavailableException(
        'Secrets can’t be stored yet: SECRETS_ENCRYPTION_KEYS isn’t set on the server',
      );
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(owner));
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [VERSION, iv, cipher.getAuthTag(), body]
      .map((part) => (typeof part === 'string' ? part : part.toString('base64url')))
      .join('.');
  }

  open(sealed: string, owner: string): string {
    const [version, iv, tag, body] = sealed.split('.');
    if (version === VERSION && iv && tag && body !== undefined) {
      for (const key of this.keys) {
        try {
          const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), {
            authTagLength: 16,
          })
            .setAAD(Buffer.from(owner))
            .setAuthTag(Buffer.from(tag, 'base64url'));
          return decipher.update(body, 'base64url', 'utf8') + decipher.final('utf8');
        } catch {
          // Another key, or changed data
        }
      }
    }
    throw new Error('Stored secret can’t be decrypted (wrong SECRETS_ENCRYPTION_KEYS?)');
  }
}
