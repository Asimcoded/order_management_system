import {
  Body,
  Controller,
  Get,
  HttpCode,
  Module,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  createUserSchema,
  setPinSchema,
  setRolesSchema,
  updateUserSchema,
  type CreateUserInput,
  type RoleAssignment,
  type UserDto,
} from '@brewops/shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { Access, RequirePermissions } from '../rbac/access.decorators';
import { UsersService } from './users.service';

const TEAM = ['platform.users.manage'] as const;

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Access({ tenant: ['users.view'], platform: TEAM })
  @Get()
  list(): Promise<UserDto[]> {
    return this.users.list();
  }

  @Access({ tenant: ['users.view'], platform: TEAM })
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<UserDto> {
    return this.users.get(id);
  }

  /** Adds a staff member with roles (per outlet); emails an invitation when an email is given. */
  @Access({ tenant: ['users.create'], platform: TEAM })
  @Post()
  create(@Body(new ZodValidationPipe(createUserSchema)) body: CreateUserInput): Promise<UserDto> {
    return this.users.create(body);
  }

  @Access({ tenant: ['users.update'], platform: TEAM })
  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateUserSchema))
    body: { name?: string; email?: string | null; phone?: string | null },
  ): Promise<UserDto> {
    return this.users.update(id, body);
  }

  @Access({ tenant: ['users.update'], platform: TEAM })
  @Put(':id/roles')
  setRoles(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setRolesSchema)) body: { roles: RoleAssignment[] },
  ): Promise<UserDto> {
    return this.users.setRoles(id, body.roles);
  }

  @RequirePermissions('users.update')
  @Put(':id/pin')
  @HttpCode(204)
  setPin(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(setPinSchema)) body: { pin: string },
  ): Promise<void> {
    return this.users.setPin(id, body.pin);
  }

  @RequirePermissions('users.update')
  @Post(':id/unlock-pin')
  @HttpCode(204)
  unlockPin(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.users.unlockPin(id);
  }

  @Access({ tenant: ['users.deactivate'], platform: TEAM })
  @Post(':id/deactivate')
  @HttpCode(200)
  deactivate(@Param('id', ParseUUIDPipe) id: string): Promise<UserDto> {
    return this.users.deactivate(id);
  }

  @Access({ tenant: ['users.deactivate'], platform: TEAM })
  @Post(':id/reactivate')
  @HttpCode(200)
  reactivate(@Param('id', ParseUUIDPipe) id: string): Promise<UserDto> {
    return this.users.reactivate(id);
  }

  @Access({ tenant: ['users.update'], platform: TEAM })
  @Post(':id/invite')
  @HttpCode(204)
  resendInvite(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.users.resendInvite(id);
  }
}

@Module({ controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
