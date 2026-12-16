import { Global, Module } from '@nestjs/common';
import { RateLimiterService } from '../common/security/rate-limiter.service';
import { AuditService } from './audit/audit.service';
import { AccessTokenService } from './auth/access-token.service';
import { AuthService } from './auth/auth.service';
import { SessionsService } from './auth/sessions.service';
import { DevicesService } from './devices/devices.service';
import { PermissionCatalogService } from './rbac/permission-catalog.service';
import { PermissionResolverService } from './rbac/permission-resolver.service';

/** Services shared by every feature module (auth, permissions, audit, rate limits). */
const services = [
  AuditService,
  RateLimiterService,
  AccessTokenService,
  SessionsService,
  AuthService,
  DevicesService,
  PermissionResolverService,
  PermissionCatalogService,
];

@Global()
@Module({ providers: services, exports: services })
export class CoreModule {}
