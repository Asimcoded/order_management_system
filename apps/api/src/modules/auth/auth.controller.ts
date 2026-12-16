import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  forgotPasswordSchema,
  loginSchema,
  pinLoginSchema,
  setPasswordSchema,
  type AuthTokenDto,
  type LoginInput,
  type MeDto,
  type PinLoginInput,
  type PinUserDto,
  type SetPasswordInput,
} from '@brewops/shared';
import type { Request, Response } from 'express';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ENV, type Env } from '../../config/env';
import { DevicesService } from '../devices/devices.service';
import { Authenticated, Public } from '../rbac/access.decorators';
import { AuthService, type SignedIn } from './auth.service';
import {
  DEVICE_COOKIE,
  REFRESH_COOKIE,
  clearRefreshCookie,
  readCookie,
  setRefreshCookie,
} from './cookies';
import { currentRealm } from './realm';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly auth: AuthService,
    private readonly devices: DevicesService,
  ) {}

  /** Email + password. Returns an access token; the refresh token goes into an httpOnly cookie. */
  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenDto> {
    return this.issue(res, await this.auth.login(body.email, body.password));
  }

  /** New access token from the refresh cookie; the cookie is replaced (rotation). */
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenDto> {
    currentRealm();
    try {
      return this.issue(res, await this.auth.refresh(readCookie(req, REFRESH_COOKIE)));
    } catch (error) {
      clearRefreshCookie(res, this.env.COOKIE_SECURE);
      throw error;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    currentRealm();
    await this.auth.logout(readCookie(req, REFRESH_COOKIE));
    clearRefreshCookie(res, this.env.COOKIE_SECURE);
  }

  /** Signs the current user out on every device. */
  @Authenticated()
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logoutAll();
    clearRefreshCookie(res, this.env.COOKIE_SECURE);
  }

  /** The signed-in user, their outlets and effective permissions (for X-Outlet-Id). */
  @Authenticated()
  @Get('me')
  me(): Promise<MeDto> {
    return this.auth.me();
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(202)
  async forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) body: { email: string },
  ): Promise<{ ok: true }> {
    await this.auth.forgotPassword(body.email);
    return { ok: true };
  }

  /** Sets a password from a reset or invitation link. */
  @Public()
  @Post('set-password')
  @HttpCode(204)
  async setPassword(
    @Body(new ZodValidationPipe(setPasswordSchema)) body: SetPasswordInput,
  ): Promise<void> {
    await this.auth.setPassword(body.token, body.password);
  }

  // --- POS ---

  /** Whether this browser is a registered POS (and for which outlet). */
  @Public()
  @Get('device')
  async device(@Req() req: Request) {
    currentRealm();
    const device = await this.devices.requireByToken(readCookie(req, DEVICE_COOKIE));
    return { id: device.id, name: device.name, outlet: device.outlet };
  }

  /** Staff who can sign in with a PIN on this device. */
  @Public()
  @Get('pin-users')
  pinUsers(@Req() req: Request): Promise<PinUserDto[]> {
    return this.auth.pinUsers(readCookie(req, DEVICE_COOKIE));
  }

  @Public()
  @Post('pin-login')
  @HttpCode(200)
  async pinLogin(
    @Body(new ZodValidationPipe(pinLoginSchema)) body: PinLoginInput,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenDto> {
    const signedIn = await this.auth.pinLogin(
      readCookie(req, DEVICE_COOKIE),
      body.userId,
      body.pin,
    );
    return this.issue(res, signedIn);
  }

  private issue(res: Response, signedIn: SignedIn): AuthTokenDto {
    setRefreshCookie(
      res,
      signedIn.session.refreshToken,
      signedIn.session.expiresAt,
      this.env.COOKIE_SECURE,
    );
    return { accessToken: signedIn.accessToken, expiresIn: signedIn.expiresIn };
  }
}
