import { Inject, Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PERMISSION_CATALOG, type PermissionCatalogEntry } from '@brewops/shared';
import { runAsPlatform } from '../../common/context/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { syncPermissionCatalog, type CatalogSyncDb, type CatalogSyncResult } from './catalog-sync';
import { PermissionResolverService } from './permission-resolver.service';

/** Syncs the code permission catalog into the database on every start (TASKS P1-02). */
@Injectable()
export class PermissionCatalogService implements OnApplicationBootstrap {
  private readonly logger = new Logger('PermissionCatalog');

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly resolver: PermissionResolverService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // Tests call sync() themselves after resetting the database.
    if (this.env.NODE_ENV === 'test') return;
    const result = await this.sync();
    this.logger.log(
      `Permission catalog synced: ${result.synced} permissions, ${result.deactivated} deactivated`,
    );
  }

  sync(
    catalog: readonly PermissionCatalogEntry[] = PERMISSION_CATALOG,
  ): Promise<CatalogSyncResult> {
    return runAsPlatform(async () => {
      const result = await this.prisma.transaction((tx) =>
        syncPermissionCatalog(tx as unknown as CatalogSyncDb, catalog),
      );
      await this.resolver.invalidateAll();
      return result;
    });
  }
}
