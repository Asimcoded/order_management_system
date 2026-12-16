import {
  Body,
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  bulkTablesSchema,
  tableSchema,
  updateTableSchema,
  type DiningTableDto,
  type TableInput,
} from '@brewops/shared';
import { randomInt } from 'node:crypto';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate, isUniqueViolation } from '../../common/prisma-errors';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { ENV, type Env } from '../../config/env';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { RequirePermissions } from '../rbac/access.decorators';

const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
/** 8 characters from 31 → about 8.5 × 10^11 codes: not guessable */
export function tableCode(): string {
  return Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
}

const DUPLICATE = 'This outlet already has a table with this name';

type TableRow = Prisma.DiningTableGetPayload<{ include: { outlet: { select: { slug: true } } } }>;

/** Dine-in tables and their QR codes (TASKS P2-07). */
@Injectable()
export class TablesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async list(outletId: string): Promise<DiningTableDto[]> {
    await this.findOutlet(outletId);
    const tables = await this.prisma.db.diningTable.findMany({
      where: { outletId },
      include: { outlet: { select: { slug: true } } },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    const base = await this.websiteUrl();
    return tables.map((t) => toDto(t, base));
  }

  async create(outletId: string, input: TableInput): Promise<DiningTableDto> {
    await this.findOutlet(outletId);
    const last = await this.prisma.db.diningTable.aggregate({
      where: { outletId },
      _max: { sortOrder: true },
    });
    const table = await conflictOnDuplicate(
      () =>
        withFreshCode((code) =>
          this.prisma.db.diningTable.create({
            data: {
              tenantId: '',
              outletId,
              code,
              ...input,
              sortOrder: (last._max.sortOrder ?? -1) + 1,
            },
          }),
        ),
      DUPLICATE,
    );
    await this.audit.record({
      action: 'table.create',
      entity: 'table',
      entityId: table.id,
      after: input,
    });
    return this.get(table.id);
  }

  /** “Add tables T1–T10”; names that already exist are skipped. */
  async createMany(
    outletId: string,
    input: z.infer<typeof bulkTablesSchema>,
  ): Promise<DiningTableDto[]> {
    await this.findOutlet(outletId);
    const existing = await this.prisma.db.diningTable.findMany({
      where: { outletId },
      select: { name: true },
    });
    const taken = new Set(existing.map((t) => t.name.toLowerCase()));
    const last = await this.prisma.db.diningTable.aggregate({
      where: { outletId },
      _max: { sortOrder: true },
    });
    let sortOrder = (last._max.sortOrder ?? -1) + 1;
    const tenantId = requestContext.require().tenantId!;
    const names: string[] = [];
    for (let n = input.from; n <= input.to; n++) {
      const name = `${input.prefix}${n}`;
      if (!taken.has(name.toLowerCase())) names.push(name);
    }
    await this.prisma.db.diningTable.createMany({
      data: names.map((name) => ({
        tenantId,
        outletId,
        name,
        code: tableCode(),
        seats: input.seats,
        sortOrder: sortOrder++,
      })),
    });
    await this.audit.record({
      action: 'table.create_many',
      entity: 'table',
      after: { outletId, names },
    });
    return this.list(outletId);
  }

  async update(id: string, patch: Partial<TableInput>): Promise<DiningTableDto> {
    const before = await this.get(id);
    await conflictOnDuplicate(
      () => this.prisma.db.diningTable.update({ where: { id }, data: patch }),
      DUPLICATE,
    );
    const after = await this.get(id);
    await this.audit.record({
      action: 'table.update',
      entity: 'table',
      entityId: id,
      before,
      after,
    });
    return after;
  }

  /** New QR code, e.g. after a printed one was copied. The old code stops working. */
  async newCode(id: string): Promise<DiningTableDto> {
    const before = await this.get(id);
    await withFreshCode((code) =>
      this.prisma.db.diningTable.update({ where: { id }, data: { code } }),
    );
    await this.audit.record({
      action: 'table.new_code',
      entity: 'table',
      entityId: id,
      before: { code: before.code },
    });
    return this.get(id);
  }

  /** A4 sheet, six QR cards per page, for the outlet's active tables. */
  async qrSheet(outletId: string): Promise<Buffer> {
    const outlet = await this.findOutlet(outletId);
    const tables = (await this.list(outletId)).filter((t) => t.isActive);
    const tenant = await this.prisma.db.tenant.findUniqueOrThrow({
      where: { id: requestContext.require().tenantId! },
      select: { name: true },
    });

    const doc = new PDFDocument({
      size: 'A4',
      margin: 36,
      info: { Title: `${tenant.name} · ${outlet.name} · table QR codes` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    const finished = new Promise<void>((resolve) => doc.on('end', () => resolve()));

    const cols = 2;
    const rows = 3;
    const width = (doc.page.width - 72) / cols;
    const height = (doc.page.height - 72) / rows;
    if (!tables.length) {
      doc.fontSize(14).text('This outlet has no tables yet.', 36, 36);
    }
    for (const [index, table] of tables.entries()) {
      if (index > 0 && index % (cols * rows) === 0) doc.addPage();
      const slot = index % (cols * rows);
      const x = 36 + (slot % cols) * width;
      const y = 36 + Math.floor(slot / cols) * height;
      const qr = await QRCode.toBuffer(table.url, {
        type: 'png',
        width: 480,
        margin: 1,
        errorCorrectionLevel: 'M',
      });
      doc
        .save()
        .rect(x + 6, y + 6, width - 12, height - 12)
        .dash(4, { space: 4 })
        .strokeColor('#bbbbbb')
        .stroke()
        .restore();
      doc
        .fillColor('#111111')
        .fontSize(13)
        .text(tenant.name, x, y + 20, { width, align: 'center' });
      doc.image(qr, x + (width - 150) / 2, y + 42, { width: 150 });
      doc.fontSize(20).text(`Table ${table.name}`, x, y + 198, { width, align: 'center' });
      doc
        .fillColor('#555555')
        .fontSize(9)
        .text('Scan to see the menu and order', x, y + 226, { width, align: 'center' });
    }
    doc.end();
    await finished;
    return Buffer.concat(chunks);
  }

  async get(id: string): Promise<DiningTableDto> {
    const table = await this.prisma.db.diningTable.findFirst({
      where: { id },
      include: { outlet: { select: { slug: true } } },
    });
    if (!table) throw new NotFoundException('Table not found');
    return toDto(table, await this.websiteUrl());
  }

  private async findOutlet(id: string) {
    const outlet = await this.prisma.db.outlet.findFirst({ where: { id } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    return outlet;
  }

  /** The café's customer website, e.g. https://demo.brewops.in */
  private async websiteUrl(): Promise<string> {
    const ctx = requestContext.require();
    const slug =
      ctx.tenantSlug ??
      (
        await this.prisma.db.tenant.findUniqueOrThrow({
          where: { id: ctx.tenantId! },
          select: { slug: true },
        })
      ).slug;
    return this.env.WEB_URL_TEMPLATE.replace('{sub}', slug).replace(/\/+$/, '');
  }
}

function toDto(t: TableRow, website: string): DiningTableDto {
  return {
    id: t.id,
    outletId: t.outletId,
    name: t.name,
    code: t.code,
    seats: t.seats,
    isActive: t.isActive,
    url: `${website}/${t.outlet.slug}/t/${t.code}`,
  };
}

/** Runs `fn` with a new random code, trying again in the (very unlikely) case it is taken. */
async function withFreshCode<T>(fn: (code: string) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(tableCode());
    } catch (error) {
      const codeClash =
        isUniqueViolation(error) &&
        JSON.stringify((error as { meta?: unknown }).meta ?? '').includes('code');
      if (!codeClash || attempt >= 3) throw error;
    }
  }
}

@ApiTags('tables')
@Controller()
export class TablesController {
  constructor(private readonly tables: TablesService) {}

  @RequirePermissions('settings.view')
  @Get('outlets/:outletId/tables')
  list(@Param('outletId', ParseUUIDPipe) outletId: string): Promise<DiningTableDto[]> {
    return this.tables.list(outletId);
  }

  @RequirePermissions('settings.update')
  @Post('outlets/:outletId/tables')
  create(
    @Param('outletId', ParseUUIDPipe) outletId: string,
    @Body(new ZodValidationPipe(tableSchema)) body: TableInput,
  ): Promise<DiningTableDto> {
    return this.tables.create(outletId, body);
  }

  @RequirePermissions('settings.update')
  @Post('outlets/:outletId/tables/bulk')
  createMany(
    @Param('outletId', ParseUUIDPipe) outletId: string,
    @Body(new ZodValidationPipe(bulkTablesSchema)) body: z.infer<typeof bulkTablesSchema>,
  ): Promise<DiningTableDto[]> {
    return this.tables.createMany(outletId, body);
  }

  @RequirePermissions('settings.view')
  @Get('outlets/:outletId/tables/qr.pdf')
  async qrSheet(@Param('outletId', ParseUUIDPipe) outletId: string): Promise<StreamableFile> {
    return new StreamableFile(await this.tables.qrSheet(outletId), {
      type: 'application/pdf',
      disposition: 'inline; filename="table-qr-codes.pdf"',
    });
  }

  @RequirePermissions('settings.update')
  @Patch('tables/:id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(updateTableSchema)) body: Partial<TableInput>,
  ): Promise<DiningTableDto> {
    return this.tables.update(id, body);
  }

  @RequirePermissions('settings.update')
  @Post('tables/:id/new-code')
  newCode(@Param('id', ParseUUIDPipe) id: string): Promise<DiningTableDto> {
    return this.tables.newCode(id);
  }
}

@Module({ controllers: [TablesController], providers: [TablesService] })
export class TablesModule {}
