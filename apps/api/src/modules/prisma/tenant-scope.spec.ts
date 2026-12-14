import { TenantScopeViolationError, scopeArgs } from './tenant-scope';

const T = 'tenant-a';

describe('scopeArgs', () => {
  it.each([
    'findMany',
    'findFirst',
    'findUnique',
    'count',
    'update',
    'updateMany',
    'delete',
    'deleteMany',
  ])('%s adds tenantId to where', (operation) => {
    expect(scopeArgs(operation, { where: { id: '1' } }, T)).toEqual({
      where: { id: '1', tenantId: T },
    });
  });

  it('adds where when none was given', () => {
    expect(scopeArgs('findMany', undefined, T)).toEqual({ where: { tenantId: T } });
  });

  it('overrides a different tenantId in where', () => {
    expect(scopeArgs('findMany', { where: { tenantId: 'tenant-b' } }, T)).toEqual({
      where: { tenantId: T },
    });
  });

  it('sets tenantId on create and createMany, overriding any other value', () => {
    expect(scopeArgs('create', { data: { name: 'x', tenantId: 'tenant-b' } }, T)).toEqual({
      data: { name: 'x', tenantId: T },
    });
    expect(scopeArgs('createMany', { data: [{ name: 'a' }, { name: 'b' }] }, T)).toEqual({
      data: [
        { name: 'a', tenantId: T },
        { name: 'b', tenantId: T },
      ],
    });
  });

  it('scopes upsert where and create', () => {
    expect(
      scopeArgs('upsert', { where: { id: '1' }, create: { name: 'x' }, update: { name: 'y' } }, T),
    ).toEqual({
      where: { id: '1', tenantId: T },
      create: { name: 'x', tenantId: T },
      update: { name: 'y' },
    });
  });

  it('refuses relation-style tenant connect', () => {
    expect(() => scopeArgs('create', { data: { tenant: { connect: { id: 'x' } } } }, T)).toThrow(
      TenantScopeViolationError,
    );
  });

  it('refuses unknown operations instead of silently skipping the filter', () => {
    expect(() => scopeArgs('findRaw', {}, T)).toThrow(TenantScopeViolationError);
  });

  it('does not mutate the input', () => {
    const input = { where: { id: '1' } };
    scopeArgs('findMany', input, T);
    expect(input).toEqual({ where: { id: '1' } });
  });
});
