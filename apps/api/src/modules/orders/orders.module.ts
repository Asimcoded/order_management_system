import { Module } from '@nestjs/common';
import { InvoicesService } from '../billing/invoices.service';
import { MenuModule } from '../menu/menu.module';
import { PosController } from '../pos/pos.controller';
import { PosService } from '../pos/pos.service';
import { ShiftsService } from '../pos/shifts.service';
import { TrackerController } from '../tracker/tracker.controller';
import { TrackerService } from '../tracker/tracker.service';
import { InvoicesController, OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

/** Orders, POS shifts and GST invoices (Phase 3); order tracker and pickup (Phase 4). */
@Module({
  imports: [MenuModule],
  controllers: [OrdersController, InvoicesController, PosController, TrackerController],
  providers: [OrdersService, InvoicesService, ShiftsService, PosService, TrackerService],
  exports: [OrdersService, InvoicesService],
})
export class OrdersModule {}
