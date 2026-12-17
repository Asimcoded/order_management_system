import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  COMPOSITION_DECLARATION,
  GST_STATES,
  financialYearLabel,
  formatCreditNoteNumber,
  formatInvoiceNumber,
  parseOfflineInvoiceNumber,
  refundBreakup,
  type BuyerInput,
  type CreditNoteDto,
  type InvoiceDto,
  type TaxRateSummary,
} from '@brewops/shared';
import { requestContext } from '../../common/context/request-context';
import { Prisma } from '../../generated/prisma/client';
import type { InvoiceSeriesKind } from '../../generated/prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService, type TransactionClient } from '../prisma/prisma.service';

const INVOICE_INCLUDE = {
  lines: { orderBy: { sortOrder: 'asc' } },
  creditNotes: { orderBy: { issuedAt: 'asc' } },
  order: {
    select: {
      number: true,
      subtotalPaise: true,
      discountType: true,
      discountValue: true,
      payments: { where: { kind: 'PAYMENT' }, orderBy: { createdAt: 'asc' } },
    },
  },
} satisfies Prisma.InvoiceInclude;
type InvoiceRow = Prisma.InvoiceGetPayload<{ include: typeof INVOICE_INCLUDE }>;

type Seller = InvoiceDto['seller'];

/** The order with what an invoice copies from it */
export interface InvoiceableOrder {
  id: string;
  outletId: string;
  docType: 'TAX_INVOICE' | 'BILL_OF_SUPPLY' | 'BILL';
  subtotalPaise: number;
  discountPaise: number;
  serviceChargePaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  roundOffPaise: number;
  totalPaise: number;
  taxSummary: unknown;
  items: {
    name: string;
    sacHsnCode: string;
    quantity: number;
    unitPricePaise: number;
    discountPaise: number;
    taxablePaise: number;
    taxRateBp: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalPaise: number;
    modifiers: { name: string }[];
  }[];
}

/**
 * GST invoices (TASKS P3-08): one per paid order, numbered without gaps per outlet and financial
 * year, never changed after issue (also enforced by a database trigger).
 */
@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Next number of a series. The upsert locks the series row until the surrounding transaction
   * ends, so concurrent payments queue up (no duplicates) and a rollback returns the number
   * (no gaps) — TC-INV-02, TC-INV-03.
   */
  async nextSequence(
    tx: TransactionClient,
    outletId: string,
    kind: InvoiceSeriesKind,
    financialYear: string,
  ): Promise<number> {
    const tenantId = requestContext.require().tenantId!;
    const rows = await tx.$queryRaw<{ last_number: number }[]>`
      INSERT INTO invoice_series (id, tenant_id, outlet_id, kind, financial_year, last_number)
      VALUES (gen_random_uuid(), ${tenantId}::uuid, ${outletId}::uuid,
              ${kind}::"InvoiceSeriesKind", ${financialYear}, 1)
      ON CONFLICT (outlet_id, kind, financial_year)
      DO UPDATE SET last_number = invoice_series.last_number + 1
      RETURNING last_number`;
    return rows[0]!.last_number;
  }

  /**
   * Issues the invoice of a paid order inside the payment's transaction.
   * `offline`: a bill the POS numbered from its own device series while offline (TASKS P3-14);
   * returns a note when that number could not be kept.
   */
  async issue(
    tx: TransactionClient,
    order: InvoiceableOrder,
    options: {
      at: Date;
      buyer?: BuyerInput | null;
      offline?: { number: string; deviceId: string; deviceCode: string } | null;
    },
  ): Promise<{ id: string; number: string; conflict: string | null }> {
    const outlet = await tx.outlet.findFirstOrThrow({ where: { id: order.outletId } });
    const financialYear = financialYearLabel(options.at);
    let conflict: string | null = null;
    let number: string | null = null;
    let sequence = 0;

    if (options.offline) {
      const parsed = parseOfflineInvoiceNumber(options.offline.number);
      const expectedSeries = `${outlet.invoicePrefix}${options.offline.deviceCode}`;
      const taken =
        parsed &&
        (await tx.invoice.findFirst({
          where: { outletId: outlet.id, number: options.offline.number },
          select: { id: true },
        }));
      if (
        !parsed ||
        parsed.series !== expectedSeries ||
        parsed.financialYear !== financialYearLabel(options.at, 'compact')
      ) {
        conflict = `Offline bill number ${options.offline.number} is not in this register’s series`;
      } else if (taken) {
        conflict = `Offline bill number ${options.offline.number} was already used`;
      } else {
        number = options.offline.number;
        sequence = parsed.sequence;
      }
    }
    if (!number) {
      sequence = await this.nextSequence(tx, outlet.id, 'INVOICE', financialYear);
      number = formatInvoiceNumber(outlet.invoicePrefix, financialYear, sequence);
      if (conflict) conflict += `; issued ${number} instead`;
    }

    const seller = sellerOf(outlet);
    const tenantId = outlet.tenantId;
    const invoice = await tx.invoice.create({
      data: {
        tenantId,
        outletId: outlet.id,
        orderId: order.id,
        number,
        financialYear,
        sequence,
        docType: order.docType,
        offline: !!options.offline && number === options.offline.number,
        deviceId: options.offline?.deviceId ?? null,
        seller: seller as unknown as Prisma.InputJsonValue,
        buyerName: options.buyer?.name ?? null,
        buyerGstin: options.buyer?.gstin ?? null,
        placeOfSupply: outlet.stateCode,
        subtotalPaise: order.subtotalPaise,
        discountPaise: order.discountPaise,
        serviceChargePaise: order.serviceChargePaise,
        taxablePaise: order.taxablePaise,
        cgstPaise: order.cgstPaise,
        sgstPaise: order.sgstPaise,
        igstPaise: order.igstPaise,
        roundOffPaise: order.roundOffPaise,
        totalPaise: order.totalPaise,
        taxSummary: order.taxSummary as Prisma.InputJsonValue,
        issuedAt: options.at,
        lines: {
          create: order.items.map((item, sortOrder) => ({
            tenantId,
            description: [item.name, ...item.modifiers.map((m) => `+ ${m.name}`)].join(' '),
            sacHsnCode: item.sacHsnCode,
            quantity: item.quantity,
            unitPricePaise: item.unitPricePaise,
            discountPaise: item.discountPaise,
            taxablePaise: item.taxablePaise,
            taxRateBp: item.taxRateBp,
            cgstPaise: item.cgstPaise,
            sgstPaise: item.sgstPaise,
            igstPaise: item.igstPaise,
            totalPaise: item.totalPaise,
            sortOrder,
          })),
        },
      },
    });
    return { id: invoice.id, number, conflict };
  }

  /** Marks an invoice cancelled. Its number stays used and is never given out again (TC-INV-06). */
  async cancel(tx: TransactionClient, invoiceId: string, reason: string): Promise<void> {
    await tx.invoice.update({
      where: { id: invoiceId },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason },
    });
  }

  /** A refund after invoicing: credit note in its own series, tax split like the bill (TC-INV-07). */
  async creditNote(
    tx: TransactionClient,
    invoice: {
      id: string;
      outletId: string;
      orderId: string;
      taxSummary: unknown;
      igstPaise: number;
    },
    amountPaise: number,
    reason: string,
  ): Promise<{ id: string; number: string }> {
    const outlet = await tx.outlet.findFirstOrThrow({ where: { id: invoice.outletId } });
    const now = new Date();
    const financialYear = financialYearLabel(now);
    const sequence = await this.nextSequence(tx, outlet.id, 'CREDIT_NOTE', financialYear);
    const number = formatCreditNoteNumber(outlet.invoicePrefix, financialYear, sequence);
    const { lines, totals } = refundBreakup(
      amountPaise,
      invoice.taxSummary as TaxRateSummary[],
      invoice.igstPaise > 0,
    );
    const note = await tx.creditNote.create({
      data: {
        tenantId: outlet.tenantId,
        outletId: outlet.id,
        invoiceId: invoice.id,
        orderId: invoice.orderId,
        number,
        financialYear,
        sequence,
        reason,
        ...totals,
        totalPaise: amountPaise,
        breakup: lines as unknown as Prisma.InputJsonValue,
        createdById: requestContext.get()?.userId ?? null,
        issuedAt: now,
      },
    });
    return { id: note.id, number };
  }

  async get(id: string): Promise<InvoiceDto> {
    const invoice = await this.prisma.db.invoice.findFirst({
      where: { id, outletId: this.outletId() },
      include: INVOICE_INCLUDE,
    });
    if (!invoice) throw new NotFoundException('Invoice not found');
    return toInvoiceDto(invoice);
  }

  async forOrder(orderId: string): Promise<InvoiceDto> {
    const invoice = await this.prisma.db.invoice.findFirst({
      where: { orderId, outletId: this.outletId() },
      include: INVOICE_INCLUDE,
    });
    if (!invoice) throw new NotFoundException('This order has no invoice yet');
    return toInvoiceDto(invoice);
  }

  /** Counts a print; every copy after the first is marked DUPLICATE (TC-INV-10). */
  async print(id: string): Promise<InvoiceDto> {
    const invoice = await this.get(id);
    await this.prisma.db.invoice.update({ where: { id }, data: { printCount: { increment: 1 } } });
    if (invoice.printCount > 0) {
      await this.audit.record({
        action: 'invoice.reprint',
        entity: 'invoice',
        entityId: id,
        after: { number: invoice.number, copy: invoice.printCount + 1 },
      });
    }
    return { ...invoice, printCount: invoice.printCount + 1 };
  }

  /** Invoices are never edited through the API (TC-INV-08). */
  refuseEdit(): never {
    throw new ConflictException(
      'An issued invoice can’t be changed. Cancel the order or issue a credit note.',
    );
  }

  private outletId(): string {
    const ctx = requestContext.require();
    return ctx.lockedOutletId ?? ctx.outletId ?? '';
  }
}

/** The seller block printed on every bill (snapshotted on the invoice, cached by the POS) */
export function sellerOf(outlet: {
  legalName: string;
  name: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  pincode: string;
  phone: string | null;
  gstRegistrationType: string;
  gstin: string | null;
  fssaiNo: string | null;
  stateCode: string;
}): Seller {
  return {
    legalName: outlet.legalName,
    outletName: outlet.name,
    address: [outlet.addressLine1, outlet.addressLine2, `${outlet.city} ${outlet.pincode}`]
      .filter(Boolean)
      .join(', '),
    phone: outlet.phone,
    gstin: outlet.gstRegistrationType === 'UNREGISTERED' ? null : outlet.gstin,
    fssaiNo: outlet.fssaiNo,
    stateCode: outlet.stateCode,
    stateName: GST_STATES[outlet.stateCode] ?? outlet.stateCode,
  };
}

export function toInvoiceDto(i: InvoiceRow): InvoiceDto {
  const seller = i.seller as unknown as Seller;
  const discountLabel =
    i.order.discountType === 'PERCENT' && i.order.discountValue
      ? `${i.order.discountValue / 100}%`
      : i.discountPaise > 0
        ? 'Discount'
        : null;
  return {
    id: i.id,
    orderId: i.orderId,
    orderNumber: i.order.number,
    number: i.number,
    financialYear: i.financialYear,
    docType: i.docType,
    status: i.status,
    offline: i.offline,
    seller,
    buyer: i.buyerName && i.buyerGstin ? { name: i.buyerName, gstin: i.buyerGstin } : null,
    placeOfSupply: `${i.placeOfSupply} – ${GST_STATES[i.placeOfSupply] ?? ''}`,
    lines: i.lines.map((l) => ({
      description: l.description,
      sacHsnCode: l.sacHsnCode,
      quantity: l.quantity,
      unitPricePaise: l.unitPricePaise,
      discountPaise: l.discountPaise,
      taxablePaise: l.taxablePaise,
      taxRateBp: l.taxRateBp,
      cgstPaise: l.cgstPaise,
      sgstPaise: l.sgstPaise,
      igstPaise: l.igstPaise,
      totalPaise: l.totalPaise,
    })),
    taxSummary: i.taxSummary as unknown as TaxRateSummary[],
    totals: {
      subtotalPaise: i.subtotalPaise,
      discountPaise: i.discountPaise,
      discountLabel,
      serviceChargePaise: i.serviceChargePaise,
      taxablePaise: i.taxablePaise,
      cgstPaise: i.cgstPaise,
      sgstPaise: i.sgstPaise,
      igstPaise: i.igstPaise,
      roundOffPaise: i.roundOffPaise,
      totalPaise: i.totalPaise,
    },
    payments: i.order.payments.map((p) => ({
      method: p.method,
      amountPaise: p.amountPaise,
      tenderedPaise: p.tenderedPaise,
      changePaise: p.changePaise,
    })),
    declaration: i.docType === 'BILL_OF_SUPPLY' ? COMPOSITION_DECLARATION : null,
    issuedAt: i.issuedAt.toISOString(),
    cancelledAt: i.cancelledAt?.toISOString() ?? null,
    cancelReason: i.cancelReason,
    creditNotes: i.creditNotes.map((c): CreditNoteDto => ({
      id: c.id,
      number: c.number,
      reason: c.reason,
      taxablePaise: c.taxablePaise,
      cgstPaise: c.cgstPaise,
      sgstPaise: c.sgstPaise,
      igstPaise: c.igstPaise,
      totalPaise: c.totalPaise,
      breakup: c.breakup as unknown as TaxRateSummary[],
      issuedAt: c.issuedAt.toISOString(),
    })),
    printCount: i.printCount,
  };
}
