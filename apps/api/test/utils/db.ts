import { Pool } from 'pg';

/**
 * Test fixtures are written with the schema OWNER connection, which is not subject to RLS,
 * so tests can set up several cafés and then check what the app (RLS-restricted) can see.
 */
export const ownerPool = new Pool({ connectionString: process.env.TEST_MIGRATION_DATABASE_URL });

/** Pool connected as the RLS-restricted app role, for raw-SQL checks of the database layer. */
export const appPool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });

export async function resetDatabase(): Promise<void> {
  const { rows } = await ownerPool.query<{ tablename: string }>(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`,
  );
  if (rows.length) {
    const truncate = () =>
      ownerPool.query(
        `TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
    // The app's background jobs start with it and may be reading these tables at this moment
    await truncate().catch((error: { code?: string }) => {
      if (error.code !== '40P01') throw error; // deadlock_detected
      return truncate();
    });
  }
}

export async function createPlan(code = 'test-plan'): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO plans (id, code, name, updated_at) VALUES (gen_random_uuid(), $1, $1, now()) RETURNING id`,
    [code],
  );
  return rows[0]!.id;
}

export async function createTenant(
  slug: string,
  planId: string,
  status: 'ACTIVE' | 'TRIAL' | 'SUSPENDED' = 'ACTIVE',
): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO tenants (id, slug, name, plan_id, status, updated_at)
     VALUES (gen_random_uuid(), $1, $2, $3, $4, now()) RETURNING id`,
    [slug, `Café ${slug}`, planId, status],
  );
  return rows[0]!.id;
}

export async function createOutlet(
  tenantId: string,
  name: string,
  prefix: string,
): Promise<string> {
  const { rows } = await ownerPool.query<{ id: string }>(
    `INSERT INTO outlets (id, tenant_id, name, slug, legal_name, address_line1, city, state_code, pincode, invoice_prefix, updated_at)
     VALUES (gen_random_uuid(), $1, $2, lower($3), $2, 'Street 1', 'Bengaluru', '29', '560001', $3, now()) RETURNING id`,
    [tenantId, name, prefix],
  );
  return rows[0]!.id;
}

export async function closePools(): Promise<void> {
  await Promise.all([ownerPool.end(), appPool.end()]);
}
