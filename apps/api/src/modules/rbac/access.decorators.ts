import { SetMetadata, applyDecorators } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { PERMISSIONS, type PermissionKey, type PlanFeature } from '@brewops/shared';

/**
 * Every route must declare who may call it — the route scan test fails otherwise (TC-RBAC-06):
 *   @Public()                         no sign-in (health, login, public menu)
 *   @Authenticated()                  any signed-in user (who am I, sign out)
 *   @RequirePermissions('orders.refund')          café permission(s), all required
 *   @RequirePermissions('platform.tenants.manage') platform permission(s): admin host only
 *   @Access({ tenant: [...], platform: [...] })   same route on both hosts, different permissions
 */
export const ACCESS_KEY = 'brewops:access';
export const PLAN_FEATURE_KEY = 'brewops:plan-feature';

export type AccessRule =
  | { kind: 'public' }
  | {
      kind: 'protected';
      /** Required on café hosts; undefined = route not available to café users */
      tenant?: readonly PermissionKey[];
      /** Required on the admin host; undefined = route not available to platform users */
      platform?: readonly PermissionKey[];
    };

export const Public = () => SetMetadata(ACCESS_KEY, { kind: 'public' } satisfies AccessRule);

export const Authenticated = () =>
  applyDecorators(
    SetMetadata(ACCESS_KEY, { kind: 'protected', tenant: [], platform: [] } satisfies AccessRule),
    ApiBearerAuth(),
  );

export function RequirePermissions(...keys: [PermissionKey, ...PermissionKey[]]) {
  const scopes = new Set(keys.map((key) => PERMISSIONS[key].scope));
  if (scopes.size > 1) {
    throw new Error(`@RequirePermissions mixes café and platform permissions: ${keys.join(', ')}`);
  }
  const rule: AccessRule = scopes.has('PLATFORM')
    ? { kind: 'protected', platform: keys }
    : { kind: 'protected', tenant: keys };
  return applyDecorators(SetMetadata(ACCESS_KEY, rule), ApiBearerAuth());
}

export function Access(rule: {
  tenant?: readonly PermissionKey[];
  platform?: readonly PermissionKey[];
}) {
  for (const key of rule.tenant ?? []) {
    if (PERMISSIONS[key].scope !== 'TENANT') throw new Error(`${key} is not a café permission`);
  }
  for (const key of rule.platform ?? []) {
    if (PERMISSIONS[key].scope !== 'PLATFORM')
      throw new Error(`${key} is not a platform permission`);
  }
  return applyDecorators(
    SetMetadata(ACCESS_KEY, { kind: 'protected', ...rule } satisfies AccessRule),
    ApiBearerAuth(),
  );
}

/** The café's plan must include this module (e.g. inventory). Combine with an access decorator. */
export const PlanFeatureRequired = (feature: PlanFeature) => SetMetadata(PLAN_FEATURE_KEY, feature);
