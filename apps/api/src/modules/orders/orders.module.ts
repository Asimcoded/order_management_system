import { Module } from '@nestjs/common';
import { SecretBox } from '../../common/security/secret-box';
import { InvoicesService } from '../billing/invoices.service';
import { InventoryModule } from '../inventory/inventory.module';
import { MenuModule } from '../menu/menu.module';
import { CustomersService } from '../online/customers.service';
import { OnlineController } from '../online/online.controller';
import { OnlineOrdersService } from '../online/online-orders.service';
import { GatewayService } from '../payments/gateway.service';
import { PaymentsController } from '../payments/payments.controller';
import { PaymentsService } from '../payments/payments.service';
import { PosController } from '../pos/pos.controller';
import { PosService } from '../pos/pos.service';
import { ShiftsService } from '../pos/shifts.service';
import { TrackerController } from '../tracker/tracker.controller';
import { TrackerService } from '../tracker/tracker.service';
import { InvoicesController, OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';

/**
 * Orders, POS shifts and GST invoices (Phase 3); order tracker and pickup (Phase 4); online
 * ordering, customers and gateway payments (Phase 5). */
@Module({
  imports: [MenuModule, InventoryModule],
  controllers: [
    OrdersController,
    InvoicesController,
    PosController,
    TrackerController,
    PaymentsController,
    OnlineController,
  ],
  providers: [
    OrdersService,
    InvoicesService,
    ShiftsService,
    PosService,
    TrackerService,
    SecretBox,
    GatewayService,
    PaymentsService,
    OnlineOrdersService,
    CustomersService,
  ],
  exports: [OrdersService, InvoicesService],
})
export class OrdersModule {}
