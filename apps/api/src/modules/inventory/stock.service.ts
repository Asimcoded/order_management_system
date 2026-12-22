import { Injectable, Logger } from '@nestjs/common';
import {
  STOCK_EVENTS,
  roundQuantity,
  stockOut,
  usageOf,
  type PortionOf,
  type StockReason,
} from '@brewops/shared';
import * as Sentry from '@sentry/nestjs';
import { requestContext, runAsPlatform, runAsTenant } from '../../common/context/request-context';
import { AuditService } from '../audit/audit.service';
import { JobsService } from '../jobs/jobs.service';
import { MailService } from '../mail/mail.service';
import { MenuCacheService } from '../menu/menu-cache.service';
import { StockAvailabilityService } from '../menu/stock-availability.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { EventsService, rooms } from '../realtime/events.service';

export type Changes = ReadonlyMap<string, number>;
export interface MovementOf {
  reason: StockReason;
  refType?: 'order' | 'purchase_order' | 'stock_count' | 'transfer';
  refId?: string;
  note?: string | null;
}
/** What a committed change did, for announce() */
export interface StockEffect {
  outletId: string;
  after: Map<string, number>;
  before: Map<string, number>;
  /** Stock was recorded (not sold): these may have been uncounted until now */
  recorded: boolean;
  low: { id: string; name: string }[];
}
interface LowJob {
  tenantId: string;
  outletId: string;
  ingredientIds: string[];
}

const LOW_JOB = 'stock.low';

/**
 * The stock ledger (TASKS P6-04…P6-06, P6-11). Every change is a movement plus an update of the
 * running level in the caller's transaction; levels are always locked in ingredient order, after
 * any order or invoice rows, so transactions wait for each other instead of deadlocking.
 */
@Injectable()
export class StockService {
  private readonly logger = new Logger('Stock');

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: StockAvailabilityService,
    private readonly cache: MenuCacheService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly jobs: JobsService,
  ) {
    jobs.handle<LowJob>(LOW_JOB, (data) =>
      runAsTenant(data.tenantId, () => this.sendLowAlert(data)),
    );
    // Every 24 hours falls at 00:00 UTC = 05:30 IST, before cafés open
    jobs.every('stock.verify', 24 * 60 * 60_000, async () => {
      await this.verifyLedger();
    });
  }

  /** What an order uses by its recipes. Call before the transaction: it reads the recipe cache. */
  async usage(lines: readonly (PortionOf & { quantity: number })[]): Promise<Changes> {
    return usageOf(await this.availability.book(), lines);
  }

  /** Takes an order's ingredients when it is placed (TC-STK-02). Never refuses: see StockLevel. */
  async take(
    tx: TransactionClient,
    outletId: string,
    uses: Changes,
    orderId: string,
  ): Promise<StockEffect | null> {
    if (!uses.size) return null;
    const changes = new Map([...uses].map(([id, quantity]) => [id, -quantity]));
    return this.apply(tx, outletId, changes, { reason: 'SALE', refType: 'order', refId: orderId });
  }

  /** Puts back exactly what the order took, whatever the recipe says today (TC-STK-03). */
  async giveBack(
    tx: TransactionClient,
    order: { id: string; outletId: string },
  ): Promise<StockEffect | null> {
    const taken = await tx.stockMovement.findMany({
      where: { refId: order.id, refType: 'order' },
      select: { ingredientId: true, change: true },
    });
    const changes = new Map<string, number>();
    for (const m of taken) {
      changes.set(
        m.ingredientId,
        roundQuantity((changes.get(m.ingredientId) ?? 0) - Number(m.change)),
      );
    }
    if (!changes.size) return null;
    return this.apply(tx, order.outletId, changes, {
      reason: 'RETURN',
      refType: 'order',
      refId: order.id,
    });
  }

  /** Changes levels and writes the ledger. `record`: from now on the stock here is known. */
  async apply(
    tx: TransactionClient,
    outletId: string,
    changes: Changes,
    movement: MovementOf,
    record = false,
  ): Promise<StockEffect> {
    const rows = await this.move(tx, outletId, changes, record);
    const { tenantId, userId } = requestContext.require();
    const moved = rows.filter((r) => changes.get(r.id) !== 0);
    if (moved.length) {
      await tx.stockMovement.createMany({
        data: moved.map((r) => ({
          tenantId: tenantId!,
          outletId,
          ingredientId: r.id,
          change: changes.get(r.id)!,
          balanceAfter: r.quantity,
          reason: movement.reason,
          costPaise: r.cost,
          refType: movement.refType ?? null,
          refId: movement.refId ?? null,
          note: movement.note ?? null,
          userId: userId ?? null,
        })),
      });
    }
    return {
      outletId,
      after: new Map(rows.map((r) => [r.id, r.quantity])),
      before: new Map(rows.map((r) => [r.id, roundQuantity(r.quantity - changes.get(r.id)!)])),
      recorded: record,
      low: await this.markLow(tx, [...changes.keys()], outletId),
    };
  }

  /** Locks levels until the transaction ends, and reads them. */
  async lock(
    tx: TransactionClient,
    outletId: string,
    ingredientIds: readonly string[],
  ): Promise<Map<string, { quantity: number; cost: number; tracked: boolean }>> {
    const rows = await this.move(tx, outletId, new Map(ingredientIds.map((id) => [id, 0])), false);
    return new Map(rows.map((r) => [r.id, r]));
  }

  private async move(
    tx: TransactionClient,
    outletId: string,
    changes: Changes,
    record: boolean,
  ): Promise<{ id: string; quantity: number; cost: number; tracked: boolean }[]> {
    const tenantId = requestContext.require().tenantId!;
    const ids = [...changes.keys()];
    const amounts = [...changes.values()].map(String);
    return tx.$queryRaw`
      INSERT INTO stock_levels (id, tenant_id, outlet_id, ingredient_id, quantity, version, tracked, updated_at)
      SELECT gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid, c.id::uuid, c.change::numeric, 1, ${record}, now()
      FROM unnest(${ids}::text[], ${amounts}::text[]) AS c(id, change)
      ORDER BY c.id::uuid
      ON CONFLICT (outlet_id, ingredient_id) DO UPDATE
        SET quantity = stock_levels.quantity + EXCLUDED.quantity,
            version = stock_levels.version + 1,
            tracked = stock_levels.tracked OR EXCLUDED.tracked,
            updated_at = now()
      RETURNING ingredient_id AS id, quantity::float8 AS quantity, tracked,
        (SELECT cost_paise::float8 FROM ingredients i WHERE i.id = stock_levels.ingredient_id) AS cost`;
  }

  /**
   * Notes who is at or below the reorder level now, and clears who is not any more. Returns only
   * ingredients that have just become low, so each gets one alert until restocked (TC-STK-06).
   */
  async markLow(
    tx: TransactionClient,
    ingredientIds: string[],
    outletId: string | null,
  ): Promise<{ id: string; name: string; outletId: string }[]> {
    const rows = await tx.$queryRaw<{ id: string; name: string; outletId: string; low: boolean }[]>`
      UPDATE stock_levels l
      SET low_since = CASE WHEN l.low_since IS NULL THEN now() END
      FROM ingredients i
      WHERE i.id = l.ingredient_id
        AND l.ingredient_id = ANY(${ingredientIds}::text[]::uuid[])
        AND (${outletId}::uuid IS NULL OR l.outlet_id = ${outletId}::uuid)
        AND (l.tracked AND i.reorder_level > 0 AND l.quantity <= i.reorder_level)
            <> (l.low_since IS NOT NULL)
      RETURNING i.id, i.name, l.outlet_id AS "outletId", l.low_since IS NOT NULL AS low`;
    return rows.filter((r) => r.low);
  }

  /**
   * After the commit: live screens, low-stock alerts, and menu items that just sold out or came
   * back (TC-STK-07). Never throws: the change itself already happened.
   */
  async announce(effect: StockEffect | null): Promise<void> {
    if (!effect) return;
    const { outletId, after } = effect;
    try {
      await this.events.publish(rooms.outletStock(outletId), STOCK_EVENTS.changed, { outletId });
      await this.alertLow(outletId, effect.low);

      const { book, onHand } = await this.availability.forOutlet(outletId);
      const now = new Map([...onHand, ...[...after].filter(([id]) => onHand.has(id))]);
      const then = new Map(now);
      for (const [id, quantity] of effect.before) {
        // Uncounted until this change: it didn't hold anything back
        if (effect.recorded) then.delete(id);
        else if (now.has(id)) then.set(id, quantity);
      }
      const back: string[] = [];
      for (const id of Object.keys(book.items)) {
        const [was, is] = [stockOut(book, then, id), stockOut(book, now, id)];
        if (!is.item) back.push(id);
        if (JSON.stringify(was) === JSON.stringify(is) && !effect.recorded) continue;
        await this.events.publish(rooms.outletStock(outletId), STOCK_EVENTS.availability, {
          menuItemId: id,
          outletId,
          isAvailable: !is.item,
        });
      }
      // "Sell it anyway" has done its job once the item can be made again
      const restocked = [...after].some(([id, quantity]) => quantity > effect.before.get(id)!);
      if ((restocked || effect.recorded) && back.length) {
        const { count } = await this.prisma.db.outletMenuOverride.updateMany({
          where: { outletId, menuItemId: { in: back }, ignoreStock: true },
          data: { ignoreStock: false },
        });
        if (count) await this.cache.invalidate(requestContext.require().tenantId!);
      }
    } catch (error) {
      this.logger.error({ err: error }, 'Could not announce a stock change');
    }
  }

  /** Recipes changed: menus and registers look again. */
  async recipesChanged(): Promise<void> {
    await this.cache.invalidate(requestContext.require().tenantId!);
    const outlets = await this.prisma.db.outlet.findMany({
      where: { isActive: true },
      select: { id: true },
    });
    for (const { id } of outlets) {
      await this.events.publish(rooms.outletStock(id), STOCK_EVENTS.availability, { outletId: id });
    }
  }

  async alertLow(outletId: string, low: { id: string; name: string }[]): Promise<void> {
    if (!low.length) return;
    const ingredients = low.map(({ id, name }) => ({ id, name }));
    await this.events.publish(rooms.outletStock(outletId), STOCK_EVENTS.low, {
      outletId,
      ingredients,
    });
    const data: LowJob = {
      tenantId: requestContext.require().tenantId!,
      outletId,
      ingredientIds: low.map((i) => i.id),
    };
    await this.jobs.add(LOW_JOB, `${outletId}-${low[0]!.id}-${Date.now()}`, data);
  }

  private async sendLowAlert({ outletId, ingredientIds }: LowJob): Promise<void> {
    const levels = await this.prisma.db.stockLevel.findMany({
      where: { outletId, ingredientId: { in: ingredientIds }, lowSince: { not: null } },
      include: { ingredient: true, outlet: { select: { name: true } } },
    });
    if (!levels.length) return; // restocked meanwhile
    const names = levels.map((l) => l.ingredient.name);
    await this.mailStaff(
      outletId,
      `Low stock at ${levels[0]!.outlet.name}: ${names.join(', ')}`.slice(0, 150),
      `These ingredients are at or below their reorder level at ${levels[0]!.outlet.name}:\n\n` +
        levels
          .map(
            (l) =>
              `- ${l.ingredient.name}: ${Number(l.quantity)} ${l.ingredient.unit.toLowerCase()} left`,
          )
          .join('\n') +
        '\n\nYou get this once per ingredient until it is restocked.',
    );
  }

  /** Emails staff of the outlet who get stock alerts. */
  private async mailStaff(outletId: string, subject: string, text: string): Promise<void> {
    const staff = await this.prisma.db.user.findMany({
      where: {
        status: 'ACTIVE',
        email: { not: null },
        roles: {
          some: {
            OR: [{ outletId: null }, { outletId }],
            role: { permissions: { some: { permission: { key: 'stock.receive_alerts' } } } },
          },
        },
      },
      select: { email: true },
    });
    const sent = await Promise.allSettled(
      staff.map((u) => this.mail.send({ to: u.email!, subject, text })),
    );
    const failed = sent.filter((r) => r.status === 'rejected');
    // Retried only if nobody got it, so nobody gets it twice
    if (failed.length && failed.length === sent.length) throw failed[0]!.reason;
  }

  /**
   * Every level must equal the sum of its movements (TC-STK-12). The ledger is the truth: a level
   * that differs is set right, and people are told, because something wrote past the ledger.
   */
  async verifyLedger(): Promise<number> {
    const wrong = await runAsPlatform(() =>
      this.prisma.transaction(
        (tx) => tx.$queryRaw<{ tenantId: string; outletId: string; ingredientId: string }[]>`
          SELECT l.tenant_id AS "tenantId", l.outlet_id AS "outletId", l.ingredient_id AS "ingredientId"
          FROM stock_levels l
          LEFT JOIN stock_movements m
            ON m.outlet_id = l.outlet_id AND m.ingredient_id = l.ingredient_id
          GROUP BY l.id
          HAVING l.quantity <> coalesce(sum(m.change), 0)`,
        { timeout: 120_000 },
      ),
    );
    for (const { tenantId, outletId, ingredientId } of wrong) {
      await runAsTenant(tenantId, () => this.correct(outletId, ingredientId));
    }
    return wrong.length;
  }

  private async correct(outletId: string, ingredientId: string): Promise<void> {
    const found = await this.prisma.transaction(async (tx) => {
      const level = (await this.lock(tx, outletId, [ingredientId])).get(ingredientId)!;
      const sum = await tx.stockMovement.aggregate({
        where: { outletId, ingredientId },
        _sum: { change: true },
      });
      const ledger = Number(sum._sum.change ?? 0);
      if (level.quantity === ledger) return null;
      await tx.stockLevel.updateMany({
        where: { outletId, ingredientId },
        data: { quantity: ledger },
      });
      await this.audit.record(
        {
          action: 'stock.level_corrected',
          entity: 'ingredient',
          entityId: ingredientId,
          before: { outletId, quantity: level.quantity },
          after: { outletId, quantity: ledger },
        },
        tx,
      );
      const low = await this.markLow(tx, [ingredientId], outletId);
      return { level: level.quantity, ledger, low };
    });
    if (!found) return;
    this.logger.error({ outletId, ingredientId, ...found }, 'Stock level differed from the ledger');
    Sentry.captureMessage('Stock level differed from the ledger', {
      level: 'error',
      extra: { outletId, ingredientId, level: found.level, ledger: found.ledger },
    });
    await this.announce({
      outletId,
      before: new Map([[ingredientId, found.level]]),
      after: new Map([[ingredientId, found.ledger]]),
      recorded: false,
      low: found.low,
    });
    const ingredient = await this.prisma.db.ingredient.findFirstOrThrow({
      where: { id: ingredientId },
    });
    const unit = ingredient.unit.toLowerCase();
    await this.mailStaff(
      outletId,
      `Stock of ${ingredient.name} was corrected`,
      `The nightly check found ${found.level} ${unit} of ${ingredient.name} on record, but its history adds up to ${found.ledger} ${unit}. It now says ${found.ledger} ${unit}. Please count it to be sure.`,
    ).catch((error: unknown) => this.logger.error({ err: error }, 'Could not email a correction'));
  }
}
