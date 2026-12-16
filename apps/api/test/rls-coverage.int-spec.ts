import { TENANT_MODELS } from '../src/modules/prisma/tenant-models';
import { closePools, ownerPool } from './utils/db';

/**
 * Guards the two-layer café separation for every table added later:
 * a table with a tenant_id column must have Row-Level Security with the tenant_isolation policy,
 * and the number of such tables must match the models the Prisma extension scopes.
 */
describe('Row-Level Security coverage', () => {
  afterAll(closePools);

  it('every table with a tenant_id column has RLS and the tenant_isolation policy', async () => {
    const { rows } = await ownerPool.query<{ table: string; rls: boolean; policy: string | null }>(`
      SELECT c.relname AS table, c.relrowsecurity AS rls, p.polname AS policy
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      LEFT JOIN pg_policy p ON p.polrelid = c.oid AND p.polname = 'tenant_isolation'
      WHERE c.relkind = 'r' AND c.relname <> 'tenants'`);
    const unprotected = rows.filter((r) => !r.rls || !r.policy).map((r) => r.table);
    expect(unprotected).toEqual([]);
    expect(rows).toHaveLength(TENANT_MODELS.size);
  });
});
