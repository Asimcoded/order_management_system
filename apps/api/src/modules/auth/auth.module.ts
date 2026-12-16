import { Module } from '@nestjs/common';
import { DevicesController } from '../devices/devices.controller';
import { AuthController } from './auth.controller';

@Module({ controllers: [AuthController, DevicesController] })
export class AuthModule {}
