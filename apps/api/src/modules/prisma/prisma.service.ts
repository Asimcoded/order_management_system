import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../../generated/prisma/client';
import { requestContext, type RequestContext } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import { TENANT_MODELS } from './tenant-models';
import { TenantContextMissingError, scopeArgs } from './tenant-scope';

/** Applies the café / platform settings that Row-Level Security reads, for the current transaction. */
function setRlsSettings(
  client: { $executeRaw: PrismaClient['$executeRaw'] },
  ctx?: RequestContext,
) {
  const tenantId = ctx?.tenantId ?? '';
  const platform = ctx?.isPlatform ? 'on' : 'off';
  return client.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true), set_config('app.is_platform', ${platform}, true)`;
}

export function createPrismaClient(databaseUrl: string) {
  const base = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });

  const extended = base.$extends(
    Prisma.defineExtension((client) =>
      client.$extends({
        name: 'tenant-scope',
        query: {
          $allModels: {
            async $allOperations({ model, operation, args, query }) {
              const ctx = requestContext.get();
              const isTenantModel = TENANT_MODELS.has(model);

              if (!isTenantModel) {
                return query(args);
              }

              // Layer 1 (application): force the café filter, unless an authenticated platform admin.
              if (!ctx || (!ctx.isPlatform && !ctx.tenantId)) {
                throw new TenantContextMissingError(model, operation);
              }
              const scoped = ctx.isPlatform
                ? args
                : (scopeArgs(
                    operation,
                    args as Record<string, unknown>,
                    ctx.tenantId!,
                  ) as typeof args);

              // Layer 2 (database): run inside a transaction with the RLS settings applied.
              if (ctx.inTransaction) {
                return query(scoped);
              }
              const [, result] = await client.$transaction([
                setRlsSettings(client, ctx),
                query(scoped) as Prisma.PrismaPromise<unknown>,
              ]);
              return result;
            },
          },
        },
      }),
    ),
  );

  return { base, extended };
}

export type ExtendedPrismaClient = ReturnType<typeof createPrismaClient>['extended'];
/** The client handed to PrismaService.transaction() callbacks. */
export type TransactionClient = Omit<
  ExtendedPrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'
>;

@Injectable()
export class PrismaService implements OnModuleDestroy {
  private readonly base: PrismaClient;
  /** Use this for all data access. Tenant-scoped automatically. */
  readonly db: ExtendedPrismaClient;

  constructor(@Inject(ENV) env: Env) {
    const { base, extended } = createPrismaClient(env.DATABASE_URL);
    this.base = base;
    this.db = extended;
  }

  /**
   * Interactive transaction with the café's RLS settings applied once at the start.
   * Always use this instead of db.$transaction(async tx => ...) so RLS sees the right café.
   */
  async transaction<T>(
    fn: (tx: TransactionClient) => Promise<T>,
    options?: {
      timeout?: number;
      maxWait?: number;
      isolationLevel?: Prisma.TransactionIsolationLevel;
    },
  ): Promise<T> {
    const ctx = requestContext.get();
    return this.db.$transaction(async (tx) => {
      await setRlsSettings(tx, ctx);
      const inner: RequestContext = {
        requestId: ctx?.requestId ?? 'internal',
        hostKind: ctx?.hostKind ?? 'root',
        isPlatform: ctx?.isPlatform ?? false,
        ...ctx,
        inTransaction: true,
      };
      return requestContext.run(inner, () => fn(tx as TransactionClient));
    }, options);
  }

  async onModuleDestroy(): Promise<void> {
    await this.base.$disconnect();
  }
}
