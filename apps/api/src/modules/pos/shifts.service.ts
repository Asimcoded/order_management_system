import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  PAYMENT_METHODS,
  type CashMovementInput,
  type ShiftDto,
  type ShiftReportDto,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { userNames } from '../orders/orders.mappers';

const SHIFT_INCLUDE = {
  device: { select: { name: true } },
  movements: { orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ShiftInclude;
type ShiftRow = Prisma.ShiftGetPayload<{ include: typeof SHIFT_INCLUDE }>;

export const NOT_A_REGISTER =
  'Shifts and counter payments run on a POS register. Sign in there with your PIN.';
export const OPEN_A_SHIFT = 'Open a shift on this register first';

/**
 * Cash drawer shifts (TASKS P3-06): opened with a float, cash in/out with a reason, closed with
 * the counted cash; expected vs counted is recorded. One open shift per register.
 */
@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** The register this request comes from (PIN session), or 409. */
  requireDevice(): { deviceId: string; outletId: string } {
    const ctx = requestContext.require();
    if (!ctx.deviceId || !ctx.lockedOutletId) throw new ConflictException(NOT_A_REGISTER);
    return { deviceId: ctx.deviceId, outletId: ctx.lockedOutletId };
  }

  async current(deviceId: string, tx?: TransactionClient) {
    return (tx ?? this.prisma.db).shift.findFirst({
      where: { deviceId, closedAt: null },
      include: SHIFT_INCLUDE,
    });
  }

  /** The open shift of this request's register, or 409 "open a shift first" (TC-SHIFT-01). */
  async requireOpen(tx?: TransactionClient) {
    const { deviceId } = this.requireDevice();
    const shift = await this.current(deviceId, tx);
    if (!shift) throw new ConflictException(OPEN_A_SHIFT);
    return shift;
  }

  async currentDto(): Promise<ShiftDto | null> {
    const ctx = requestContext.require();
    if (!ctx.deviceId) return null;
    const shift = await this.current(ctx.deviceId);
    return shift ? this.withNames(shift) : null;
  }

  async open(openingCashPaise: number): Promise<ShiftDto> {
    const { deviceId, outletId } = this.requireDevice();
    const ctx = requestContext.require();
    const shift = await conflictOnDuplicate(
      () =>
        this.prisma.db.shift.create({
          data: {
            tenantId: ctx.tenantId!,
            outletId,
            deviceId,
            openedById: ctx.userId,
            openingCashPaise,
          },
          include: SHIFT_INCLUDE,
        }),
      'This register already has an open shift',
    );
    await this.audit.record({
      action: 'shift.open',
      entity: 'shift',
      entityId: shift.id,
      after: { deviceId, openingCashPaise },
    });
    return this.withNames(shift);
  }

  async moveCash(input: CashMovementInput): Promise<ShiftDto> {
    const shift = await this.requireOpen();
    const ctx = requestContext.require();
    await this.prisma.db.shiftCashMovement.create({
      data: { tenantId: ctx.tenantId!, shiftId: shift.id, ...input, userId: ctx.userId },
    });
    await this.audit.record({
      action: input.type === 'IN' ? 'shift.cash_in' : 'shift.cash_out',
      entity: 'shift',
      entityId: shift.id,
      after: input,
    });
    return this.withNames((await this.current(shift.deviceId))!);
  }

  async close(countedCashPaise: number, note: string | null | undefined): Promise<ShiftReportDto> {
    const shift = await this.requireOpen();
    const ctx = requestContext.require();
    const expected = await this.expectedCash(shift);
    const closed = await this.prisma.db.shift.updateMany({
      where: { id: shift.id, closedAt: null },
      data: {
        closedAt: new Date(),
        closedById: ctx.userId,
        countedCashPaise,
        expectedCashPaise: expected,
        differencePaise: countedCashPaise - expected,
        note: note ?? null,
      },
    });
    if (!closed.count) throw new ConflictException('This shift was already closed');
    await this.audit.record({
      action: 'shift.close',
      entity: 'shift',
      entityId: shift.id,
      after: {
        countedCashPaise,
        expectedCashPaise: expected,
        differencePaise: countedCashPaise - expected,
      },
    });
    return this.report(shift.id);
  }

  async list(limit = 30): Promise<ShiftDto[]> {
    const shifts = await this.prisma.db.shift.findMany({
      where: { outletId: this.outletId() },
      include: SHIFT_INCLUDE,
      orderBy: { openedAt: 'desc' },
      take: limit,
    });
    const names = await userNames(this.prisma, shifts.flatMap(nameIds));
    return shifts.map((s) => this.dto(s, names));
  }

  /** Totals per payment method equal the sum of the shift's payments (TC-SHIFT-04). */
  async report(id: string): Promise<ShiftReportDto> {
    const shift = await this.prisma.db.shift.findFirst({
      where: { id, outletId: this.outletId() },
      include: SHIFT_INCLUDE,
    });
    if (!shift) throw new NotFoundException('Shift not found');
    const payments = await this.prisma.db.payment.findMany({ where: { shiftId: shift.id } });
    const byMethod = PAYMENT_METHODS.map((method) => {
      const own = payments.filter((p) => p.method === method);
      const paymentsPaise = sum(own.filter((p) => p.kind === 'PAYMENT').map((p) => p.amountPaise));
      const refundsPaise = sum(own.filter((p) => p.kind === 'REFUND').map((p) => p.amountPaise));
      return {
        method,
        count: own.length,
        paymentsPaise,
        refundsPaise,
        netPaise: paymentsPaise - refundsPaise,
      };
    }).filter((m) => m.count > 0);
    const cash = byMethod.find((m) => m.method === 'CASH');
    const inPaise = sum(shift.movements.filter((m) => m.type === 'IN').map((m) => m.amountPaise));
    const outPaise = sum(shift.movements.filter((m) => m.type === 'OUT').map((m) => m.amountPaise));
    const expected =
      shift.expectedCashPaise ??
      shift.openingCashPaise + (cash?.netPaise ?? 0) + inPaise - outPaise;

    const orders = await this.prisma.db.order.findMany({
      where: {
        deviceId: shift.deviceId,
        createdAt: { gte: shift.openedAt, ...(shift.closedAt ? { lte: shift.closedAt } : {}) },
      },
      select: { status: true, discountPaise: true },
    });
    const names = await userNames(this.prisma, nameIds(shift));
    return {
      shift: this.dto(shift, names),
      byMethod,
      cash: {
        openingPaise: shift.openingCashPaise,
        salesPaise: cash?.paymentsPaise ?? 0,
        refundsPaise: cash?.refundsPaise ?? 0,
        inPaise,
        outPaise,
        expectedPaise: expected,
        countedPaise: shift.countedCashPaise,
        differencePaise: shift.differencePaise,
      },
      orderCount: orders.filter((o) => o.status !== 'CANCELLED').length,
      cancelledCount: orders.filter((o) => o.status === 'CANCELLED').length,
      discountPaise: sum(
        orders.filter((o) => o.status !== 'CANCELLED').map((o) => o.discountPaise),
      ),
      totalPaise: sum(byMethod.map((m) => m.netPaise)),
    };
  }

  private async expectedCash(shift: ShiftRow): Promise<number> {
    const cash = await this.prisma.db.payment.groupBy({
      by: ['kind'],
      where: { shiftId: shift.id, method: 'CASH' },
      _sum: { amountPaise: true },
    });
    const sales = cash.find((c) => c.kind === 'PAYMENT')?._sum.amountPaise ?? 0;
    const refunds = cash.find((c) => c.kind === 'REFUND')?._sum.amountPaise ?? 0;
    const moved = sum(
      shift.movements.map((m) => (m.type === 'IN' ? m.amountPaise : -m.amountPaise)),
    );
    return shift.openingCashPaise + sales - refunds + moved;
  }

  private async withNames(s: ShiftRow): Promise<ShiftDto> {
    return this.dto(s, await userNames(this.prisma, nameIds(s)));
  }

  private dto(s: ShiftRow, names = new Map<string, string>()): ShiftDto {
    return {
      id: s.id,
      outletId: s.outletId,
      deviceId: s.deviceId,
      deviceName: s.device.name,
      openedByName: (s.openedById && names.get(s.openedById)) ?? null,
      openedAt: s.openedAt.toISOString(),
      openingCashPaise: s.openingCashPaise,
      closedByName: (s.closedById && names.get(s.closedById)) ?? null,
      closedAt: s.closedAt?.toISOString() ?? null,
      countedCashPaise: s.countedCashPaise,
      expectedCashPaise: s.expectedCashPaise,
      differencePaise: s.differencePaise,
      note: s.note,
      movements: s.movements.map((m) => ({
        id: m.id,
        type: m.type,
        amountPaise: m.amountPaise,
        reason: m.reason,
        userName: (m.userId && names.get(m.userId)) ?? null,
        createdAt: m.createdAt.toISOString(),
      })),
    };
  }

  private outletId(): string {
    const ctx = requestContext.require();
    return ctx.lockedOutletId ?? ctx.outletId ?? '';
  }
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const nameIds = (s: ShiftRow) =>
  [s.openedById, s.closedById, ...s.movements.map((m) => m.userId)].filter(
    (id): id is string => !!id,
  );
