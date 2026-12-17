import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthTokenDto, MeDto, PinUserDto, PlanFeature } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import {
  burnPasswordCheck,
  hashSecret,
  randomToken,
  sha256,
  verifySecret,
} from '../../common/security/crypto';
import { RateLimiterService } from '../../common/security/rate-limiter.service';
import type { UserTokenPurpose } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { DevicesService } from '../devices/devices.service';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { ACCESS_TOKEN_TTL_SECONDS, AccessTokenService } from './access-token.service';
import { inRealm, realmWhere, currentRealm } from './realm';
import {
  PASSWORD_SESSION_TTL_MS,
  PIN_SESSION_TTL_MS,
  SessionsService,
  type IssuedSession,
} from './sessions.service';

/** One message for every sign-in failure, so it never reveals which emails exist (TC-AUTH-02). */
export const INVALID_LOGIN = 'Email or password is incorrect';
export const INVALID_PIN = 'Wrong PIN';
const INVALID_LINK = 'This link is invalid or has expired. Ask for a new one.';

export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCK_MS = 15 * 60 * 1000;
export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const INVITE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

export interface SignedIn extends AuthTokenDto {
  session: IssuedSession;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly tokens: AccessTokenService,
    private readonly limiter: RateLimiterService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly devices: DevicesService,
  ) {}

  // -------------------------------------------------------------------------
  // Password sign-in
  // -------------------------------------------------------------------------

  async login(email: string, password: string): Promise<SignedIn> {
    const ctx = requestContext.require();
    const realm = currentRealm();
    await this.limiter.consume(
      { key: `login:ip:${ctx.ip}`, limit: 10, windowSeconds: 60 },
      { key: `login:acct:${ctx.tenantId ?? 'platform'}:${email}`, limit: 20, windowSeconds: 900 },
    );

    return inRealm(async () => {
      const user = await this.prisma.db.user.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, ...realmWhere(realm) },
        select: { id: true, tenantId: true, status: true, passwordHash: true },
      });
      const ok =
        user?.passwordHash && user.status === 'ACTIVE'
          ? await verifySecret(user.passwordHash, password)
          : await burnPasswordCheck(password);
      if (!user || !ok) throw new UnauthorizedException(INVALID_LOGIN);

      const session = await this.sessions.create({
        userId: user.id,
        tenantId: user.tenantId,
        kind: 'PASSWORD',
        ttlMs: PASSWORD_SESSION_TTL_MS,
      });
      await this.prisma.db.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
      await this.audit.recordQuietly({
        action: 'auth.login',
        entity: 'user',
        entityId: user.id,
        userId: user.id,
        tenantId: user.tenantId,
      });
      return this.signIn(session);
    });
  }

  refresh(refreshToken: string | undefined): Promise<SignedIn> {
    return this.sessions.rotate(refreshToken).then((session) => this.signIn(session));
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    const userId = await this.sessions.revokeByRefreshToken(refreshToken);
    if (userId) {
      await inRealm(() =>
        this.audit.recordQuietly({
          action: 'auth.logout',
          entity: 'user',
          entityId: userId,
          userId,
        }),
      );
    }
  }

  async logoutAll(): Promise<void> {
    const ctx = requestContext.require();
    const count = await this.sessions.revokeAllForUser(ctx.userId!, 'logout_all');
    await this.audit.record({
      action: 'auth.logout_all',
      entity: 'user',
      entityId: ctx.userId,
      after: { sessions: count },
    });
  }

  // -------------------------------------------------------------------------
  // POS PIN sign-in (café host + registered device only)
  // -------------------------------------------------------------------------

  async pinUsers(deviceToken: string | undefined): Promise<PinUserDto[]> {
    this.requireCafeHost();
    const device = await this.devices.requireByToken(deviceToken);
    const users = await this.prisma.db.user.findMany({
      where: {
        status: 'ACTIVE',
        pinHash: { not: null },
        roles: { some: { OR: [{ outletId: null }, { outletId: device.outletId }] } },
      },
      select: { id: true, name: true, pinLockedUntil: true },
      orderBy: { name: 'asc' },
    });
    const now = new Date();
    return users.map((u) => ({
      id: u.id,
      name: u.name,
      locked: !!u.pinLockedUntil && u.pinLockedUntil > now,
    }));
  }

  async pinLogin(deviceToken: string | undefined, userId: string, pin: string): Promise<SignedIn> {
    this.requireCafeHost();
    const device = await this.devices.requireByToken(deviceToken);
    await this.limiter.consume({ key: `pin:device:${device.id}`, limit: 30, windowSeconds: 60 });

    const user = await this.verifyStaffPin(userId, pin, device.outletId, {
      deviceId: device.id,
      wrong: () => new UnauthorizedException(INVALID_PIN),
    });
    await this.prisma.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.devices.touch(device.id);
    const session = await this.sessions.create({
      userId: user.id,
      tenantId: user.tenantId,
      kind: 'PIN',
      ttlMs: PIN_SESSION_TTL_MS,
      outletId: device.outletId,
      deviceId: device.id,
    });
    await this.audit.recordQuietly({
      action: 'auth.pin_login',
      entity: 'user',
      entityId: user.id,
      userId: user.id,
      after: { deviceId: device.id, outletId: device.outletId },
    });
    return this.signIn(session);
  }

  /**
   * Checks a staff member's PIN for an outlet with the lockout rules (5 wrong → locked 15 minutes,
   * TC-AUTH-09). Used for PIN sign-in and for a manager approving something on a POS.
   */
  async verifyStaffPin(
    userId: string,
    pin: string,
    outletId: string,
    options: { deviceId?: string; wrong: () => Error },
  ): Promise<{ id: string; tenantId: string | null }> {
    const user = await this.prisma.db.user.findFirst({
      where: {
        id: userId,
        status: 'ACTIVE',
        pinHash: { not: null },
        roles: { some: { OR: [{ outletId: null }, { outletId }] } },
      },
      select: {
        id: true,
        tenantId: true,
        pinHash: true,
        pinLockedUntil: true,
        failedPinAttempts: true,
      },
    });
    if (!user) {
      await burnPasswordCheck(pin);
      throw options.wrong();
    }
    if (user.pinLockedUntil && user.pinLockedUntil > new Date()) {
      throw new HttpException(
        {
          error: 'Locked',
          message: 'Too many wrong PINs. Try again in 15 minutes or ask a manager to unlock.',
          details: { lockedUntil: user.pinLockedUntil.toISOString() },
        },
        HttpStatus.LOCKED,
      );
    }

    if (!(await verifySecret(user.pinHash!, pin))) {
      const attempts = user.failedPinAttempts + 1;
      const lock = attempts >= PIN_MAX_ATTEMPTS;
      await this.prisma.db.user.update({
        where: { id: user.id },
        data: lock
          ? { failedPinAttempts: 0, pinLockedUntil: new Date(Date.now() + PIN_LOCK_MS) }
          : { failedPinAttempts: attempts },
      });
      if (lock) {
        await this.audit.record({
          action: 'auth.pin_locked',
          entity: 'user',
          entityId: user.id,
          userId: user.id,
          after: { deviceId: options.deviceId ?? null, outletId },
        });
      }
      throw options.wrong();
    }
    if (user.failedPinAttempts > 0 || user.pinLockedUntil) {
      await this.prisma.db.user.update({
        where: { id: user.id },
        data: { failedPinAttempts: 0, pinLockedUntil: null },
      });
    }
    return { id: user.id, tenantId: user.tenantId };
  }

  // -------------------------------------------------------------------------
  // Password reset and invitations (single-use, expiring links)
  // -------------------------------------------------------------------------

  /** Always succeeds from the caller's point of view, whether or not the email exists. */
  async forgotPassword(email: string): Promise<void> {
    const ctx = requestContext.require();
    const realm = currentRealm();
    await this.limiter.consume({ key: `forgot:ip:${ctx.ip}`, limit: 5, windowSeconds: 900 });
    const perEmail = {
      key: `forgot:acct:${ctx.tenantId ?? 'platform'}:${email}`,
      limit: 3,
      windowSeconds: 3600,
    };
    if (await this.limiter.isExhausted(perEmail)) return; // silently: no more emails this hour
    await this.limiter.consume(perEmail);

    await inRealm(async () => {
      const user = await this.prisma.db.user.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          status: { not: 'DEACTIVATED' },
          ...realmWhere(realm),
        },
        select: { id: true, tenantId: true, name: true, email: true },
      });
      if (!user?.email) return;
      const token = await this.createUserToken(user.id, user.tenantId, 'PASSWORD_RESET');
      await this.mail.send({
        to: user.email,
        subject: 'Reset your BrewOps password',
        text:
          `Hi ${user.name},\n\nUse this link within 30 minutes to choose a new password:\n` +
          `${this.mail.appUrl(ctx.tenantSlug ?? 'admin', `/reset-password?token=${token}`)}\n\n` +
          'If you did not ask for this, you can ignore this email.',
      });
    });
  }

  /** Emails a 3-day link to set a password. `sub` = café slug, or "admin" for platform staff. */
  async sendInvite(
    user: { id: string; tenantId: string | null; name: string; email: string },
    sub?: string,
  ) {
    const ctx = requestContext.require();
    const token = await this.createUserToken(user.id, user.tenantId, 'INVITE');
    await this.mail.send({
      to: user.email,
      subject: 'You have been invited to BrewOps',
      text:
        `Hi ${user.name},\n\nYou have been added to the team. Set your password within 3 days:\n` +
        `${this.mail.appUrl(sub ?? ctx.tenantSlug ?? 'admin', `/accept-invite?token=${token}`)}\n`,
    });
  }

  /** Sets a password from a reset or invite link. Each link works once (TC-AUTH-11). */
  async setPassword(token: string, password: string): Promise<void> {
    const ctx = requestContext.require();
    const realm = currentRealm();
    await this.limiter.consume({ key: `setpw:ip:${ctx.ip}`, limit: 10, windowSeconds: 900 });
    const passwordHash = await hashSecret(password);

    await inRealm(async () => {
      const record = await this.prisma.db.userToken.findFirst({
        where: { tokenHash: sha256(token), ...realmWhere(realm) },
        include: { user: { select: { id: true, status: true } } },
      });
      if (
        !record ||
        record.usedAt ||
        record.expiresAt <= new Date() ||
        record.user.status === 'DEACTIVATED'
      ) {
        throw new BadRequestException(INVALID_LINK);
      }
      await this.prisma.transaction(async (tx) => {
        const used = await tx.userToken.updateMany({
          where: { id: record.id, usedAt: null },
          data: { usedAt: new Date() },
        });
        if (used.count !== 1) throw new BadRequestException(INVALID_LINK);
        await tx.user.update({
          where: { id: record.userId },
          data: { passwordHash, status: 'ACTIVE' },
        });
        await this.audit.record(
          {
            action: record.purpose === 'INVITE' ? 'auth.invite_accepted' : 'auth.password_reset',
            entity: 'user',
            entityId: record.userId,
            userId: record.userId,
            tenantId: record.tenantId,
          },
          tx,
        );
      });
      if (record.purpose === 'PASSWORD_RESET') {
        await this.sessions.revokeAllForUser(record.userId, 'password_changed');
      }
    });
  }

  // -------------------------------------------------------------------------
  // Who am I
  // -------------------------------------------------------------------------

  async me(): Promise<MeDto> {
    const ctx = requestContext.require();
    const user = await this.prisma.db.user.findFirstOrThrow({
      where: { id: ctx.userId, ...(ctx.isPlatform ? { tenantId: null } : {}) },
      select: {
        id: true,
        name: true,
        email: true,
        tenantId: true,
        roles: { select: { outletId: true } },
      },
    });

    if (ctx.isPlatform) {
      return {
        user: { id: user.id, name: user.name, email: user.email, isPlatform: true },
        tenant: null,
        outlets: [],
        lockedOutletId: null,
        permissions: [...(ctx.permissions ?? [])],
        isOwner: !!ctx.isOwner,
      };
    }

    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: ctx.tenantId },
      select: { id: true, slug: true, name: true },
    });
    const allOutlets = user.roles.some((r) => r.outletId === null);
    const outletIds = user.roles.map((r) => r.outletId).filter((id): id is string => !!id);
    const outlets = await this.prisma.db.outlet.findMany({
      where: {
        isActive: true,
        ...(ctx.lockedOutletId
          ? { id: ctx.lockedOutletId }
          : allOutlets
            ? {}
            : { id: { in: outletIds } }),
      },
      select: { id: true, name: true, slug: true, city: true },
      orderBy: { name: 'asc' },
    });
    return {
      user: { id: user.id, name: user.name, email: user.email, isPlatform: false },
      tenant: { ...tenant, planFeatures: [...(ctx.planFeatures ?? [])] as PlanFeature[] },
      outlets,
      lockedOutletId: ctx.lockedOutletId ?? null,
      permissions: [...(ctx.permissions ?? [])],
      isOwner: !!ctx.isOwner,
    };
  }

  // -------------------------------------------------------------------------

  private signIn(session: IssuedSession): SignedIn {
    return {
      accessToken: this.tokens.sign({
        sub: session.userId,
        sid: session.id,
        tid: session.tenantId,
        ...(session.outletId ? { oid: session.outletId } : {}),
        ...(session.deviceId ? { did: session.deviceId } : {}),
      }),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
      session,
    };
  }

  private async createUserToken(
    userId: string,
    tenantId: string | null,
    purpose: UserTokenPurpose,
  ): Promise<string> {
    const token = randomToken();
    // Older unused links of the same kind stop working when a new one is sent.
    await this.prisma.db.userToken.updateMany({
      where: { userId, purpose, usedAt: null },
      data: { usedAt: new Date() },
    });
    await this.prisma.db.userToken.create({
      data: {
        userId,
        tenantId,
        purpose,
        tokenHash: sha256(token),
        expiresAt: new Date(
          Date.now() + (purpose === 'INVITE' ? INVITE_TOKEN_TTL_MS : RESET_TOKEN_TTL_MS),
        ),
      },
    });
    return token;
  }

  private requireCafeHost(): void {
    if (currentRealm() !== 'tenant') throw new ForbiddenException('PIN sign-in is only for cafés');
  }
}
