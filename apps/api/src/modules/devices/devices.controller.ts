import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { registerDeviceSchema, type PosDeviceDto } from '@brewops/shared';
import type { Response } from 'express';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ENV, type Env } from '../../config/env';
import { setDeviceCookie } from '../auth/cookies';
import { RequirePermissions } from '../rbac/access.decorators';
import { DevicesService } from './devices.service';

@ApiTags('devices')
@Controller('devices')
export class DevicesController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly devices: DevicesService,
  ) {}

  @RequirePermissions('devices.manage')
  @Get()
  list(): Promise<PosDeviceDto[]> {
    return this.devices.list();
  }

  /** Registers the browser making this request as a POS for an outlet. */
  @RequirePermissions('devices.manage')
  @Post()
  async register(
    @Body(new ZodValidationPipe(registerDeviceSchema)) body: { outletId: string; name: string },
    @Res({ passthrough: true }) res: Response,
  ): Promise<PosDeviceDto> {
    const { device, token } = await this.devices.register(body);
    setDeviceCookie(res, token, this.env.COOKIE_SECURE);
    return device;
  }

  /** Removes a device; its PIN sessions end immediately. */
  @RequirePermissions('devices.manage')
  @Delete(':id')
  @HttpCode(204)
  revoke(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.devices.revoke(id);
  }
}
