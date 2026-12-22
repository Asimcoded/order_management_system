import { BadRequestException, Injectable } from '@nestjs/common';
import { docTypeFor, financialYearLabel, type PosConfigDto } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { sellerOf } from '../billing/invoices.service';
import { PublicMenuService } from '../menu/public-menu.service';
import { OrdersService } from '../orders/orders.service';
import { GatewayService } from '../payments/gateway.service';
import { PrismaService } from '../prisma/prisma.service';
import { ShiftsService } from './shifts.service';

@Injectable()
export class PosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly shifts: ShiftsService,
    private readonly orders: OrdersService,
    private readonly menu: PublicMenuService,
    private readonly gateway: GatewayService,
  ) {}

  async config(): Promise<PosConfigDto> {
    const ctx = requestContext.require();
    const outletId = ctx.lockedOutletId ?? ctx.outletId;
    if (!outletId) throw new BadRequestException('Choose an outlet (X-Outlet-Id)');
    const db = this.prisma.db;
    const outlet = await db.outlet.findFirstOrThrow({ where: { id: outletId } });
    const device = ctx.deviceId
      ? await db.posDevice.findFirst({
          where: { id: ctx.deviceId },
          select: { id: true, name: true, code: true },
        })
      : null;
    const now = new Date();
    const [
      shift,
      tables,
      discount,
      approvers,
      items,
      defaultTax,
      menu,
      lastOffline,
      onlinePayments,
    ] = await Promise.all([
      this.shifts.currentDto(),
      db.diningTable.findMany({
        where: { outletId, isActive: true },
        select: { id: true, name: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.orders.discountLimit(ctx.userId!, outletId),
      this.orders.approvers(outletId),
      db.menuItem.findMany({
        where: { archivedAt: null },
        select: { id: true, taxClass: { select: { rateBp: true, sacHsnCode: true } } },
      }),
      db.taxClass.findFirst({ where: { isDefault: true, isActive: true } }),
      this.menu.forOutlet(outletId, 'POS'),
      device
        ? db.invoice.aggregate({
            where: { deviceId: device.id, offline: true, financialYear: financialYearLabel(now) },
            _max: { sequence: true },
          })
        : null,
      this.gateway.isActive(),
    ]);
    return {
      outlet: {
        id: outlet.id,
        name: outlet.name,
        legalName: outlet.legalName,
        pricesIncludeTax: outlet.pricesIncludeTax,
        registration: outlet.gstRegistrationType,
        docType: docTypeFor(outlet.gstRegistrationType),
        serviceChargeBp: outlet.serviceChargeEnabled ? outlet.serviceChargeBp : 0,
        serviceChargeTaxRateBp: defaultTax?.rateBp ?? 500,
        invoicePrefix: outlet.invoicePrefix,
      },
      seller: sellerOf(outlet),
      device,
      offlineSeries: device
        ? {
            series: `${outlet.invoicePrefix}${device.code}`,
            financialYear: financialYearLabel(now, 'compact'),
            lastNumber: lastOffline?._max.sequence ?? 0,
          }
        : null,
      shift,
      tables,
      discountLimitBp: discount.allowed ? discount.limitBp : 0,
      approvers,
      itemTax: Object.fromEntries(
        items.map((i) => [i.id, { rateBp: i.taxClass.rateBp, sacHsnCode: i.taxClass.sacHsnCode }]),
      ),
      menu,
      onlinePayments,
    };
  }
}
