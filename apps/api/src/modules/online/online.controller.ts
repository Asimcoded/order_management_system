import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  customerUpdateSchema,
  otpSendSchema,
  otpVerifySchema,
  publicOrderSchema,
  publicQuoteSchema,
  verifyPaymentSchema,
  type CheckoutDto,
  type CustomerDto,
  type CustomerOrderDto,
  type CustomerUpdateInput,
  type OrderStatus,
  type OtpVerifyInput,
  type PublicOrderDto,
  type PublicOrderInput,
  type PublicQuoteDto,
  type PublicQuoteInput,
  type VerifyPaymentInput,
} from '@brewops/shared';
import type { CookieOptions, Request, Response } from 'express';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ENV, type Env } from '../../config/env';
import type { Customer } from '../../generated/prisma/client';
import { readCookie } from '../auth/cookies';
import { Public } from '../rbac/access.decorators';
import { CustomersService } from './customers.service';
import { OnlineOrdersService } from './online-orders.service';

/** Customer sign-in: httpOnly, only this café's address, only sent to the public API */
export const CUSTOMER_COOKIE = 'brewops_customer';
const KEY = /^[A-Za-z0-9_-]{16,80}$/;

/** What the café's website uses. No staff sign-in; the café comes from the hostname. */
@ApiTags('public')
@Public()
@Controller('public')
export class OnlineController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly orders: OnlineOrdersService,
    private readonly customers: CustomersService,
  ) {}

  @Post('quote')
  @HttpCode(200)
  quote(
    @Body(new ZodValidationPipe(publicQuoteSchema)) body: PublicQuoteInput,
  ): Promise<PublicQuoteDto> {
    requireCafe();
    return this.orders.quote(body);
  }

  @Post('orders')
  async create(
    @Body(new ZodValidationPipe(publicOrderSchema)) body: PublicOrderInput,
    @Req() req: Request,
    @Headers('idempotency-key') key?: string,
  ): Promise<PublicOrderDto> {
    requireCafe();
    if (!key || !KEY.test(key)) throw new BadRequestException('Send an Idempotency-Key header');
    return this.orders.create(body, key, await this.current(req));
  }

  @Post('orders/:token/checkout')
  @HttpCode(200)
  checkout(@Param('token') token: string): Promise<CheckoutDto> {
    requireCafe();
    return this.orders.checkout(token);
  }

  @Post('orders/:token/verify')
  @HttpCode(200)
  verify(
    @Param('token') token: string,
    @Body(new ZodValidationPipe(verifyPaymentSchema)) body: VerifyPaymentInput,
  ): Promise<{ status: OrderStatus }> {
    requireCafe();
    return this.orders.verify(token, body);
  }

  // --- Customer account ---

  @Post('customer/otp')
  @HttpCode(204)
  async sendOtp(
    @Body(new ZodValidationPipe(otpSendSchema)) body: { phone: string },
  ): Promise<void> {
    requireCafe();
    await this.customers.sendOtp(body.phone);
  }

  @Post('customer/sign-in')
  @HttpCode(200)
  async signIn(
    @Body(new ZodValidationPipe(otpVerifySchema)) body: OtpVerifyInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CustomerDto> {
    requireCafe();
    const { customer, token, expiresAt } = await this.customers.verifyOtp(body);
    res.cookie(CUSTOMER_COOKIE, token, { ...this.cookie(), expires: expiresAt });
    return customer;
  }

  @Post('customer/sign-out')
  @HttpCode(204)
  async signOut(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    requireCafe();
    await this.customers.signOut(readCookie(req, CUSTOMER_COOKIE));
    res.clearCookie(CUSTOMER_COOKIE, this.cookie());
  }

  /** `customer` is null when nobody is signed in: normal for guests, so not an error */
  @Get('customer')
  async me(@Req() req: Request): Promise<{ customer: CustomerDto | null }> {
    requireCafe();
    const customer = await this.current(req);
    return { customer: customer && this.customers.toDto(customer) };
  }

  @Patch('customer')
  async update(
    @Req() req: Request,
    @Body(new ZodValidationPipe(customerUpdateSchema)) body: CustomerUpdateInput,
  ): Promise<CustomerDto> {
    return this.customers.update(await this.require(req), body);
  }

  @Get('customer/orders')
  async history(@Req() req: Request): Promise<CustomerOrderDto[]> {
    return this.customers.orders(await this.require(req));
  }

  @Get('customer/export')
  async export(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<object> {
    const data = await this.customers.export(await this.require(req));
    res.setHeader('Content-Disposition', 'attachment; filename="my-data.json"');
    return data;
  }

  @Delete('customer')
  @HttpCode(204)
  async remove(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.customers.remove(await this.require(req));
    res.clearCookie(CUSTOMER_COOKIE, this.cookie());
  }

  private current(req: Request): Promise<Customer | null> {
    return this.customers.bySession(readCookie(req, CUSTOMER_COOKIE));
  }

  private async require(req: Request): Promise<Customer> {
    requireCafe();
    const customer = await this.current(req);
    if (!customer) throw new UnauthorizedException('Please sign in');
    return customer;
  }

  private cookie(): CookieOptions {
    return {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'strict',
      path: '/api/v1/public',
    };
  }
}

function requireCafe(): void {
  if (!requestContext.require().tenantId) throw new NotFoundException('Unknown café');
}
