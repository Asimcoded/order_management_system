import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  roundQuantity,
  unitFactor,
  weightedAverageCost,
  type PurchaseOrderDto,
  type PurchaseOrderInput,
  type ReceiveOrderInput,
  type StockInInput,
  type Unit,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { userNames } from '../orders/orders.mappers';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { InventoryService, currentOutlet, toSupplierDto } from './inventory.service';
import { StockService } from './stock.service';

const INCLUDE = {
  supplier: true,
  outlet: true,
  lines: { orderBy: { sortOrder: 'asc' }, include: { ingredient: { select: { name: true } } } },
} satisfies Prisma.PurchaseOrderInclude;
type Row = Prisma.PurchaseOrderGetPayload<{ include: typeof INCLUDE }>;

const CHANGED = 'This purchase order was just changed by someone else. Refresh and try again.';
export const poNumber = (n: number) => `PO-${String(n).padStart(4, '0')}`;

/** Purchase orders and buying without one (TASKS P6-07). */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly stock: StockService,
    private readonly audit: AuditService,
  ) {}

  async list(): Promise<PurchaseOrderDto[]> {
    const rows = await this.prisma.db.purchaseOrder.findMany({
      where: { outletId: currentOutlet() },
      include: INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return this.dtos(rows);
  }

  async get(id: string): Promise<PurchaseOrderDto> {
    return (await this.dtos([await this.find(id)]))[0]!;
  }

  async create(input: PurchaseOrderInput): Promise<PurchaseOrderDto> {
    const { tenantId, userId } = requestContext.require();
    const outletId = currentOutlet();
    const lines = await this.lines(input);
    const id = await this.prisma.transaction(async (tx) => {
      // One at a time per café, so numbers have no duplicates
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`po:${tenantId}`}))`;
      const last = await tx.purchaseOrder.aggregate({ _max: { number: true } });
      const order = await tx.purchaseOrder.create({
        data: {
          tenantId: tenantId!,
          outletId,
          supplierId: input.supplierId,
          number: (last._max.number ?? 0) + 1,
          notes: input.notes,
          createdById: userId ?? null,
          lines: { create: lines },
        },
      });
      await this.record(tx, 'purchase_order.create', order.id, { number: poNumber(order.number) });
      return order.id;
    });
    return this.get(id);
  }

  /** Only a draft can be edited: the supplier has seen a sent one. */
  async update(id: string, input: PurchaseOrderInput): Promise<PurchaseOrderDto> {
    const order = await this.find(id);
    if (order.status !== 'DRAFT') {
      throw new ConflictException(
        'Only a draft can be changed. Cancel this order and make a new one.',
      );
    }
    const lines = await this.lines(input);
    await this.prisma.transaction(async (tx) => {
      await this.step(tx, order, { supplierId: input.supplierId, notes: input.notes });
      await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
      await tx.purchaseOrderLine.createMany({
        data: lines.map((l) => ({ ...l, purchaseOrderId: id })),
      });
      await this.record(tx, 'purchase_order.update', id, input);
    });
    return this.get(id);
  }

  async markSent(id: string): Promise<PurchaseOrderDto> {
    const order = await this.find(id);
    if (order.status !== 'DRAFT') throw new ConflictException('This order was already sent');
    await this.prisma.transaction(async (tx) => {
      await this.step(tx, order, { status: 'SENT', sentAt: new Date() });
      await this.record(tx, 'purchase_order.send', id, { number: poNumber(order.number) });
    });
    return this.get(id);
  }

  /** What has arrived stays; the rest is no longer expected. */
  async cancel(id: string): Promise<PurchaseOrderDto> {
    const order = await this.find(id);
    if (order.status === 'RECEIVED' || order.status === 'CANCELLED') {
      throw new ConflictException('This order is already finished');
    }
    await this.prisma.transaction(async (tx) => {
      await this.step(tx, order, { status: 'CANCELLED' });
      await this.record(tx, 'purchase_order.cancel', id, { number: poNumber(order.number) });
    });
    return this.get(id);
  }

  /** Goods arrived, all or some: into stock, and the average cost moves (TC-STK-09). */
  async receive(id: string, input: ReceiveOrderInput): Promise<PurchaseOrderDto> {
    const order = await this.find(id);
    if (order.version !== input.version) throw new ConflictException(CHANGED);
    if (order.status !== 'SENT' && order.status !== 'PARTIALLY_RECEIVED') {
      throw new ConflictException(
        order.status === 'DRAFT'
          ? 'Mark this order as sent first'
          : 'Nothing is expected on this order any more',
      );
    }
    const arrived = (await this.inventory.toBase(input.lines)).map((line) => {
      const ordered = order.lines.find((l) => l.ingredientId === line.ingredientId);
      if (!ordered) throw new BadRequestException(`${line.ingredient.name} isn’t on this order`);
      const received = roundQuantity(Number(ordered.received) + line.base);
      if (received > Number(ordered.quantity)) {
        throw new BadRequestException(
          `That is more ${line.ingredient.name} than was ordered. Add the extra with “Stock in”.`,
        );
      }
      const orderUnit = ordered.unit as Unit;
      const cost =
        line.pricePaise === undefined
          ? ordered.pricePaise / unitFactor(orderUnit)
          : line.pricePaise / unitFactor(line.unit);
      return { ...line, lineId: ordered.id, received, cost };
    });
    const effect = await this.prisma.transaction(async (tx) => {
      const complete = order.lines.every((l) => {
        const line = arrived.find((a) => a.lineId === l.id);
        return (line?.received ?? Number(l.received)) >= Number(l.quantity);
      });
      await this.step(tx, order, { status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED' });
      for (const line of arrived) {
        await tx.purchaseOrderLine.update({
          where: { id: line.lineId },
          data: { received: line.received },
        });
      }
      await this.averageCost(tx, arrived);
      const number = poNumber(order.number);
      await this.record(tx, 'purchase_order.receive', id, { number, ...input });
      return this.stock.apply(
        tx,
        order.outletId,
        new Map(arrived.map((l) => [l.ingredientId, l.base])),
        {
          reason: 'PURCHASE',
          refType: 'purchase_order',
          refId: id,
          note: input.reference ? `${number}, bill ${input.reference}` : number,
        },
        true,
      );
    });
    await this.stock.announce(effect);
    return this.get(id);
  }

  /** Bought without a purchase order */
  async stockIn(input: StockInInput): Promise<void> {
    const [line] = await this.inventory.toBase([input]);
    const effect = await this.prisma.transaction(async (tx) => {
      await this.averageCost(tx, [{ ...line!, cost: input.totalPaise / line!.base }]);
      await this.audit.record(
        {
          action: 'stock.purchase',
          entity: 'ingredient',
          entityId: input.ingredientId,
          after: { name: line!.ingredient.name, ...input },
        },
        tx,
      );
      return this.stock.apply(
        tx,
        currentOutlet(),
        new Map([[input.ingredientId, line!.base]]),
        { reason: 'PURCHASE', note: input.note },
        true,
      );
    });
    await this.stock.announce(effect);
  }

  /** The café-wide average cost, weighted by what every outlet has on hand. */
  private async averageCost(
    tx: TransactionClient,
    arrived: readonly { ingredientId: string; base: number; cost: number }[],
  ): Promise<void> {
    const ids = arrived.map((l) => l.ingredientId);
    // Two deliveries of one ingredient take turns; sales (which only refer to it) don't wait
    const rows = await tx.$queryRaw<{ id: string; cost: number; onHand: number }[]>`
      SELECT i.id, i.cost_paise::float8 AS cost,
             (SELECT coalesce(sum(greatest(l.quantity, 0)), 0)::float8 FROM stock_levels l
              WHERE l.ingredient_id = i.id AND l.tracked) AS "onHand"
      FROM ingredients i WHERE i.id = ANY(${ids}::text[]::uuid[])
      ORDER BY i.id FOR NO KEY UPDATE`;
    for (const row of rows) {
      const line = arrived.find((l) => l.ingredientId === row.id)!;
      await tx.ingredient.update({
        where: { id: row.id },
        data: { costPaise: weightedAverageCost(row.onHand, row.cost, line.base, line.cost) },
      });
    }
  }

  private async lines(input: PurchaseOrderInput) {
    const supplier = await this.prisma.db.supplier.findFirst({
      where: { id: input.supplierId, archivedAt: null },
    });
    if (!supplier) throw new BadRequestException('Unknown supplier');
    const tenantId = requestContext.require().tenantId!;
    return (await this.inventory.toBase(input.lines)).map((l, sortOrder) => ({
      tenantId,
      ingredientId: l.ingredientId,
      quantity: l.base,
      unit: l.unit,
      pricePaise: l.pricePaise,
      sortOrder,
    }));
  }

  /** Changes the order if it is still as we read it. */
  private async step(
    tx: TransactionClient,
    order: { id: string; version: number },
    data: Prisma.PurchaseOrderUncheckedUpdateManyInput,
  ): Promise<void> {
    const { count } = await tx.purchaseOrder.updateMany({
      where: { id: order.id, version: order.version },
      data: { ...data, version: order.version + 1 },
    });
    if (!count) throw new ConflictException(CHANGED);
  }

  private record(tx: TransactionClient, action: string, entityId: string, after: unknown) {
    return this.audit.record({ action, entity: 'purchase_order', entityId, after }, tx);
  }

  private async find(id: string): Promise<Row> {
    const row = await this.prisma.db.purchaseOrder.findFirst({
      where: { id, outletId: currentOutlet() },
      include: INCLUDE,
    });
    if (!row) throw new NotFoundException('Purchase order not found');
    return row;
  }

  private async dtos(rows: Row[]): Promise<PurchaseOrderDto[]> {
    const names = await userNames(
      this.prisma,
      rows.map((r) => r.createdById),
    );
    return rows.map((r) => {
      const lines = r.lines.map((l) => {
        const unit = l.unit as Unit;
        const quantity = roundQuantity(Number(l.quantity) / unitFactor(unit));
        return {
          ingredientId: l.ingredientId,
          name: l.ingredient.name,
          unit,
          quantity,
          received: roundQuantity(Number(l.received) / unitFactor(unit)),
          pricePaise: l.pricePaise,
          totalPaise: Math.round(quantity * l.pricePaise),
        };
      });
      const o = r.outlet;
      return {
        id: r.id,
        number: poNumber(r.number),
        outletId: r.outletId,
        outletName: o.name,
        outletAddress: [o.addressLine1, o.addressLine2, `${o.city} ${o.pincode}`]
          .filter(Boolean)
          .join(', '),
        supplier: toSupplierDto(r.supplier),
        status: r.status,
        version: r.version,
        notes: r.notes,
        createdBy: r.createdById ? (names.get(r.createdById) ?? null) : null,
        createdAt: r.createdAt.toISOString(),
        sentAt: r.sentAt?.toISOString() ?? null,
        totalPaise: lines.reduce((sum, l) => sum + l.totalPaise, 0),
        lines,
      };
    });
  }
}
