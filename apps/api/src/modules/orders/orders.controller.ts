import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  cancelInvoiceSchema,
  cancelOrderSchema,
  createOrderSchema,
  orderListQuerySchema,
  refundOrderSchema,
  settleOrderSchema,
  transitionSchema,
  type CreateOrderInput,
  type InvoiceDto,
  type OrderDto,
  type OrderListQuery,
  type OrderStatus,
  type OrderTicketDto,
  type RefundOrderInput,
  type SettleOrderInput,
} from '@brewops/shared';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { InvoicesService } from '../billing/invoices.service';
import { Authenticated, RequirePermissions } from '../rbac/access.decorators';
import { OrdersService } from './orders.service';

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,100}$/;

/** Orders API (TASKS P3-04). Prices are always worked out here; client prices are ignored. */
@ApiTags('orders')
@Controller('orders')
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly invoices: InvoicesService,
  ) {}

  /** Send an Idempotency-Key header: retrying with the same key never makes a second order. */
  @RequirePermissions('orders.create')
  @Post()
  create(
    @Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderInput,
    @Headers('idempotency-key') key?: string,
  ): Promise<OrderDto> {
    if (key !== undefined && !IDEMPOTENCY_KEY.test(key)) {
      throw new BadRequestException('Idempotency-Key must be 8–100 letters, digits, - or _');
    }
    return this.orders.create(body, key);
  }

  @RequirePermissions('orders.view')
  @Get()
  list(
    @Query(new ZodValidationPipe(orderListQuerySchema)) query: OrderListQuery,
  ): Promise<OrderTicketDto[]> {
    return this.orders.list(query);
  }

  /** Kitchen display: open tickets, oldest first (kitchen staff don't need the full order list) */
  @RequirePermissions('kitchen.view')
  @Get('kitchen')
  kitchen(): Promise<OrderTicketDto[]> {
    return this.orders.kitchenTickets();
  }

  @RequirePermissions('orders.view')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<OrderDto> {
    return this.orders.get(id);
  }

  /** Next stage. Each move has its own permission (kitchen.update_status for kitchen moves). */
  @Authenticated()
  @Post(':id/transition')
  @HttpCode(200)
  transition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(transitionSchema)) body: { to: OrderStatus },
  ): Promise<OrderDto> {
    return this.orders.transition(id, body.to);
  }

  @RequirePermissions('orders.cancel')
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(cancelOrderSchema)) body: { reason: string },
  ): Promise<OrderDto> {
    return this.orders.cancel(id, body.reason);
  }

  /** New website and table orders; accepting is the ordinary transition to ACCEPTED. */
  @RequirePermissions('orders.accept_online')
  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(cancelOrderSchema)) body: { reason: string },
  ): Promise<OrderDto> {
    return this.orders.reject(id, body.reason);
  }

  /** Takes the "Check" mark off after a manager looked at it. */
  @RequirePermissions('orders.refund')
  @Post(':id/checked')
  @HttpCode(200)
  checked(@Param('id', ParseUUIDPipe) id: string): Promise<OrderDto> {
    return this.orders.clearFlag(id);
  }

  /** Pay a pay-later bill (cash / UPI / card, split allowed). */
  @RequirePermissions('orders.create')
  @Post(':id/settle')
  @HttpCode(200)
  settle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(settleOrderSchema)) body: SettleOrderInput,
  ): Promise<OrderDto> {
    return this.orders.settle(id, body);
  }

  @RequirePermissions('orders.refund')
  @Post(':id/refund')
  @HttpCode(200)
  refund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(refundOrderSchema)) body: RefundOrderInput,
  ): Promise<OrderDto> {
    return this.orders.refund(id, body);
  }

  @RequirePermissions('orders.view')
  @Get(':id/invoice')
  invoice(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceDto> {
    return this.invoices.forOrder(id);
  }
}

/** GST invoices (TASKS P3-08). Issued automatically when an order is paid. */
@ApiTags('invoices')
@Controller('invoices')
export class InvoicesController {
  constructor(
    private readonly invoices: InvoicesService,
    private readonly orders: OrdersService,
  ) {}

  @RequirePermissions('orders.view')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceDto> {
    return this.invoices.get(id);
  }

  /** Counts a print; copies after the first are marked DUPLICATE. */
  @RequirePermissions('orders.view')
  @Post(':id/print')
  @HttpCode(200)
  print(@Param('id', ParseUUIDPipe) id: string): Promise<InvoiceDto> {
    return this.invoices.print(id);
  }

  /** Issued invoices never change (TC-INV-08): always 409. */
  @RequirePermissions('orders.view')
  @Patch(':id')
  edit(@Param('id', ParseUUIDPipe) _id: string): never {
    return this.invoices.refuseEdit();
  }

  /** Cancels the invoice by cancelling its (still open) order; the number stays used. */
  @RequirePermissions('orders.cancel')
  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(cancelInvoiceSchema)) body: { reason: string },
  ): Promise<InvoiceDto> {
    const invoice = await this.invoices.get(id);
    await this.orders.cancel(invoice.orderId, body.reason);
    return this.invoices.get(id);
  }
}
