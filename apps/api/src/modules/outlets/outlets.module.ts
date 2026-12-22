import {
  BadRequestException,
  Body,
  ForbiddenException,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { outletSchema, type OutletDto, type OutletInput } from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { conflictOnDuplicate } from '../../common/prisma-errors';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import type { Prisma } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';
import { PermissionResolverService } from '../rbac/permission-resolver.service';
import { RequirePermissions } from '../rbac/access.decorators';

type OutletRow = Prisma.OutletGetPayload<object>;

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'outlet'
  );
}

/** The website shows an outlet at /{slug}, next to these pages */
const WEBSITE_PAGES = new Set([
  'account',
  'api',
  'order',
  'preview',
  'privacy',
  'refunds',
  'terms',
  'track',
]);

/** Data for a new outlet row (used by the outlets API and by café creation). */
export async function outletCreateData(
  db: Pick<TransactionClient, 'outlet'>,
  input: OutletInput,
  tenantId: string,
) {
  const base = slugify(input.name);
  let slug = base;
  for (
    let n = 2;
    WEBSITE_PAGES.has(slug) ||
    (await db.outlet.findFirst({ where: { tenantId, slug }, select: { id: true } }));
    n++
  ) {
    slug = `${base}-${n}`;
  }
  return {
    tenantId,
    slug,
    ...input,
    addressLine2: input.addressLine2 ?? null,
    phone: input.phone ?? null,
    gstin: input.gstin ?? null,
    fssaiNo: input.fssaiNo ?? null,
  };
}

const INVOICE_PREFIX_TAKEN = 'Another outlet already uses this invoice prefix';

/** Outlets and their GST / billing settings (TASKS P1-11). */
@Injectable()
export class OutletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly resolver: PermissionResolverService,
  ) {}

  async list(): Promise<OutletDto[]> {
    const outlets = await this.prisma.db.outlet.findMany({ orderBy: { name: 'asc' } });
    return outlets.map(toDto);
  }

  async get(id: string): Promise<OutletDto> {
    return toDto(await this.find(id));
  }

  async create(input: OutletInput): Promise<OutletDto> {
    const outlet = await conflictOnDuplicate(
      () =>
        this.prisma.transaction(async (tx) => {
          // tenantId is replaced with the current café by the tenant extension
          const created = await tx.outlet.create({ data: await outletCreateData(tx, input, '') });
          await this.audit.record(
            { action: 'outlet.create', entity: 'outlet', entityId: created.id, after: input },
            tx,
          );
          return created;
        }),
      INVOICE_PREFIX_TAKEN,
    );
    return toDto(outlet);
  }

  /** Partial update; the merged result is validated again so GST rules can't be bypassed. */
  async update(id: string, patch: unknown): Promise<OutletDto> {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new BadRequestException('Expected an object');
    }
    const existing = await this.find(id);
    const { isActive, ...changes } = patch as Record<string, unknown>;
    const merged = new ZodValidationPipe(outletSchema).transform({
      ...toInput(existing),
      ...changes,
    });
    if (isActive !== undefined && typeof isActive !== 'boolean') {
      throw new BadRequestException('isActive must be true or false');
    }
    if (isActive !== undefined && !requestContext.require().permissions?.has('outlets.manage')) {
      throw new ForbiddenException('Opening or closing an outlet needs “Manage outlets”');
    }

    const updated = await conflictOnDuplicate(
      () =>
        this.prisma.db.outlet.update({
          where: { id },
          data: {
            ...merged,
            addressLine2: merged.addressLine2 ?? null,
            phone: merged.phone ?? null,
            gstin: merged.gstin ?? null,
            fssaiNo: merged.fssaiNo ?? null,
            isActive: isActive as boolean | undefined,
          },
        }),
      INVOICE_PREFIX_TAKEN,
    );
    await this.audit.record({
      action: 'outlet.update',
      entity: 'outlet',
      entityId: id,
      before: toDto(existing),
      after: toDto(updated),
    });
    if (isActive !== undefined && isActive !== existing.isActive) {
      await this.resolver.invalidateTenant(existing.tenantId);
    }
    return toDto(updated);
  }

  private async find(id: string) {
    const outlet = await this.prisma.db.outlet.findFirst({ where: { id } });
    if (!outlet) throw new NotFoundException('Outlet not found');
    return outlet;
  }
}

function toInput(o: OutletRow): Record<string, unknown> {
  return {
    name: o.name,
    legalName: o.legalName,
    addressLine1: o.addressLine1,
    addressLine2: o.addressLine2 ?? undefined,
    city: o.city,
    stateCode: o.stateCode,
    pincode: o.pincode,
    phone: o.phone ?? undefined,
    gstRegistrationType: o.gstRegistrationType,
    gstin: o.gstin ?? undefined,
    fssaiNo: o.fssaiNo ?? undefined,
    pricesIncludeTax: o.pricesIncludeTax,
    invoicePrefix: o.invoicePrefix,
    serviceChargeEnabled: o.serviceChargeEnabled,
    serviceChargeBp: o.serviceChargeBp,
    acceptsOnlineOrders: o.acceptsOnlineOrders,
    acceptsTableOrders: o.acceptsTableOrders,
    autoAcceptOnline: o.autoAcceptOnline,
    openingHours: o.openingHours ?? {},
  };
}

function toDto(o: OutletRow): OutletDto {
  return {
    id: o.id,
    name: o.name,
    slug: o.slug,
    legalName: o.legalName,
    addressLine1: o.addressLine1,
    addressLine2: o.addressLine2,
    city: o.city,
    stateCode: o.stateCode,
    pincode: o.pincode,
    phone: o.phone,
    gstin: o.gstin,
    gstRegistrationType: o.gstRegistrationType,
    fssaiNo: o.fssaiNo,
    pricesIncludeTax: o.pricesIncludeTax,
    invoicePrefix: o.invoicePrefix,
    serviceChargeEnabled: o.serviceChargeEnabled,
    serviceChargeBp: o.serviceChargeBp,
    acceptsOnlineOrders: o.acceptsOnlineOrders,
    acceptsTableOrders: o.acceptsTableOrders,
    autoAcceptOnline: o.autoAcceptOnline,
    openingHours: (o.openingHours ?? {}) as OutletDto['openingHours'],
    isActive: o.isActive,
  };
}

@ApiTags('outlets')
@Controller('outlets')
export class OutletsController {
  constructor(private readonly outlets: OutletsService) {}

  @RequirePermissions('settings.view')
  @Get()
  list(): Promise<OutletDto[]> {
    return this.outlets.list();
  }

  @RequirePermissions('settings.view')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): Promise<OutletDto> {
    return this.outlets.get(id);
  }

  @RequirePermissions('outlets.manage')
  @Post()
  create(@Body(new ZodValidationPipe(outletSchema)) body: OutletInput): Promise<OutletDto> {
    return this.outlets.create(body);
  }

  /** GST, FSSAI, invoice prefix, service charge, hours. Changing isActive also needs outlets.manage. */
  @RequirePermissions('settings.update')
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<OutletDto> {
    return this.outlets.update(id, body);
  }
}

@Module({ controllers: [OutletsController], providers: [OutletsService] })
export class OutletsModule {}
