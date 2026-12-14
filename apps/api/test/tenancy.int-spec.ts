import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { requestContext, type RequestContext } from '../src/common/context/request-context';
import { PrismaService } from '../src/modules/prisma/prisma.service';
import { TenantContextMissingError } from '../src/modules/prisma/tenant-scope';
import { createTestApp } from './utils/app';
import {
  appPool,
  closePools,
  createOutlet,
  createPlan,
  createTenant,
  resetDatabase,
} from './utils/db';

describe('Tenant isolation', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let tenantA: string;
  let tenantB: string;
  let outletA: string;
  let outletB: string;

  // Prisma queries are lazy: they start when awaited, so the await must happen INSIDE the context.
  const as =
    (tenantId: string) =>
    <T>(fn: () => PromiseLike<T>): Promise<T> => {
      const ctx: RequestContext = {
        requestId: 'test',
        hostKind: 'tenant',
        tenantId,
        isPlatform: false,
      };
      return requestContext.run(ctx, async () => await fn());
    };

  beforeAll(async () => {
    await resetDatabase();
    const plan = await createPlan();
    tenantA = await createTenant('cafe-a', plan);
    tenantB = await createTenant('cafe-b', plan);
    await createTenant('closed-cafe', plan, 'SUSPENDED');
    outletA = await createOutlet(tenantA, 'A Main', 'AM1');
    outletB = await createOutlet(tenantB, 'B Main', 'BM1');
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
    await closePools();
  });

  describe('hostname → café (TC-TEN-01/02)', () => {
    const server = () => app.getHttpServer();

    it('serves the café from its subdomain', async () => {
      const res = await request(server()).get('/api/v1/tenant').set('Host', 'cafe-a.brewops.test');
      expect(res.status).toBe(200);
      expect(res.body.slug).toBe('cafe-a');
      expect(res.body.outlets.map((o: { name: string }) => o.name)).toEqual(['A Main']);
    });

    it('returns 404 for an unknown café', async () => {
      await request(server()).get('/api/v1/tenant').set('Host', 'nope.brewops.test').expect(404);
    });

    it('returns 404 for hosts outside the platform domain', async () => {
      await request(server()).get('/api/v1/tenant').set('Host', 'evil.example.com').expect(404);
    });

    it('returns 403 for a suspended café', async () => {
      const res = await request(server())
        .get('/api/v1/tenant')
        .set('Host', 'closed-cafe.brewops.test');
      expect(res.status).toBe(403);
    });

    it('accepts the X-Tenant header outside production (dev tooling)', async () => {
      const res = await request(server())
        .get('/api/v1/tenant')
        .set('Host', 'brewops.test')
        .set('X-Tenant', 'cafe-b');
      expect(res.body.slug).toBe('cafe-b');
    });

    it('ignores X-Tenant on a café host: the hostname always wins', async () => {
      const res = await request(server())
        .get('/api/v1/tenant')
        .set('Host', 'cafe-a.brewops.test')
        .set('X-Tenant', 'cafe-b');
      expect(res.body.slug).toBe('cafe-a');
    });
  });

  describe('application layer (TC-TEN-03)', () => {
    it('refuses tenant-table queries with no café in context', async () => {
      await expect(prisma.db.outlet.findMany()).rejects.toBeInstanceOf(TenantContextMissingError);
    });

    it('still allows non-tenant tables without context (e.g. the tenant registry)', async () => {
      await expect(prisma.db.tenant.count()).resolves.toBe(3);
    });

    it('returns only the current café’s rows', async () => {
      const rows = (await as(tenantA)(() => prisma.db.outlet.findMany())) as { id: string }[];
      expect(rows.map((r) => r.id)).toEqual([outletA]);
    });

    it('cannot read another café’s row by id', async () => {
      const row = await as(tenantA)(() => prisma.db.outlet.findUnique({ where: { id: outletB } }));
      expect(row).toBeNull();
    });

    it('cannot update or delete another café’s row', async () => {
      await expect(
        as(tenantA)(() =>
          prisma.db.outlet.update({ where: { id: outletB }, data: { name: 'hacked' } }),
        ),
      ).rejects.toThrow();
      const count = await as(tenantA)(() =>
        prisma.db.outlet.deleteMany({ where: { id: outletB } }),
      );
      expect(count).toEqual({ count: 0 });
    });

    it('forces the current café on create, even if another tenantId is passed', async () => {
      const created = (await as(tenantA)(() =>
        prisma.db.taxClass.create({
          data: { tenantId: tenantB, name: 'GST 5%', rateBp: 500, sacHsnCode: '996331' },
        }),
      )) as { tenantId: string };
      expect(created.tenantId).toBe(tenantA);
    });

    it('applies café scope and RLS inside interactive transactions', async () => {
      const names = await as(tenantB)(() =>
        prisma.transaction(async (tx) => {
          const outlets = await tx.outlet.findMany();
          const [raw] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM outlets`;
          return { outlets: outlets.map((o) => o.name), rawCount: Number(raw!.n) };
        }),
      );
      expect(names).toEqual({ outlets: ['B Main'], rawCount: 1 });
    });
  });

  describe('database layer — Row-Level Security (TC-TEN-04)', () => {
    async function rawAsApp<T>(tenantId: string | null, sql: string): Promise<T[]> {
      const client = await appPool.connect();
      try {
        await client.query('BEGIN');
        if (tenantId)
          await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
        const { rows } = await client.query(sql);
        await client.query('COMMIT');
        return rows as T[];
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }

    it('a raw unfiltered query sees only the café set for the transaction', async () => {
      const rows = await rawAsApp<{ id: string }>(tenantA, 'SELECT id FROM outlets');
      expect(rows.map((r) => r.id)).toEqual([outletA]);
    });

    it('with no café set, tenant tables are empty', async () => {
      const rows = await rawAsApp(null, 'SELECT id FROM outlets');
      expect(rows).toHaveLength(0);
    });

    it('rejects writing a row for another café', async () => {
      await expect(
        rawAsApp(
          tenantA,
          `INSERT INTO tax_classes (id, tenant_id, name, rate_bp, sac_hsn_code, updated_at)
           VALUES (gen_random_uuid(), '${tenantB}', 'sneaky', 500, '996331', now())`,
        ),
      ).rejects.toThrow(/row-level security/);
    });

    it('the app role cannot rewrite the audit log', async () => {
      await expect(rawAsApp(tenantA, 'DELETE FROM audit_logs')).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});
