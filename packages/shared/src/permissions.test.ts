import { describe, expect, it } from 'vitest';
import {
  CAFE_ROLE_TEMPLATES,
  PERMISSION_CATALOG,
  PLATFORM_ROLE_TEMPLATES,
  isPermissionKey,
} from './permissions';
import { isValidTenantSlug } from './tenancy';

const scopeOf = new Map(PERMISSION_CATALOG.map((p) => [p.key, p.scope]));

describe('permission catalog', () => {
  it('uses lowercase dotted module.action keys', () => {
    for (const perm of PERMISSION_CATALOG) {
      expect(perm.key).toMatch(/^[a-z_]+(\.[a-z_]+)+$/);
    }
  });

  it('platform permissions all start with "platform."', () => {
    for (const perm of PERMISSION_CATALOG) {
      expect(perm.key.startsWith('platform.')).toBe(perm.scope === 'PLATFORM');
    }
  });

  it('café role templates never contain platform permissions (TC-RBAC-10)', () => {
    for (const role of CAFE_ROLE_TEMPLATES) {
      for (const key of role.permissions) {
        expect(scopeOf.get(key), `${role.code} → ${key}`).toBe('TENANT');
      }
    }
  });

  it('platform role templates only contain platform permissions', () => {
    for (const role of PLATFORM_ROLE_TEMPLATES) {
      for (const key of role.permissions) {
        expect(scopeOf.get(key)).toBe('PLATFORM');
      }
    }
  });

  it('has exactly one system role per level', () => {
    expect(CAFE_ROLE_TEMPLATES.filter((r) => r.isSystem).map((r) => r.code)).toEqual(['owner']);
    expect(PLATFORM_ROLE_TEMPLATES.filter((r) => r.isSystem).map((r) => r.code)).toEqual([
      'platform_super_admin',
    ]);
  });

  it('has no duplicate permissions inside a template', () => {
    for (const role of [...CAFE_ROLE_TEMPLATES, ...PLATFORM_ROLE_TEMPLATES]) {
      expect(new Set(role.permissions).size).toBe(role.permissions.length);
    }
  });

  it('recognises valid keys', () => {
    expect(isPermissionKey('orders.refund')).toBe(true);
    expect(isPermissionKey('orders.fly')).toBe(false);
    expect(isPermissionKey('toString')).toBe(false);
  });
});

describe('tenant slugs (TC-SAAS-03)', () => {
  it.each(['demo', 'brew-house', 'cafe24', 'abc'])('accepts %s', (slug) => {
    expect(isValidTenantSlug(slug)).toBe(true);
  });

  it.each([
    'www',
    'api',
    'admin',
    'ab',
    '-cafe',
    'cafe-',
    'ca--fe',
    'Cafe',
    'café',
    'a'.repeat(31),
  ])('rejects %s', (slug) => {
    expect(isValidTenantSlug(slug)).toBe(false);
  });
});
