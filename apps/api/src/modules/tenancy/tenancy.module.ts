import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { TenancyController } from './tenancy.controller';
import { TenantContextMiddleware } from './tenant-context.middleware';

@Module({
  controllers: [TenancyController],
  providers: [TenantContextMiddleware],
})
export class TenancyModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(TenantContextMiddleware)
      // Health is called by Docker/uptime monitors on any hostname (e.g. localhost), never café data.
      .exclude({ path: 'health', method: RequestMethod.GET, version: '1' })
      .forRoutes('{*splat}');
  }
}
