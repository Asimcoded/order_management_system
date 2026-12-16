import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  roleSchema,
  updateRoleSchema,
  type PermissionDto,
  type RoleDto,
  type RoleInput,
} from '@brewops/shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Access } from './access.decorators';
import { RolesService } from './roles.service';

const VIEW = { tenant: ['roles.view'], platform: ['platform.users.manage'] } as const;
const MANAGE = { tenant: ['roles.manage'], platform: ['platform.users.manage'] } as const;

@ApiTags('roles')
@Controller()
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  /** Permissions available for roles here (café: limited to the plan). */
  @Access(VIEW)
  @Get('permissions')
  permissions(): Promise<PermissionDto[]> {
    return this.roles.assignablePermissions();
  }

  @Access(VIEW)
  @Get('roles')
  list(): Promise<RoleDto[]> {
    return this.roles.list();
  }

  @Access(VIEW)
  @Get('roles/:id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<RoleDto> {
    return this.roles.get(id);
  }

  @Access(MANAGE)
  @Post('roles')
  create(@Body(new ZodValidationPipe(roleSchema)) body: RoleInput): Promise<RoleDto> {
    return this.roles.create(body);
  }

  @Access(MANAGE)
  @Patch('roles/:id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateRoleSchema)) body: Partial<RoleInput>,
  ): Promise<RoleDto> {
    return this.roles.update(id, body);
  }

  @Access(MANAGE)
  @Delete('roles/:id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.roles.remove(id);
  }
}

@Module({ controllers: [RolesController], providers: [RolesService] })
export class RbacModule {}
