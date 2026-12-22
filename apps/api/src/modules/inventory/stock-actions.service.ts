import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  istDayBounds,
  roundQuantity,
  stockStatus,
  type MovementQuery,
  type ReceiveTransferInput,
  type StockCountDto,
  type StockCountInput,
  type StockLevelDto,
  type StockMovementDto,
  type StockReason,
  type StockReportDto,
  type StockReportQuery,
  type StockReportRowDto,
  type StockTransferDto,
  type TransferInput,
  type WastageInput,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { userNames } from '../orders/orders.mappers';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService, currentOutlet } from './inventory.service';
import { StockService, type StockEffect } from './stock.service';

const TRANSFER_INCLUDE = {
  from: { select: { id: true, name: true } },
  to: { select: { id: true, name: true } },
  lines: {
    include: { ingredient: { select: { name: true, unit: true } } },
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.StockTransferInclude;
type TransferRow = Prisma.StockTransferGetPayload<{ include: typeof TRANSFER_INCLUDE }>;

/** Levels, wastage, counts, transfers and the variance report (TASKS P6-08…P6-10). */
@Injectable()
export class StockActionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly stock: StockService,
    private readonly audit: AuditService,
  ) {}

  async levels(): Promise<StockLevelDto[]> {
    const outletId = currentOutlet();
    const db = this.prisma.db;
    const [ingredients, used] = await Promise.all([
      db.ingredient.findMany({
        where: { archivedAt: null },
        include: { levels: { where: { outletId } } },
        orderBy: { name: 'asc' },
      }),
      db.stockMovement.groupBy({
        by: ['ingredientId'],
        where: {
          outletId,
          reason: { in: ['SALE', 'RETURN'] },
          createdAt: { gte: istDayBounds(new Date()).start },
        },
        _sum: { change: true },
      }),
    ]);
    const usedToday = new Map(used.map((u) => [u.ingredientId, -Number(u._sum.change ?? 0)]));
    return ingredients.map((i) => {
      const level = i.levels[0];
      const known = {
        tracked: level?.tracked ?? false,
        quantity: Number(level?.quantity ?? 0),
        reorderLevel: Number(i.reorderLevel),
      };
      return {
        ingredientId: i.id,
        name: i.name,
        unit: i.unit,
        quantity: known.quantity,
        reorderLevel: known.reorderLevel,
        usedToday: roundQuantity(usedToday.get(i.id) ?? 0),
        status: stockStatus(known),
      };
    });
  }

  async movements(query: MovementQuery): Promise<StockMovementDto[]> {
    const rows = await this.prisma.db.stockMovement.findMany({
      where: { outletId: currentOutlet(), ingredientId: query.ingredientId, reason: query.reason },
      include: { ingredient: { select: { name: true, unit: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    const names = await userNames(
      this.prisma,
      rows.map((r) => r.userId),
    );
    return rows.map((r) => ({
      id: r.id,
      ingredientId: r.ingredientId,
      ingredientName: r.ingredient.name,
      unit: r.ingredient.unit,
      change: Number(r.change),
      balanceAfter: Number(r.balanceAfter),
      reason: r.reason,
      note: r.note,
      refType: r.refType,
      refId: r.refId,
      userName: r.userId ? (names.get(r.userId) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async wastage(input: WastageInput): Promise<void> {
    const [line] = await this.inventory.toBase([input]);
    const outletId = currentOutlet();
    const effect = await this.prisma.transaction(async (tx) => {
      await this.audit.record(
        {
          action: 'stock.wastage',
          entity: 'ingredient',
          entityId: input.ingredientId,
          after: { name: line!.ingredient.name, outletId, ...input },
        },
        tx,
      );
      return this.stock.apply(tx, outletId, new Map([[input.ingredientId, -line!.base]]), {
        reason: 'WASTAGE',
        note: input.reason,
      });
    });
    await this.stock.announce(effect);
  }

  /**
   * What is really on the shelf: the difference becomes a movement (TC-STK-10). The first count of
   * an ingredient here is its opening stock, not a difference.
   */
  async count(input: StockCountInput): Promise<StockCountDto> {
    const lines = await this.inventory.toBase(input.lines);
    const outletId = currentOutlet();
    const { tenantId, userId } = requestContext.require();
    const { id, effects } = await this.prisma.transaction(async (tx) => {
      const before = await this.stock.lock(
        tx,
        outletId,
        lines.map((l) => l.ingredientId),
      );
      const count = await tx.stockCount.create({
        data: {
          tenantId: tenantId!,
          outletId,
          notes: input.notes,
          userId: userId ?? null,
          lines: {
            create: lines.map((l) => ({
              tenantId: tenantId!,
              ingredientId: l.ingredientId,
              expected: before.get(l.ingredientId)!.tracked
                ? before.get(l.ingredientId)!.quantity
                : l.base,
              counted: l.base,
              costPaise: before.get(l.ingredientId)!.cost,
            })),
          },
        },
      });
      const changes = new Map(
        lines.map((l) => [
          l.ingredientId,
          roundQuantity(l.base - before.get(l.ingredientId)!.quantity),
        ]),
      );
      await this.audit.record(
        {
          action: 'stock.count',
          entity: 'stock_count',
          entityId: count.id,
          after: {
            outletId,
            changes: lines
              .filter((l) => changes.get(l.ingredientId) !== 0)
              .map((l) => ({ name: l.ingredient.name, change: changes.get(l.ingredientId) })),
          },
        },
        tx,
      );
      const applied: StockEffect[] = [];
      for (const reason of ['OPENING', 'ADJUSTMENT'] as const) {
        const part = new Map(
          [...changes].filter(([id]) => before.get(id)!.tracked === (reason === 'ADJUSTMENT')),
        );
        if (!part.size) continue;
        applied.push(
          await this.stock.apply(
            tx,
            outletId,
            part,
            { reason, refType: 'stock_count', refId: count.id, note: input.notes },
            true,
          ),
        );
      }
      return { id: count.id, effects: applied };
    });
    for (const effect of effects) await this.stock.announce(effect);
    return (await this.counts({ id }))[0]!;
  }

  async counts(where: Prisma.StockCountWhereInput = {}): Promise<StockCountDto[]> {
    const rows = await this.prisma.db.stockCount.findMany({
      where: { ...where, outletId: currentOutlet() },
      include: { lines: { include: { ingredient: { select: { name: true, unit: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
    const names = await userNames(
      this.prisma,
      rows.map((r) => r.userId),
    );
    return rows.map((r) => ({
      id: r.id,
      notes: r.notes,
      userName: r.userId ? (names.get(r.userId) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      lines: r.lines
        .map((l) => ({
          ingredientId: l.ingredientId,
          name: l.ingredient.name,
          unit: l.ingredient.unit,
          expected: Number(l.expected),
          counted: Number(l.counted),
          differencePaise: Math.round(
            (Number(l.counted) - Number(l.expected)) * Number(l.costPaise),
          ),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }

  // --- Transfers (TC-STK-11) ---

  async transfers(where: Prisma.StockTransferWhereInput = {}): Promise<StockTransferDto[]> {
    const outletId = currentOutlet();
    const rows = await this.prisma.db.stockTransfer.findMany({
      where: { ...where, OR: [{ fromOutletId: outletId }, { toOutletId: outletId }] },
      include: TRANSFER_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const names = await userNames(
      this.prisma,
      rows.map((r) => r.sentById),
    );
    return rows.map((r) => ({
      id: r.id,
      status: r.status,
      from: r.from,
      to: r.to,
      notes: r.notes,
      sentBy: r.sentById ? (names.get(r.sentById) ?? null) : null,
      createdAt: r.createdAt.toISOString(),
      receivedAt: r.receivedAt?.toISOString() ?? null,
      lines: r.lines.map((l) => ({
        ingredientId: l.ingredientId,
        name: l.ingredient.name,
        unit: l.ingredient.unit,
        quantity: Number(l.quantity),
        received: l.received === null ? null : Number(l.received),
      })),
    }));
  }

  async sendTransfer(input: TransferInput): Promise<StockTransferDto> {
    const outletId = currentOutlet();
    if (input.toOutletId === outletId) throw new BadRequestException('Choose another outlet');
    const to = await this.prisma.db.outlet.findFirst({
      where: { id: input.toOutletId, isActive: true },
    });
    if (!to) throw new BadRequestException('Unknown outlet');
    const lines = await this.inventory.toBase(input.lines);
    const { tenantId, userId } = requestContext.require();
    const { id, effect } = await this.prisma.transaction(async (tx) => {
      const onHand = await this.stock.lock(
        tx,
        outletId,
        lines.map((l) => l.ingredientId),
      );
      const short = lines.find((l) => onHand.get(l.ingredientId)!.quantity < l.base);
      if (short) {
        throw new ConflictException(`There isn’t that much ${short.ingredient.name} here to send`);
      }
      const transfer = await tx.stockTransfer.create({
        data: {
          tenantId: tenantId!,
          fromOutletId: outletId,
          toOutletId: to.id,
          notes: input.notes,
          sentById: userId ?? null,
          lines: {
            create: lines.map((l) => ({
              tenantId: tenantId!,
              ingredientId: l.ingredientId,
              quantity: l.base,
            })),
          },
        },
      });
      await this.audit.record(
        {
          action: 'stock.transfer_send',
          entity: 'stock_transfer',
          entityId: transfer.id,
          after: input,
        },
        tx,
      );
      const applied = await this.stock.apply(
        tx,
        outletId,
        new Map(lines.map((l) => [l.ingredientId, -l.base])),
        { reason: 'TRANSFER_OUT', refType: 'transfer', refId: transfer.id, note: `To ${to.name}` },
      );
      return { id: transfer.id, effect: applied };
    });
    await this.stock.announce(effect);
    return (await this.transfers({ id }))[0]!;
  }

  async receiveTransfer(id: string, input: ReceiveTransferInput): Promise<StockTransferDto> {
    const transfer = await this.transfer(id);
    if (transfer.toOutletId !== currentOutlet()) {
      throw new ConflictException(`Only ${transfer.to.name} can receive this`);
    }
    const arrived = new Map(transfer.lines.map((l) => [l.ingredientId, Number(l.quantity)]));
    for (const line of await this.inventory.toBase(input.lines)) {
      const sent = arrived.get(line.ingredientId);
      if (sent === undefined || line.base > sent) {
        throw new BadRequestException(`That is more ${line.ingredient.name} than was sent`);
      }
      arrived.set(line.ingredientId, line.base);
    }
    await this.finishTransfer(transfer, 'RECEIVED', transfer.toOutletId, arrived);
    return (await this.transfers({ id }))[0]!;
  }

  /** It never left, or came back: the stock returns to the sender. */
  async cancelTransfer(id: string): Promise<StockTransferDto> {
    const transfer = await this.transfer(id);
    if (transfer.fromOutletId !== currentOutlet()) {
      throw new ConflictException(`Only ${transfer.from.name} can cancel this`);
    }
    const back = new Map(transfer.lines.map((l) => [l.ingredientId, Number(l.quantity)]));
    await this.finishTransfer(transfer, 'CANCELLED', transfer.fromOutletId, back);
    return (await this.transfers({ id }))[0]!;
  }

  private async finishTransfer(
    transfer: TransferRow,
    status: 'RECEIVED' | 'CANCELLED',
    outletId: string,
    quantities: Map<string, number>,
  ): Promise<void> {
    const received = status === 'RECEIVED';
    const effect = await this.prisma.transaction(async (tx): Promise<StockEffect> => {
      const { count } = await tx.stockTransfer.updateMany({
        where: { id: transfer.id, status: 'IN_TRANSIT' },
        data: {
          status,
          ...(received
            ? { receivedAt: new Date(), receivedById: requestContext.require().userId ?? null }
            : {}),
        },
      });
      if (!count) throw new ConflictException('This transfer is already finished');
      for (const line of received ? transfer.lines : []) {
        await tx.stockTransferLine.update({
          where: { id: line.id },
          data: { received: quantities.get(line.ingredientId)! },
        });
      }
      await this.audit.record(
        {
          action: received ? 'stock.transfer_receive' : 'stock.transfer_cancel',
          entity: 'stock_transfer',
          entityId: transfer.id,
          after: { quantities: Object.fromEntries(quantities) },
        },
        tx,
      );
      return this.stock.apply(
        tx,
        outletId,
        quantities,
        {
          reason: 'TRANSFER_IN',
          refType: 'transfer',
          refId: transfer.id,
          note: received
            ? `From ${transfer.from.name}`
            : `Transfer to ${transfer.to.name} cancelled`,
        },
        received,
      );
    });
    await this.stock.announce(effect);
  }

  private async transfer(id: string): Promise<TransferRow> {
    const outletId = currentOutlet();
    const row = await this.prisma.db.stockTransfer.findFirst({
      where: { id, OR: [{ fromOutletId: outletId }, { toOutletId: outletId }] },
      include: TRANSFER_INCLUDE,
    });
    if (!row) throw new NotFoundException('Transfer not found');
    return row;
  }

  // --- Usage and variance ---

  /** What recipes say was used against what counts found: the gap is waste, theft or a wrong recipe. */
  async report({ from, to }: StockReportQuery): Promise<StockReportDto> {
    const outletId = currentOutlet();
    const start = istDayBounds(new Date(`${from}T12:00:00+05:30`)).start;
    const end = istDayBounds(new Date(`${to}T12:00:00+05:30`)).end;
    const db = this.prisma.db;
    const [ingredients, before, during] = await Promise.all([
      db.ingredient.findMany({ orderBy: { name: 'asc' } }),
      db.stockMovement.groupBy({
        by: ['ingredientId'],
        where: { outletId, createdAt: { lt: start } },
        _sum: { change: true },
      }),
      db.stockMovement.groupBy({
        by: ['ingredientId', 'reason'],
        where: { outletId, createdAt: { gte: start, lt: end } },
        _sum: { change: true },
      }),
    ]);
    const opening = new Map(before.map((b) => [b.ingredientId, Number(b._sum.change ?? 0)]));
    const moved = new Map(
      during.map((d) => [`${d.ingredientId}:${d.reason}`, Number(d._sum.change ?? 0)]),
    );
    const rows = ingredients.flatMap((i): StockReportRowDto[] => {
      const sum = (...reasons: StockReason[]) =>
        roundQuantity(reasons.reduce((s, r) => s + (moved.get(`${i.id}:${r}`) ?? 0), 0));
      const row = {
        opening: roundQuantity((opening.get(i.id) ?? 0) + sum('OPENING')),
        bought: sum('PURCHASE'),
        used: roundQuantity(-sum('SALE', 'RETURN')),
        wasted: roundQuantity(-sum('WASTAGE')),
        transferred: sum('TRANSFER_IN', 'TRANSFER_OUT'),
        difference: sum('ADJUSTMENT'),
      };
      if (Object.values(row).every((v) => v === 0)) return [];
      const costPaise = Number(i.costPaise);
      return [
        {
          ingredientId: i.id,
          name: i.name,
          unit: i.unit,
          ...row,
          closing: roundQuantity(
            row.opening + row.bought - row.used - row.wasted + row.transferred + row.difference,
          ),
          costPaise,
          differencePaise: Math.round(row.difference * costPaise),
        },
      ];
    });
    const total = (value: (r: StockReportRowDto) => number) =>
      Math.round(rows.reduce((s, r) => s + value(r), 0));
    return {
      from,
      to,
      rows,
      usedPaise: total((r) => r.used * r.costPaise),
      wastedPaise: total((r) => r.wasted * r.costPaise),
      differencePaise: total((r) => r.differencePaise),
    };
  }
}
