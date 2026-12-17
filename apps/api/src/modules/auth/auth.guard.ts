import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS, isPermissionKey, type PlanFeature } from '@brewops/shared';
import type { Request } from 'express';
import { requestContext } from '../../common/context/request-context';
import { ACCESS_KEY, PLAN_FEATURE_KEY, type AccessRule } from '../rbac/access.decorators';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { AccessTokenService } from './access-token.service';
import { SessionsService } from './sessions.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const OUTLET_HEADER = 'x-outlet-id';
const SIGN_IN_AGAIN = 'Please sign in again.';

/**
 * Global guard: every request is authenticated and authorised here (TASKS P1-08).
 *
 *  1. The route's access rule (routes without one are refused — and fail the route scan test).
 *  2. Access token: HS256 signature, expiry, and it must belong to this host's café / the admin host.
 *  3. The session must still be live (sign-out, deactivation and reuse detection take effect at once).
 *  4. Outlet: X-Outlet-Id, except PIN sessions, which are locked to their device's outlet.
 *  5. Effective permissions (cached) must include every permission the route requires.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AccessTokenService,
    private readonly sessions: SessionsService,
    private readonly resolver: PermissionResolverService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Socket.IO checks its own token on connect and each subscription (RealtimeGateway).
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_KEY, targets);
    if (!rule) throw new ForbiddenException('This endpoint has no access rule');
    if (rule.kind === 'public') return true;

    const req = context.switchToHttp().getRequest<Request>();
    const ctx = requestContext.get();
    if (!ctx || ctx.hostKind === 'root') throw new NotFoundException('Not found');

    // 2. Token
    const header = req.header('authorization') ?? '';
    const claims = header.startsWith('Bearer ') ? this.tokens.verify(header.slice(7)) : null;
    if (!claims) throw new UnauthorizedException(SIGN_IN_AGAIN);
    const isPlatformUser = claims.tid === null;
    if (isPlatformUser ? ctx.hostKind !== 'platform' : claims.tid !== ctx.tenantId) {
      // A token from one café never works on another café's (or the admin) address.
      throw new UnauthorizedException(SIGN_IN_AGAIN);
    }

    ctx.userId = claims.sub;
    ctx.sessionId = claims.sid;
    ctx.isPlatform = isPlatformUser;

    // 3. Session still live?
    if (!(await this.sessions.isAlive(claims.sid, claims.sub))) {
      throw new UnauthorizedException(SIGN_IN_AGAIN);
    }

    // 4. Outlet
    const requested = req.header(OUTLET_HEADER) || undefined;
    if (requested && !UUID.test(requested)) throw new BadRequestException('Invalid X-Outlet-Id');
    if (claims.oid) {
      if (requested && requested !== claims.oid) {
        throw new ForbiddenException('This POS session can only be used in its own outlet');
      }
      ctx.lockedOutletId = claims.oid;
      ctx.deviceId = claims.did;
    }
    ctx.outletId = isPlatformUser ? undefined : (claims.oid ?? requested);

    // 5. Permissions
    const effective = await this.resolver.resolve({
      userId: claims.sub,
      tenantId: claims.tid,
      outletId: ctx.outletId ?? null,
    });
    ctx.permissions = new Set(effective.permissions);
    ctx.planFeatures = new Set(effective.planFeatures);
    ctx.isOwner = effective.isOwner;

    const required = isPlatformUser ? rule.platform : rule.tenant;
    if (!required) throw new NotFoundException('Not found');

    const feature = this.reflector.getAllAndOverride<PlanFeature | undefined>(
      PLAN_FEATURE_KEY,
      targets,
    );
    if (feature && !isPlatformUser && !ctx.planFeatures.has(feature)) {
      throw new ForbiddenException(NOT_IN_PLAN);
    }

    const missing = required.filter((key) => !ctx.permissions!.has(key));
    if (missing.length) {
      const notInPlan = missing.some(
        (key) =>
          !isPlatformUser &&
          isPermissionKey(key) &&
          !ctx.planFeatures!.has(PERMISSIONS[key].feature ?? 'core'),
      );
      throw new ForbiddenException({
        error: 'Forbidden',
        message: notInPlan ? NOT_IN_PLAN : 'You don’t have permission to do this',
        details: { missing },
      });
    }
    return true;
  }
}

export const NOT_IN_PLAN = 'This feature is not in your plan';
