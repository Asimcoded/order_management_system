import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { auditQuerySchema, type AuditLogDto, type Paginated } from '@brewops/shared';
import type { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Access } from '../rbac/access.decorators';
import { AuditService } from './audit.service';

@ApiTags('audit')
@Controller('audit')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Who changed what. Café users see their café; platform users see platform-level actions. */
  @Access({ tenant: ['audit.view'], platform: ['platform.tenants.view'] })
  @Get()
  list(
    @Query(new ZodValidationPipe(auditQuerySchema)) query: z.infer<typeof auditQuerySchema>,
  ): Promise<Paginated<AuditLogDto>> {
    return this.audit.list(query);
  }
}

@Module({ controllers: [AuditController] })
export class AuditModule {}
