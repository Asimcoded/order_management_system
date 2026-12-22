import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UnauthorizedException,
  type RawBodyRequest,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  gatewayConfigSchema,
  paymentRequestSchema,
  type GatewayConfigDto,
  type GatewayConfigInput,
  type OrderDto,
  type PaymentRequestDto,
  type PaymentRequestInput,
} from '@brewops/shared';
import type { Request } from 'express';
import { requestContext } from '../../common/context/request-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { PlanFeatureRequired, Public, RequirePermissions } from '../rbac/access.decorators';
import { GatewayService } from './gateway.service';
import { PaymentsService } from './payments.service';

@ApiTags('payments')
@Controller()
export class PaymentsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly gateway: GatewayService,
  ) {}

  @RequirePermissions('settings.payment_gateway')
  @Get('settings/payment-gateway')
  settings(): Promise<GatewayConfigDto> {
    return this.gateway.settings();
  }

  /** Secrets go in and never come out again. */
  @RequirePermissions('settings.payment_gateway')
  @PlanFeatureRequired('online_ordering')
  @Put('settings/payment-gateway')
  save(
    @Body(new ZodValidationPipe(gatewayConfigSchema)) body: GatewayConfigInput,
  ): Promise<GatewayConfigDto> {
    return this.gateway.save(body);
  }

  @RequirePermissions('settings.payment_gateway')
  @Post('settings/payment-gateway/test')
  @HttpCode(200)
  test(): Promise<GatewayConfigDto> {
    return this.gateway.test();
  }

  /** A UPI QR or payment link for an unpaid order (needs an open shift on this register) */
  @RequirePermissions('payments.collect_online')
  @Post('orders/:id/payment-request')
  request(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(paymentRequestSchema)) body: PaymentRequestInput,
  ): Promise<PaymentRequestDto> {
    return this.payments.requestAtCounter(id, body);
  }

  @RequirePermissions('payments.collect_online')
  @Post('orders/:id/payment-check')
  @HttpCode(200)
  check(@Param('id', ParseUUIDPipe) id: string): Promise<OrderDto> {
    return this.payments.check(id);
  }

  /** Called by Razorpay. The café is in the address; its own webhook secret must have signed it. */
  @Public()
  @Post('webhooks/razorpay/:tenantId')
  @HttpCode(200)
  async webhook(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ): Promise<{ ok: true }> {
    if (!req.rawBody) throw new BadRequestException('Empty body');
    const host = requestContext.get()?.tenantId;
    const ours = !host || host === tenantId;
    if (
      !ours ||
      !signature ||
      !(await this.payments.webhook(tenantId, req.rawBody, signature, eventId?.slice(0, 100)))
    ) {
      throw new UnauthorizedException('Invalid signature');
    }
    return { ok: true };
  }
}
