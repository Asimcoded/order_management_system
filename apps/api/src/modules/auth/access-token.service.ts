import { Inject, Injectable } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { ENV, type Env } from '../../config/env';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const ISSUER = 'brewops';

export interface AccessClaims {
  /** user id */
  sub: string;
  /** session id — checked on every request so revocation is immediate (TC-AUTH-06) */
  sid: string;
  /** café id, or null for platform users */
  tid: string | null;
  /** outlet a PIN session is locked to */
  oid?: string;
  /** POS device (register) of a PIN session: shifts and counter payments belong to it */
  did?: string;
}

/**
 * Short-lived access tokens (15 min), HS256 only. Verification pins the algorithm, so tokens with
 * `alg: none`, another algorithm, a different key or an edited payload are all rejected (TC-AUTH-07).
 */
@Injectable()
export class AccessTokenService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  sign(claims: AccessClaims): string {
    return jwt.sign(claims, this.env.JWT_ACCESS_SECRET, {
      algorithm: 'HS256',
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      issuer: ISSUER,
      audience: claims.tid ?? 'platform',
    });
  }

  /** Returns the claims, or null for any invalid, expired or tampered token. */
  verify(token: string): AccessClaims | null {
    try {
      const payload = jwt.verify(token, this.env.JWT_ACCESS_SECRET, {
        algorithms: ['HS256'],
        issuer: ISSUER,
      });
      if (typeof payload !== 'object' || typeof payload.sub !== 'string') return null;
      const claims = payload as jwt.JwtPayload & Partial<AccessClaims>;
      if (typeof claims.sid !== 'string') return null;
      const tid = typeof claims.tid === 'string' ? claims.tid : null;
      // The audience must agree with the café claim, so the two can't be mixed and matched.
      if (claims.aud !== (tid ?? 'platform')) return null;
      return {
        sub: claims.sub!,
        sid: claims.sid,
        tid,
        oid: typeof claims.oid === 'string' ? claims.oid : undefined,
        did: typeof claims.did === 'string' ? claims.did : undefined,
      };
    } catch {
      return null;
    }
  }
}
