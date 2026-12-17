import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import { requestContext } from '../../common/context/request-context';
import { randomToken, safeEqual, sha256 } from '../../common/security/crypto';
import type { SessionKind } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';
import { inRealm, realmWhere } from './realm';

export const PASSWORD_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const PIN_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const ALIVE_CACHE_SECONDS = 300;

const aliveKey = (sessionId: string) => `sess:${sessionId}`;

export interface IssuedSession {
  id: string;
  userId: string;
  tenantId: string | null;
  outletId: string | null;
  /** POS device of a PIN session */
  deviceId: string | null;
  expiresAt: Date;
  refreshToken: string;
}

const SESSION_EXPIRED = 'Your session has ended. Please sign in again.';

/** Format: {sessionId}.{generation}.{secret} */
function parseRefreshToken(token: string | undefined) {
  const match = /^([0-9a-f-]{36})\.(\d{1,9})\.([A-Za-z0-9_-]{20,100})$/.exec(token ?? '');
  if (!match) return null;
  return { sessionId: match[1]!, generation: Number(match[2]), secret: match[3]! };
}

/**
 * Sign-in sessions with rotating refresh tokens (TASKS P1-03).
 *
 * Every refresh replaces the token. Presenting an older token means it was copied and replayed,
 * so the whole session is revoked and every device using it is signed out (TC-AUTH-04).
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger('Sessions');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  async create(input: {
    userId: string;
    tenantId: string | null;
    kind: SessionKind;
    ttlMs: number;
    outletId?: string;
    deviceId?: string;
  }): Promise<IssuedSession> {
    const ctx = requestContext.get();
    const secret = randomToken();
    const session = await this.prisma.db.authSession.create({
      data: {
        tenantId: input.tenantId,
        userId: input.userId,
        kind: input.kind,
        outletId: input.outletId ?? null,
        deviceId: input.deviceId ?? null,
        tokenHash: sha256(secret),
        expiresAt: new Date(Date.now() + input.ttlMs),
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
      },
    });
    return {
      id: session.id,
      userId: session.userId,
      tenantId: session.tenantId,
      outletId: session.outletId,
      deviceId: session.deviceId,
      expiresAt: session.expiresAt,
      refreshToken: `${session.id}.0.${secret}`,
    };
  }

  /** Exchanges a refresh token for a new one. Throws 401 when it's invalid, expired or replayed. */
  rotate(refreshToken: string | undefined): Promise<IssuedSession> {
    return inRealm(async () => {
      const parsed = parseRefreshToken(refreshToken);
      if (!parsed) throw new UnauthorizedException(SESSION_EXPIRED);

      const session = await this.prisma.db.authSession.findFirst({
        where: { id: parsed.sessionId, ...realmWhere() },
        include: { user: { select: { status: true } } },
      });
      if (!session || session.revokedAt || session.expiresAt <= new Date()) {
        throw new UnauthorizedException(SESSION_EXPIRED);
      }
      if (session.user.status !== 'ACTIVE') {
        await this.revoke(session.id, 'user_inactive');
        throw new UnauthorizedException(SESSION_EXPIRED);
      }

      if (parsed.generation < session.generation) {
        await this.revokeForReuse(session.id, session.userId, session.tenantId);
        throw new UnauthorizedException(SESSION_EXPIRED);
      }
      if (
        parsed.generation !== session.generation ||
        !safeEqual(sha256(parsed.secret), session.tokenHash)
      ) {
        throw new UnauthorizedException(SESSION_EXPIRED);
      }

      const secret = randomToken();
      const updated = await this.prisma.db.authSession.updateMany({
        where: { id: session.id, generation: parsed.generation, revokedAt: null },
        data: {
          generation: parsed.generation + 1,
          tokenHash: sha256(secret),
          lastUsedAt: new Date(),
        },
      });
      if (updated.count !== 1) {
        // Another request rotated this exact token a moment ago: the same token was used twice.
        await this.revokeForReuse(session.id, session.userId, session.tenantId);
        throw new UnauthorizedException(SESSION_EXPIRED);
      }

      return {
        id: session.id,
        userId: session.userId,
        tenantId: session.tenantId,
        outletId: session.outletId,
        deviceId: session.deviceId,
        expiresAt: session.expiresAt,
        refreshToken: `${session.id}.${parsed.generation + 1}.${secret}`,
      };
    });
  }

  /** Signs out the session a refresh token belongs to (if it is genuine). Never throws. */
  async revokeByRefreshToken(refreshToken: string | undefined): Promise<string | null> {
    const parsed = parseRefreshToken(refreshToken);
    if (!parsed) return null;
    return inRealm(async () => {
      const session = await this.prisma.db.authSession.findFirst({
        where: { id: parsed.sessionId, revokedAt: null, ...realmWhere() },
      });
      if (
        !session ||
        session.generation !== parsed.generation ||
        !safeEqual(sha256(parsed.secret), session.tokenHash)
      ) {
        return null;
      }
      await this.revoke(session.id, 'logout');
      return session.userId;
    });
  }

  /** Is this session still valid? Cached in Redis; revocation deletes the cache entry. */
  async isAlive(sessionId: string, userId: string): Promise<boolean> {
    if ((await this.redis.get(aliveKey(sessionId))) === userId) return true;
    const session = await this.prisma.db.authSession.findFirst({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        user: { status: 'ACTIVE' },
        ...(requestContext.get()?.isPlatform ? { tenantId: null } : {}),
      },
      select: { id: true },
    });
    if (!session) return false;
    await this.redis.set(aliveKey(sessionId), userId, 'EX', ALIVE_CACHE_SECONDS);
    return true;
  }

  async revoke(sessionId: string, reason: string): Promise<void> {
    await this.prisma.db.authSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.redis.del(aliveKey(sessionId));
  }

  /** Signs a user out everywhere (logout-all, deactivation, password change). */
  async revokeAllForUser(userId: string, reason: string): Promise<number> {
    return this.revokeWhere({ userId }, reason);
  }

  /** Signs out every PIN session started on a POS device (device removed). */
  async revokeAllForDevice(deviceId: string, reason: string): Promise<number> {
    return this.revokeWhere({ deviceId }, reason);
  }

  /** Signs out every user of a café (café suspended). Platform mode only. */
  async revokeAllForTenant(tenantId: string, reason: string): Promise<number> {
    return this.revokeWhere({ tenantId }, reason);
  }

  private async revokeWhere(
    where: { userId?: string; deviceId?: string; tenantId?: string },
    reason: string,
  ): Promise<number> {
    const sessions = await this.prisma.db.authSession.findMany({
      where: { ...where, revokedAt: null },
      select: { id: true },
    });
    if (!sessions.length) return 0;
    const ids = sessions.map((s) => s.id);
    await this.prisma.db.authSession.updateMany({
      where: { id: { in: ids }, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
    await this.redis.del(...ids.map(aliveKey));
    return ids.length;
  }

  private async revokeForReuse(sessionId: string, userId: string, tenantId: string | null) {
    this.logger.warn({ sessionId }, 'Refresh token reuse detected; session revoked');
    await this.revoke(sessionId, 'reuse_detected');
    await this.audit.recordQuietly({
      action: 'auth.refresh_reuse_detected',
      entity: 'session',
      entityId: sessionId,
      userId,
      tenantId,
    });
  }
}
