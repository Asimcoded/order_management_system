import { Injectable, Logger } from '@nestjs/common';
import type { AuditLogDto, Paginated } from '@brewops/shared';
import { Prisma } from '../../generated/prisma/client';
import { requestContext } from '../../common/context/request-context';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';

export interface AuditEntry {
  /** e.g. role.update, user.deactivate, auth.login, outlet.update */
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Defaults to the signed-in user */
  userId?: string | null;
  /** Only for platform actions; café requests always write their own café */
  tenantId?: string | null;
}

function json(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  return value === undefined || value === null
    ? Prisma.DbNull
    : (JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue);
}

/**
 * Append-only audit trail (TASKS P1-13). The app's database role cannot update or delete rows.
 * Pass `tx` to record inside the same transaction as the change it describes.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger('Audit');

  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntry, tx?: TransactionClient): Promise<void> {
    const ctx = requestContext.get();
    const db = tx ?? this.prisma.db;
    await db.auditLog.create({
      data: {
        // Café requests: overwritten with the café by the tenant extension.
        tenantId: entry.tenantId !== undefined ? entry.tenantId : (ctx?.tenantId ?? null),
        userId: entry.userId !== undefined ? entry.userId : (ctx?.userId ?? null),
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId ?? null,
        before: json(entry.before),
        after: json(entry.after),
        ip: ctx?.ip ?? null,
        userAgent: ctx?.userAgent ?? null,
      },
    });
  }

  /** For events that must never fail the request (e.g. successful login). */
  async recordQuietly(entry: AuditEntry): Promise<void> {
    await this.record(entry).catch((error: unknown) =>
      this.logger.error({ err: error, action: entry.action }, 'Could not write audit log'),
    );
  }

  async list(query: {
    entity?: string;
    action?: string;
    userId?: string;
    from?: string;
    to?: string;
    cursor?: string;
    limit: number;
  }): Promise<Paginated<AuditLogDto>> {
    const ctx = requestContext.require();
    const rows = await this.prisma.db.auditLog.findMany({
      where: {
        // Platform users see platform-level entries; cafés are filtered automatically.
        ...(ctx.isPlatform ? { tenantId: null } : {}),
        entity: query.entity,
        action: query.action ? { startsWith: query.action } : undefined,
        userId: query.userId,
        createdAt: {
          gte: query.from ? new Date(query.from) : undefined,
          lte: query.to ? new Date(query.to) : undefined,
        },
        // uuid v7 ids are time-ordered, so they work as a cursor
        id: query.cursor ? { lt: query.cursor } : undefined,
      },
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const userIds = [...new Set(page.map((r) => r.userId).filter((id): id is string => !!id))];
    const users = userIds.length
      ? await this.prisma.db.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((u) => [u.id, u.name]));
    return {
      items: page.map((r) => ({
        id: r.id,
        action: r.action,
        entity: r.entity,
        entityId: r.entityId,
        userId: r.userId,
        userName: r.userId ? (names.get(r.userId) ?? null) : null,
        before: r.before,
        after: r.after,
        ip: r.ip,
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
