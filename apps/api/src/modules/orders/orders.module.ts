import { Module } from '@nestjs/common';
import { InvoicesService } from '../billing/invoices.service';
import { MenuModule } from '../menu/menu.module';
import { PosController } from '../pos/pos.controller';
import { PosService } from '../pos/pos.service';
import { ShiftsService } from '../pos/shifts.service';
import { InvoicesController, OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

/** Orders, POS shifts and GST invoices (Phase 3). */
@Module({
  imports: [MenuModule],
  controllers: [OrdersController, InvoicesController, PosController],
  providers: [OrdersService, InvoicesService, ShiftsService, PosService],
  exports: [OrdersService, InvoicesService],
})
export class OrdersModule {}
